import { App, TFile, normalizePath } from 'obsidian'

import { editorStateToPlainText } from '../../components/chat-view/chat-input/utils/editor-state-to-plain-text'
import { BaseLLMProvider } from '../../core/llm/base'
import {
  ChatAssistantMessage,
  ChatMessage,
  ChatToolMessage,
  ChatUserMessage,
} from '../../types/chat'
import { ChatModel } from '../../types/chat-model.types'
import { RequestMessage } from '../../types/llm/request'
import {
  MentionableBlock,
  MentionableCurrentFile,
  MentionableFile,
} from '../../types/mentionable'
import { LLMProvider } from '../../types/provider.types'

const MAX_CHAT_HISTORY_MESSAGES = 10

// 'length' (OpenAI format), 'max_tokens' (Anthropic), 'MAX_TOKENS' (Gemini)
const CUT_OFF_FINISH_REASON_PATTERN = /^(length|max_tokens)$/i
const MIN_ORIGINAL_LENGTH_FOR_DROP_CHECK = 200
const SEVERE_LENGTH_DROP_RATIO = 0.4
const MAX_PREAMBLE_NON_EMPTY_LINES = 3
const MAX_PREAMBLE_CHARS = 250
const MAX_TRAILING_NON_EMPTY_LINES = 2
const MAX_TRAILING_CHARS = 200

export type ApplyTruncationWarning = {
  reason: 'finish_reason_length' | 'content_length_drop'
  finishReason?: string | null
  originalLength: number
  newLength: number
  message: string
}

export type ApplyChangesResult = {
  content: string
  finishReason: string | null
  truncationWarning?: ApplyTruncationWarning
}

export type ConfirmFallbackFn = (options: {
  title: string
  message: string
  ctaText?: string
}) => Promise<boolean>

export const isAbortError = (error: unknown): boolean => {
  if (!(error instanceof Error)) return false
  return error.name === 'AbortError' || error.name === 'APIUserAbortError'
}

export const getOriginatingApplyFilePath = (
  chatMessages: readonly ChatMessage[],
): string | undefined => {
  for (let i = chatMessages.length - 1; i >= 0; i--) {
    const candidate = chatMessages[i]
    if (candidate.role === 'user') {
      const currentFileMentionable = candidate.mentionables.find(
        (m): m is MentionableCurrentFile => m.type === 'current-file',
      )
      if (currentFileMentionable?.file?.path) {
        return currentFileMentionable.file.path
      }
      const pinnedFileMentionable = candidate.mentionables.find(
        (m): m is MentionableFile =>
          m.type === 'file' && Boolean(m.pinnedFromCurrentFile),
      )
      if (pinnedFileMentionable?.file.path) {
        return pinnedFileMentionable.file.path
      }
      return undefined
    }
  }
  return undefined
}

export const resolveApplyTargetFile = async ({
  app,
  filename,
  originatingFilePath,
  confirmFallback,
}: {
  app: App
  filename?: string
  originatingFilePath?: string
  confirmFallback: ConfirmFallbackFn
}): Promise<TFile | null> => {
  const trimmedFilename = filename?.trim()
  if (!trimmedFilename) {
    const activeFile = app.workspace.getActiveFile()
    if (!activeFile) {
      throw new Error(
        'No file is currently open to apply changes. Please open a file and try again.',
      )
    }
    const trimmedOriginatingPath = originatingFilePath?.trim()
    const normalizedOriginatingPath = trimmedOriginatingPath
      ? normalizePath(trimmedOriginatingPath)
      : undefined
    if (
      normalizedOriginatingPath &&
      normalizePath(activeFile.path) !== normalizedOriginatingPath
    ) {
      const confirmed = await confirmFallback({
        title: 'Apply to different note?',
        message: `This response was generated for "${normalizedOriginatingPath}", but "${activeFile.path}" is currently open.\nApply changes to "${activeFile.path}" instead?`,
        ctaText: 'Apply to active note',
      })
      return confirmed ? activeFile : null
    }
    return activeFile
  }

  const normalizedFilename = normalizePath(trimmedFilename)
  const resolved = app.vault.getAbstractFileByPath(normalizedFilename)
  if (resolved instanceof TFile) {
    return resolved
  }

  const activeFile = app.workspace.getActiveFile()
  if (!activeFile) {
    throw new Error(
      `Target file "${normalizedFilename}" was not found in the vault.`,
    )
  }

  const confirmed = await confirmFallback({
    title: 'Target file not found',
    message: `"${normalizedFilename}" was not found in the vault.\nApply changes to the active note "${activeFile.path}" instead?`,
    ctaText: 'Apply to active note',
  })
  return confirmed ? activeFile : null
}

export const detectApplyTruncation = ({
  originalContent,
  newContent,
  finishReason,
}: {
  originalContent: string
  newContent: string
  finishReason: string | null
}): ApplyTruncationWarning | undefined => {
  const originalLength = originalContent.trim().length
  const newLength = newContent.trim().length

  if (finishReason && CUT_OFF_FINISH_REASON_PATTERN.test(finishReason)) {
    return {
      reason: 'finish_reason_length',
      finishReason,
      originalLength,
      newLength,
      message: `The model reached its output token limit (${finishReason}). The proposed rewrite may be truncated.`,
    }
  }

  if (
    originalLength >= MIN_ORIGINAL_LENGTH_FOR_DROP_CHECK &&
    newLength < originalLength * SEVERE_LENGTH_DROP_RATIO
  ) {
    const percentRemaining = Math.round((newLength / originalLength) * 100)
    return {
      reason: 'content_length_drop',
      finishReason,
      originalLength,
      newLength,
      message: `The proposed rewrite is much shorter than the original note (${percentRemaining}% of original length: ${newLength} vs ${originalLength} characters) and may be truncated.`,
    }
  }

  return undefined
}

const systemPrompt = `You are an intelligent assistant helping a user apply changes to a markdown file.

You will receive:
1. The content of the target markdown file.
2. A conversation history between the user and the assistant. This conversation may contain multiple markdown blocks suggesting changes to the file. Markdown blocks are indicated by the <smtcmp_block> tag. For example:
<smtcmp_block>
<!-- ... existing content ... -->
{{ edit_1 }}
<!-- ... existing content ... -->
{{ edit_2 }}
<!-- ... existing content ... -->
</smtcmp_block>
3. A single, specific markdown block extracted from the conversation history. This block contains the exact changes that should be applied to the target file.

Please rewrite the entire markdown file with ONLY the changes from the specified markdown block applied. DO NOT apply changes suggested by other parts of the conversation. Preserve all parts of the original file that are not related to the changes. Output only the file content, without any additional words or explanations.`

const parseUserMessageForApply = (message: ChatUserMessage): string => {
  // Exclude file contents for apply prompts
  const files = message.mentionables
    .filter((m): m is MentionableFile => m.type === 'file')
    .map((m) => m.file)
  const filePrompt = files
    .map((file) => {
      return `\`\`\`${file.path}\n${'<!-- ... existing content ... -->'}\n\`\`\`\n`
    })
    .join('')

  const blocks = message.mentionables.filter(
    (m): m is MentionableBlock => m.type === 'block',
  )
  const blocksPrompt = blocks
    .map(({ file, content }) => {
      return `\`\`\`${file.path}\n${content}\n\`\`\`\n`
    })
    .join('')

  return `${filePrompt}${blocksPrompt}\n\n${message.content ? editorStateToPlainText(message.content) : ''}\n\n`
}

const parseAssistantMessageForApply = (
  message: ChatAssistantMessage,
): string => {
  return message.content
}

const parseToolMessageForApply = (message: ChatToolMessage): string => {
  return JSON.stringify(
    message.toolCalls.map((toolCall) => ({
      name: toolCall.request.name,
      arguments: toolCall.request.arguments ?? '',
      response: toolCall.response,
    })),
  )
}

const generateApplyPrompt = (
  blockToApply: string,
  currentFile: TFile,
  currentFileContent: string,
  chatMessages: ChatMessage[],
) => {
  return `# Inputs

## Target File
Here is the file to apply changes to.
\`\`\`${currentFile.path}
${currentFileContent}
\`\`\`

## Conversation History
${chatMessages
  .slice(-MAX_CHAT_HISTORY_MESSAGES)
  .map((message) => {
    if (message.role === 'user') {
      return `[User]: ${parseUserMessageForApply(message)}`
    } else if (message.role === 'assistant') {
      return `[Assistant]: ${parseAssistantMessageForApply(message)}`
    } else if (message.role === 'tool') {
      return `[Tool]: ${parseToolMessageForApply(message)}`
    }
  })
  .join('\n')}

## Changes to Apply
Here is the markdown block that indicates where content changes should be applied.
<smtcmp_block>
${blockToApply}
</smtcmp_block>

Now rewrite the entire file with the changes applied. Immediately start your response with \`\`\`${currentFile.path}`
}

export const applyChangesToFile = async ({
  blockToApply,
  currentFile,
  currentFileContent,
  chatMessages,
  providerClient,
  model,
  signal,
  onProgress,
}: {
  blockToApply: string
  currentFile: TFile
  currentFileContent: string
  chatMessages: ChatMessage[]
  providerClient: BaseLLMProvider<LLMProvider>
  model: ChatModel
  signal?: AbortSignal
  onProgress?: (charsReceived: number) => void
}): Promise<ApplyChangesResult | null> => {
  const requestMessages: RequestMessage[] = [
    {
      role: 'system',
      content: systemPrompt,
    },
    {
      role: 'user',
      content: generateApplyPrompt(
        blockToApply,
        currentFile,
        currentFileContent,
        chatMessages,
      ),
    },
  ]

  let responseContent = ''
  let finishReason: string | null = null

  if (typeof providerClient.streamResponse === 'function') {
    if (signal?.aborted) {
      const abortError = new Error('Apply aborted')
      abortError.name = 'AbortError'
      throw abortError
    }

    const stream = await providerClient.streamResponse(
      model,
      {
        model: model.model,
        messages: requestMessages,
        stream: true,
      },
      signal ? { signal } : undefined,
    )

    for await (const chunk of stream) {
      if (signal?.aborted) {
        const abortError = new Error('Apply aborted')
        abortError.name = 'AbortError'
        throw abortError
      }
      const choice = chunk.choices[0]
      const deltaContent = choice?.delta?.content
      if (deltaContent) {
        responseContent += deltaContent
        onProgress?.(responseContent.length)
      }
      if (choice?.finish_reason) {
        finishReason = choice.finish_reason
      }
    }
  } else {
    const response = await providerClient.generateResponse(
      model,
      {
        model: model.model,
        messages: requestMessages,
        stream: false,
      },
      signal ? { signal } : undefined,
    )

    const choice = response.choices[0]
    responseContent = choice?.message.content ?? ''
    finishReason = choice?.finish_reason ?? null
    if (responseContent) {
      onProgress?.(responseContent.length)
    }
  }

  if (!responseContent) {
    return null
  }

  const content = extractApplyResponseContent(responseContent, currentFile.path)
  const truncationWarning = detectApplyTruncation({
    originalContent: currentFileContent,
    newContent: content,
    finishReason,
  })

  return {
    content,
    finishReason,
    truncationWarning,
  }
}

const MARKDOWN_STRUCTURAL_LINE_PATTERN = /^(#{1,6}\s|---\s*$|[-*+]\s|\d+\.\s|>)/

const isShortConversationalText = (
  lines: string[],
  maxNonEmptyLines: number,
  maxChars: number,
): boolean => {
  const nonEmpty = lines.map((l) => l.trim()).filter((l) => l.length > 0)
  if (nonEmpty.length === 0) return true
  if (nonEmpty.length > maxNonEmptyLines) return false
  if (nonEmpty.join('\n').length > maxChars) return false
  return !nonEmpty.some((line) => MARKDOWN_STRUCTURAL_LINE_PATTERN.test(line))
}

const isLikelyOuterFenceInfo = (
  fenceInfo: string,
  targetFilePath?: string,
): boolean => {
  if (fenceInfo === '') return true
  if (/^(md|markdown)$/i.test(fenceInfo)) return true
  if (targetFilePath && fenceInfo === targetFilePath) return true
  if (fenceInfo.endsWith('.md') || fenceInfo.includes('/')) return true
  return false
}

export const extractApplyResponseContent = (
  response: string,
  targetFilePath?: string,
): string => {
  const lines = response.split('\n')

  let openIdx = -1
  let fenceLength = 0
  let fenceInfo = ''

  for (let i = 0; i < lines.length; i++) {
    const match = lines[i].trim().match(/^(`{3,})(.*)$/)
    if (match) {
      openIdx = i
      fenceLength = match[1].length
      fenceInfo = match[2].trim()
      break
    }
  }

  if (openIdx === -1) {
    return response
  }

  const preambleLines = lines.slice(0, openIdx)
  const hasPreamble = preambleLines.some((line) => line.trim().length > 0)
  if (hasPreamble) {
    if (
      !isShortConversationalText(
        preambleLines,
        MAX_PREAMBLE_NON_EMPTY_LINES,
        MAX_PREAMBLE_CHARS,
      ) ||
      !isLikelyOuterFenceInfo(fenceInfo, targetFilePath)
    ) {
      return response
    }
  }

  const closingFencePattern = new RegExp(`^\`{${fenceLength},}\\s*$`)
  let closeIdx = -1
  for (let i = lines.length - 1; i > openIdx; i--) {
    if (closingFencePattern.test(lines[i].trim())) {
      closeIdx = i
      break
    }
  }

  if (closeIdx !== -1) {
    const trailingLines = lines.slice(closeIdx + 1)
    if (
      !isShortConversationalText(
        trailingLines,
        MAX_TRAILING_NON_EMPTY_LINES,
        MAX_TRAILING_CHARS,
      )
    ) {
      return response
    }
    return lines.slice(openIdx + 1, closeIdx).join('\n')
  }

  // No closing fence (e.g. truncated output): strip the opening wrapper fence.
  return lines.slice(openIdx + 1).join('\n')
}
