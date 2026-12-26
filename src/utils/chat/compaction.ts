import { v4 as uuidv4 } from 'uuid'

import { BaseLLMProvider } from '../../core/llm/base'
import {
  ChatAssistantMessage,
  ChatMessage,
  ClientCompaction,
} from '../../types/chat'
import { ChatModel } from '../../types/chat-model.types'
import { RequestMessage } from '../../types/llm/request'
import { LLMProvider } from '../../types/provider.types'

import type { PromptGenerator } from './promptGenerator'

const COMPACT_COMMAND_REGEX = /^\/compact(?:\s+([\s\S]*))?$/i
const COMPACTION_SUMMARY_TAG = '<conversation_summary>'
const TRUNCATED_FOR_COMPACTION_MARKER = '\n[... truncated for compaction ...]'
const OMITTED_IMAGE_PLACEHOLDER =
  '[Image attachment omitted from compaction summary]'

/**
 * Default upper bound (in characters) on conversation history sent in a
 * single compaction summarization request.
 */
export const DEFAULT_MAX_COMPACTION_INPUT_CHARS = 120_000

export type ParsedCompactCommand = {
  customInstructions?: string
}

export function parseCompactCommand(text: string): ParsedCompactCommand | null {
  const match = text.trim().match(COMPACT_COMMAND_REGEX)
  if (!match) return null
  const customInstructions = match[1]?.trim()
  return {
    customInstructions: customInstructions || undefined,
  }
}

export function isClientCompactionOnlyMessage(message: ChatMessage): boolean {
  return (
    message.role === 'assistant' &&
    Boolean(message.clientCompaction) &&
    !message.content &&
    !message.reasoning &&
    !message.annotations?.length &&
    !message.toolCallRequests?.length
  )
}

export function formatClientCompactionSummary(summary: string): string {
  return `Here is a summary of the earlier conversation. Use it as context for the rest of the chat:
<conversation_summary>
${summary.trim()}
</conversation_summary>`
}

const COMPACTION_SYSTEM_PROMPT = `You summarize conversations so the assistant can continue seamlessly in a fresh context window.
Produce a concise, self-contained summary covering:
1. User goals, constraints, and key decisions made so far.
2. Important facts, file paths, note titles, code or markdown edits, and tool results.
3. Open questions, pending tasks, or next steps.

Be factual, preserve exact identifiers and file paths, and omit filler or redundant details.`

function sanitizeMessageForCompaction(message: RequestMessage): RequestMessage {
  if (message.role !== 'user' || typeof message.content === 'string') {
    return message
  }
  const textContent = message.content
    .map((part) =>
      part.type === 'text' ? part.text : OMITTED_IMAGE_PLACEHOLDER,
    )
    .join('\n')
  return {
    ...message,
    content: textContent,
  }
}

// Characters of the text sent for a message; images are not counted
export function getRequestMessageChars(message: RequestMessage): number {
  let chars =
    typeof message.content === 'string'
      ? message.content.length
      : message.content.reduce(
          (sum, part) => sum + (part.type === 'text' ? part.text.length : 0),
          0,
        )
  if (message.role === 'assistant') {
    chars += message.providerMetadata?.deepseek?.reasoningContent?.length ?? 0
    for (const toolCall of message.tool_calls ?? []) {
      chars += toolCall.name.length + (toolCall.arguments?.length ?? 0)
    }
  }
  return chars
}

function truncateTextToBudget(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text
  if (maxChars <= TRUNCATED_FOR_COMPACTION_MARKER.length) {
    return text.slice(0, Math.max(0, maxChars))
  }
  return `${text.slice(0, maxChars - TRUNCATED_FOR_COMPACTION_MARKER.length)}${TRUNCATED_FOR_COMPACTION_MARKER}`
}

function truncateMessageToBudget(
  message: RequestMessage,
  maxChars: number,
): RequestMessage {
  const sanitized = sanitizeMessageForCompaction(message)
  const content = typeof sanitized.content === 'string' ? sanitized.content : ''
  if (sanitized.role === 'assistant') {
    return {
      role: 'assistant',
      content: truncateTextToBudget(content, maxChars),
    }
  }
  if (sanitized.role === 'tool') {
    return {
      ...sanitized,
      content: truncateTextToBudget(content, maxChars),
    }
  }
  return {
    ...sanitized,
    content: truncateTextToBudget(content, maxChars),
  }
}

function filterValidToolPairs(messages: RequestMessage[]): RequestMessage[] {
  return messages
    .map((msg): RequestMessage | null => {
      if (msg.role === 'assistant') {
        const filteredToolCalls = msg.tool_calls?.filter((t) =>
          messages.some((rm) => rm.role === 'tool' && rm.tool_call.id === t.id),
        )
        return {
          ...msg,
          tool_calls:
            filteredToolCalls && filteredToolCalls.length > 0
              ? filteredToolCalls
              : undefined,
        }
      }
      if (msg.role === 'tool') {
        const hasAssistant = messages.some(
          (rm) =>
            rm.role === 'assistant' &&
            rm.tool_calls?.some((t) => t.id === msg.tool_call.id),
        )
        return hasAssistant ? msg : null
      }
      return msg
    })
    .filter((m): m is RequestMessage => m !== null)
}

/**
 * Bounds compaction history messages to a maximum character budget while
 * stripping image attachments, preserving any leading conversation summary
 * anchor, keeping the newest messages, and maintaining valid tool-call pairs.
 */
export function boundCompactionHistoryMessages(
  historyMessages: RequestMessage[],
  maxChars: number = DEFAULT_MAX_COMPACTION_INPUT_CHARS,
): RequestMessage[] {
  const sanitized = historyMessages
    .filter((message) => message.role !== 'system')
    .map(sanitizeMessageForCompaction)

  if (sanitized.length === 0) return []
  const effectiveMax = Math.max(1, maxChars)

  const totalChars = sanitized.reduce(
    (sum, msg) => sum + getRequestMessageChars(msg),
    0,
  )
  if (totalChars <= effectiveMax) {
    return sanitized
  }

  const first = sanitized[0]
  const hasLeadingSummary =
    first.role === 'user' &&
    typeof first.content === 'string' &&
    first.content.includes(COMPACTION_SUMMARY_TAG)

  let leadingSummary: RequestMessage | null = null
  let remainingBudget = effectiveMax
  const tailCandidates = hasLeadingSummary ? sanitized.slice(1) : sanitized

  if (hasLeadingSummary) {
    const summaryCap =
      tailCandidates.length > 0
        ? Math.max(1, Math.floor(effectiveMax * 0.4))
        : effectiveMax
    leadingSummary =
      getRequestMessageChars(first) <= summaryCap
        ? first
        : truncateMessageToBudget(first, summaryCap)
    remainingBudget = Math.max(
      0,
      effectiveMax - getRequestMessageChars(leadingSummary),
    )
  }

  const selectedReversed: RequestMessage[] = []
  let usedChars = 0
  for (let i = tailCandidates.length - 1; i >= 0; i--) {
    const msg = tailCandidates[i]
    const msgChars = getRequestMessageChars(msg)
    if (usedChars + msgChars > remainingBudget) {
      break
    }
    selectedReversed.push(msg)
    usedChars += msgChars
  }

  let selectedTail = filterValidToolPairs(selectedReversed.reverse())

  if (
    selectedTail.length === 0 &&
    tailCandidates.length > 0 &&
    remainingBudget > 0
  ) {
    const fallbackCandidate =
      [...tailCandidates].reverse().find((m) => m.role !== 'tool') ??
      tailCandidates[tailCandidates.length - 1]
    const truncated = truncateMessageToBudget(
      fallbackCandidate,
      remainingBudget,
    )
    selectedTail =
      truncated.role === 'tool'
        ? [
            {
              role: 'user',
              content:
                typeof truncated.content === 'string' ? truncated.content : '',
            },
          ]
        : [truncated]
  }

  return leadingSummary ? [leadingSummary, ...selectedTail] : selectedTail
}

export function buildCompactionRequestMessages({
  historyMessages,
  customInstructions,
}: {
  historyMessages: RequestMessage[]
  customInstructions?: string
}): RequestMessage[] {
  const instructionSuffix = customInstructions?.trim()
    ? `\n\nFocus instructions from the user:\n${customInstructions.trim()}`
    : ''

  return [
    {
      role: 'system',
      content: COMPACTION_SYSTEM_PROMPT,
    },
    ...historyMessages.filter((message) => message.role !== 'system'),
    {
      role: 'user',
      content: `Summarize the conversation above so we can continue without losing important context.${instructionSuffix}`,
    },
  ]
}

export async function summarizeConversation({
  providerClient,
  model,
  messages,
  promptGenerator,
  customInstructions,
  maxInputChars = DEFAULT_MAX_COMPACTION_INPUT_CHARS,
  abortSignal,
}: {
  providerClient: BaseLLMProvider<LLMProvider>
  model: ChatModel
  messages: ChatMessage[]
  promptGenerator: Pick<PromptGenerator, 'generateCompactionHistoryMessages'>
  customInstructions?: string
  maxInputChars?: number
  abortSignal?: AbortSignal
}): Promise<string> {
  const historyMessages =
    await promptGenerator.generateCompactionHistoryMessages({
      messages,
      model,
    })

  const boundedHistoryMessages = boundCompactionHistoryMessages(
    historyMessages,
    maxInputChars,
  )

  if (boundedHistoryMessages.length === 0) {
    throw new Error('No conversation history to compact')
  }

  const requestMessages = buildCompactionRequestMessages({
    historyMessages: boundedHistoryMessages,
    customInstructions,
  })

  const response = await providerClient.generateResponse(
    model,
    {
      model: model.model,
      messages: requestMessages,
      stream: false,
    },
    {
      signal: abortSignal,
    },
  )

  const summary = response.choices[0]?.message?.content?.trim()
  if (!summary) {
    throw new Error('Compaction returned an empty summary')
  }
  return summary
}

/**
 * Finds the index of the last assistant message in `messages` that has no
 * user message after it (only optional trailing tool messages).
 */
export function findTrailingAssistantAnchorIndex(
  messages: ChatMessage[],
): number {
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i]
    if (message.role === 'user') return -1
    if (message.role === 'assistant') return i
  }
  return -1
}

/**
 * Attaches a `clientCompaction` anchor at the end of `messages`.
 * If an assistant turn already ends the conversation (possibly followed by tool
 * messages), attaches the compaction to that assistant message so tool-call
 * pairing stays intact. Otherwise appends a compaction-only assistant message.
 */
export function applyClientCompactionToMessages(
  messages: ChatMessage[],
  clientCompaction: ClientCompaction,
  model: ChatModel,
): ChatMessage[] {
  const anchorIndex = findTrailingAssistantAnchorIndex(messages)
  if (anchorIndex >= 0) {
    return messages.map((message, index) =>
      index === anchorIndex && message.role === 'assistant'
        ? {
            ...message,
            clientCompaction,
          }
        : message,
    )
  }

  const anchorMessage: ChatAssistantMessage = {
    role: 'assistant',
    id: uuidv4(),
    content: '',
    metadata: {
      model,
    },
    clientCompaction,
  }
  return [...messages, anchorMessage]
}
