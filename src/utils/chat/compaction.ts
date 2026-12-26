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
  abortSignal,
}: {
  providerClient: BaseLLMProvider<LLMProvider>
  model: ChatModel
  messages: ChatMessage[]
  promptGenerator: Pick<PromptGenerator, 'generateCompactionHistoryMessages'>
  customInstructions?: string
  abortSignal?: AbortSignal
}): Promise<string> {
  const historyMessages =
    await promptGenerator.generateCompactionHistoryMessages({
      messages,
      model,
    })

  if (historyMessages.length === 0) {
    throw new Error('No conversation history to compact')
  }

  const requestMessages = buildCompactionRequestMessages({
    historyMessages,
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
