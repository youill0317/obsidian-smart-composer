import { App, Notice, Platform, TFile, htmlToMarkdown } from 'obsidian'

import { editorStateToPlainText } from '../../components/chat-view/chat-input/utils/editor-state-to-plain-text'
import { QueryProgressState } from '../../components/chat-view/QueryProgress'
import {
  getClientHistoryLimit,
  getNativePdfMaxBytes,
  supportsNativePdf,
} from '../../core/llm/modelCompatibility'
import { isPdf } from '../../core/ocr/ocrConverter'
import { RAGEngine } from '../../core/rag/ragEngine'
import { SelectEmbedding } from '../../database/schema'
import { SmartComposerSettings } from '../../settings/schema/setting.types'
import {
  ChatAssistantMessage,
  ChatMessage,
  ChatToolMessage,
  ChatUserMessage,
  CurrentFileCapture,
} from '../../types/chat'
import { ChatModel } from '../../types/chat-model.types'
import {
  ContentPart,
  FileContentPart,
  RequestMessage,
} from '../../types/llm/request'
import {
  MentionableBlock,
  MentionableFile,
  MentionableFolder,
  MentionableImage,
  MentionablePdf,
  MentionableTag,
  MentionableUrl,
  MentionableVault,
} from '../../types/mentionable'
import { PromptLevel } from '../../types/prompt-level.types'
import { ToolCallResponseStatus } from '../../types/tool-call.types'
import {
  MAX_FETCHED_TEXT_LENGTH,
  isPublicHttpUrl,
  requestPublicUrl,
} from '../fetch-utils'
import { tokenCount } from '../llm/token'
import {
  getNestedFiles,
  readMultipleTFiles,
  readTFileContent,
} from '../obsidian'

import { extractPdfText, readPdfAsBase64 } from './pdf'
import { resolveFilesForTags } from './tag'
import { YoutubeTranscript, isYoutubeUrl } from './youtube-transcript'

export class PromptGenerator {
  private getRagEngine: () => Promise<RAGEngine>
  private app: App
  private settings: SmartComposerSettings
  private notifiedPdfWarnings = new Set<string>()

  constructor(
    getRagEngine: () => Promise<RAGEngine>,
    app: App,
    settings: SmartComposerSettings,
  ) {
    this.getRagEngine = getRagEngine
    this.app = app
    this.settings = settings
  }

  public async generateRequestMessages({
    messages,
    model,
    contextWindow,
  }: {
    messages: ChatMessage[]
    model: Pick<ChatModel, 'providerType' | 'model'>
    // The model's context window, when the provider reported one
    contextWindow?: number
  }): Promise<{
    requestMessages: RequestMessage[]
    // Characters of the request as the provider's adapter sends it
    requestChars: number
    // Id of the first chat message sent, when older ones were left out
    requestStartId?: string
  }> {
    if (messages.length === 0) {
      throw new Error('No messages provided')
    }

    // Ensure all user messages have prompt content and evaluate PDF attachments
    // against the active model before sending the request
    const compiledMessages = await Promise.all(
      messages.map(async (message) => {
        if (message.role !== 'user') {
          return message
        }
        if (!message.promptContent) {
          const { promptContent, similaritySearchResults } =
            await this.compileUserMessagePrompt({
              message,
              model,
            })
          return {
            ...message,
            promptContent,
            similaritySearchResults,
          }
        }
        return this.resolvePdfAttachmentsForModel(message, model)
      }),
    )

    if (!compiledMessages.some((message) => message.role === 'user')) {
      throw new Error('No user messages found')
    }

    // Everything before the newest message must stay byte-identical between
    // requests so provider prompt caches can match the prefix
    const systemMessage = this.getSystemMessage()

    const customInstructionMessage = this.getCustomInstructionMessage()

    // Only the latest current-file capture is rendered
    const capturingMessage = compiledMessages
      .filter((m): m is ChatUserMessage => m.role === 'user' && !!m.currentFile)
      .pop()
    const build = (start: number) =>
      this.buildRequest({
        messages: compiledMessages.slice(start),
        model,
        systemMessage,
        customInstructionMessage,
        capturingMessage,
      })
    const start = this.getHistoryStart({
      messages: compiledMessages,
      model,
      contextWindow,
      getRequestChars: (from) => build(from).requestChars,
    })

    return {
      ...build(start),
      requestStartId: start > 0 ? compiledMessages[start].id : undefined,
    }
  }

  // Builds the request for a history. A provider's adapter sends nothing
  // before the provider's latest compaction, so the custom instructions and a
  // current file captured before it follow the compacted turn instead.
  // `requestChars` counts what the adapter sends.
  private buildRequest({
    messages,
    model,
    systemMessage,
    customInstructionMessage,
    capturingMessage,
  }: {
    messages: ChatMessage[]
    model: Pick<ChatModel, 'providerType' | 'model'>
    systemMessage: RequestMessage
    customInstructionMessage: RequestMessage | null
    capturingMessage?: ChatUserMessage
  }): { requestMessages: RequestMessage[]; requestChars: number } {
    let cut = -1
    messages.forEach((message, index) => {
      if (getProviderCompaction(message, model.providerType)) cut = index
    })
    let anchor = cut + 1
    while (cut >= 0 && messages[anchor]?.role === 'tool') anchor++

    const capture = capturingMessage?.currentFile
    const sendsCapturingMessage =
      !!capturingMessage && messages.indexOf(capturingMessage) >= anchor
    const history = (slice: ChatMessage[]) =>
      this.getChatHistoryMessages({
        messages: slice,
        currentFile:
          capture && sendsCapturingMessage
            ? { message: capturingMessage, capture }
            : undefined,
      })
    const sent: RequestMessage[] = [
      ...(cut >= 0 ? history(messages.slice(cut, anchor)) : []),
      ...(customInstructionMessage ? [customInstructionMessage] : []),
      ...(capture && !sendsCapturingMessage
        ? [
            {
              role: 'user' as const,
              content: this.getCurrentFilePrompt(capture),
            },
          ]
        : []),
      ...history(messages.slice(anchor)),
    ]
    const compaction =
      cut >= 0
        ? getProviderCompaction(messages[cut], model.providerType)
        : undefined

    return {
      requestMessages: [
        systemMessage,
        ...(cut > 0 ? history(messages.slice(0, cut)) : []),
        ...sent,
      ],
      requestChars:
        [systemMessage, ...sent].reduce(
          (sum, message) => sum + getRequestMessageChars(message),
          0,
        ) +
        (compaction && 'content' in compaction ? compaction.content.length : 0),
    }
  }

  // Index of the first chat message to send. Whole turns are dropped from the
  // start so the request fits the model's context window: a cut recorded on an
  // earlier reply is kept, and it moves forward once the request would reach
  // the limit. Requests are sized from the provider-reported input tokens of
  // the last request and its character count.
  private getHistoryStart({
    messages,
    model,
    contextWindow,
    getRequestChars,
  }: {
    messages: ChatMessage[]
    model: Pick<ChatModel, 'providerType' | 'model'>
    contextWindow?: number
    getRequestChars: (start: number) => number
  }): number {
    let currentTurn = 0
    messages.forEach((message, index) => {
      if (message.role === 'user') currentTurn = index
    })
    // A cut must name a user message that still exists up to the current turn
    const cutIndex = (id: string | undefined, before: number) => {
      const index = id ? messages.findIndex((m) => m.id === id) : -1
      return index > 0 && index <= before && messages[index].role === 'user'
        ? index
        : 0
    }

    let start = 0
    let tokensPerChar = 0
    for (const message of messages) {
      if (message.role !== 'assistant') continue
      start = Math.max(start, cutIndex(message.requestStartId, currentTurn))
      const promptTokens = message.metadata?.usage?.prompt_tokens
      if (promptTokens && message.requestChars) {
        tokensPerChar = promptTokens / message.requestChars
      }
    }

    const historyLimit = getClientHistoryLimit(model, contextWindow)
    if (!historyLimit || tokensPerChar <= 0) return start

    const estimate = (from: number) => tokensPerChar * getRequestChars(from)
    if (estimate(start) < historyLimit.limit) return start
    for (let i = start + 1; i < currentTurn; i++) {
      if (messages[i].role === 'user' && estimate(i) <= historyLimit.target) {
        return i
      }
    }
    return currentTurn
  }

  private getChatHistoryMessages({
    messages,
    currentFile,
  }: {
    messages: ChatMessage[]
    currentFile?: { message: ChatMessage; capture: CurrentFileCapture }
  }): RequestMessage[] {
    // Send the whole conversation so the original request stays in context
    // during long tool runs and the prompt prefix stays cacheable
    const requestMessages: RequestMessage[] = messages.flatMap(
      (message): RequestMessage[] => {
        if (message.role === 'user') {
          // We assume that all user messages have been compiled
          const promptContent = message.promptContent ?? ''
          if (message !== currentFile?.message) {
            return [{ role: 'user', content: promptContent }]
          }
          const currentFilePrompt = this.getCurrentFilePrompt(
            currentFile.capture,
          )
          const textIndex =
            typeof promptContent === 'string'
              ? -1
              : promptContent.findIndex((part) => part.type === 'text')
          return [
            {
              role: 'user',
              content:
                typeof promptContent === 'string'
                  ? `${currentFilePrompt}${promptContent}`
                  : promptContent.map((part, index) =>
                      index === textIndex && part.type === 'text'
                        ? { ...part, text: `${currentFilePrompt}${part.text}` }
                        : part,
                    ),
            },
          ]
        } else if (message.role === 'assistant') {
          return this.parseAssistantMessage({ message })
        } else {
          // message.role === 'tool'
          return this.parseToolMessage({ message })
        }
      },
    )

    // TODO: Also verify that tool messages appear right after their corresponding assistant tool calls
    const filteredRequestMessages: RequestMessage[] = requestMessages
      .map((msg) => {
        switch (msg.role) {
          case 'user':
            return msg
          case 'assistant': {
            // Filter out tool calls that don't have a corresponding tool message
            const filteredToolCalls = msg.tool_calls?.filter((t) =>
              requestMessages.some(
                (rm) => rm.role === 'tool' && rm.tool_call.id === t.id,
              ),
            )
            return {
              ...msg,
              tool_calls:
                filteredToolCalls && filteredToolCalls.length > 0
                  ? filteredToolCalls
                  : undefined,
            }
          }
          case 'tool': {
            // Filter out tool messages that don't have a corresponding assistant message
            const assistantMessage = requestMessages.find(
              (rm) =>
                rm.role === 'assistant' &&
                rm.tool_calls?.some((t) => t.id === msg.tool_call.id),
            )
            if (!assistantMessage) {
              return null
            } else {
              return msg
            }
          }
          default:
            return msg
        }
      })
      .filter((m) => m !== null)

    return filteredRequestMessages
  }

  private parseAssistantMessage({
    message,
  }: {
    message: ChatAssistantMessage
  }): RequestMessage[] {
    let citationContent: string | null = null
    if (message.annotations && message.annotations.length > 0) {
      citationContent = `Citations:
${message.annotations
  .map((annotation, index) => {
    if (annotation.type === 'url_citation') {
      const { url, title } = annotation.url_citation
      return `[${index + 1}] ${title ? `${title}: ` : ''}${url}`
    }
  })
  .join('\n')}`
    }

    return [
      {
        role: 'assistant',
        content: [
          message.content,
          ...(citationContent ? [citationContent] : []),
        ].join('\n'),
        tool_calls: message.toolCallRequests,
        providerMetadata: message.providerMetadata,
      },
    ]
  }

  private parseToolMessage({
    message,
  }: {
    message: ChatToolMessage
  }): RequestMessage[] {
    return message.toolCalls.map((toolCall) => {
      switch (toolCall.response.status) {
        case ToolCallResponseStatus.PendingApproval:
        case ToolCallResponseStatus.Running:
        case ToolCallResponseStatus.Rejected:
        case ToolCallResponseStatus.Aborted:
          return {
            role: 'tool',
            tool_call: toolCall.request,
            content: `Tool call ${toolCall.request.id} is ${toolCall.response.status}`,
          }
        case ToolCallResponseStatus.Success:
          return {
            role: 'tool',
            tool_call: toolCall.request,
            content: toolCall.response.data.text,
          }
        case ToolCallResponseStatus.Error:
          return {
            role: 'tool',
            tool_call: toolCall.request,
            content: `Error: ${toolCall.response.error}`,
          }
      }
    })
  }

  /**
   * Compiles a user message that is being sent: its prompt with the mentioned
   * content, and the current file as it is now.
   */
  public async compileUserMessage({
    message,
    previousMessages,
    useVaultSearch,
    onQueryProgressChange,
  }: {
    message: ChatUserMessage
    previousMessages: ChatMessage[]
    useVaultSearch?: boolean
    onQueryProgressChange?: (queryProgress: QueryProgressState) => void
  }): Promise<
    Pick<
      ChatUserMessage,
      'promptContent' | 'similaritySearchResults' | 'currentFile'
    >
  > {
    const { promptContent, similaritySearchResults } =
      await this.compileUserMessagePrompt({
        message,
        useVaultSearch,
        onQueryProgressChange,
        includePdfs: false,
      })
    const currentFile = await this.captureCurrentFile({
      message,
      previousMessages,
    })
    return { promptContent, similaritySearchResults, currentFile }
  }

  public async compileUserMessagePrompt({
    message,
    useVaultSearch,
    onQueryProgressChange,
    model,
    includePdfs = true,
  }: {
    message: ChatUserMessage
    useVaultSearch?: boolean
    onQueryProgressChange?: (queryProgress: QueryProgressState) => void
    model?: Pick<ChatModel, 'providerType' | 'model'>
    includePdfs?: boolean
  }): Promise<{
    promptContent: ChatUserMessage['promptContent']
    shouldUseRAG: boolean
    similaritySearchResults?: (Omit<SelectEmbedding, 'embedding'> & {
      similarity: number
    })[]
  }> {
    try {
      if (!message.content) {
        return {
          promptContent: '',
          shouldUseRAG: false,
        }
      }
      const query = editorStateToPlainText(message.content)
      let similaritySearchResults = undefined

      useVaultSearch =
        // eslint-disable-next-line @typescript-eslint/prefer-nullish-coalescing
        useVaultSearch ||
        message.mentionables.some(
          (m): m is MentionableVault => m.type === 'vault',
        )

      onQueryProgressChange?.({
        type: 'reading-mentionables',
      })
      const rawMentionedFiles = message.mentionables
        .filter((m): m is MentionableFile => m.type === 'file')
        .map((m) => m.file)
      const files = rawMentionedFiles.filter((file) => !isPdf(file))
      const folders = message.mentionables
        .filter((m): m is MentionableFolder => m.type === 'folder')
        .map((m) => m.folder)
      const nestedFiles = folders
        .flatMap((folder) => getNestedFiles(folder, this.app.vault))
        .filter((file) => !isPdf(file))
      const tags = message.mentionables
        .filter((m): m is MentionableTag => m.type === 'tag')
        .map((m) => m.tag)
      const tagFiles = resolveFilesForTags(this.app, tags)

      const allFiles = deduplicateFiles([...files, ...nestedFiles, ...tagFiles])
      const fileContents = await readMultipleTFiles(allFiles, this.app)

      // Count tokens incrementally to avoid long processing times on large content sets
      const exceedsTokenThreshold = async () => {
        let accTokenCount = 0
        for (const content of fileContents) {
          const count = await tokenCount(content)
          accTokenCount += count
          if (accTokenCount > this.settings.ragOptions.thresholdTokens) {
            return true
          }
        }
        return false
      }
      const shouldUseRAG = useVaultSearch || (await exceedsTokenThreshold())

      let filePrompt: string
      if (shouldUseRAG) {
        const scopedFiles = deduplicateFiles([...files, ...tagFiles])
        similaritySearchResults = useVaultSearch
          ? await (
              await this.getRagEngine()
            ).processQuery({
              query,
              onQueryProgressChange: onQueryProgressChange,
            }) // TODO: Add similarity boosting for mentioned files or folders
          : await (
              await this.getRagEngine()
            ).processQuery({
              query,
              scope: {
                files: scopedFiles.map((f) => f.path),
                folders: folders.map((f) => f.path),
              },
              onQueryProgressChange: onQueryProgressChange,
            })
        filePrompt = `## Potentially Relevant Snippets from the current vault
${similaritySearchResults
  .map(({ path, content, metadata }) => {
    const newContent =
      this.getModelPromptLevel() == PromptLevel.Default
        ? this.addLineNumbersToContent({
            content,
            startLine: metadata.startLine,
          })
        : content
    return `\`\`\`${path}\n${newContent}\n\`\`\`\n`
  })
  .join('')}\n${
          this.getModelPromptLevel() == PromptLevel.Default
            ? this.getRagInstructionPrompt()
            : ''
        }`
      } else {
        filePrompt = allFiles
          .map((file, index) => {
            return `\`\`\`${file.path}\n${fileContents[index]}\n\`\`\`\n`
          })
          .join('')
      }

      const pdfFiles = includePdfs ? getMessagePdfFiles(message) : []
      const { pdfContentParts, pdfTextPrompt } = await this.compilePdfFiles(
        pdfFiles,
        model,
        { messageId: message.id },
      )

      const blocks = message.mentionables.filter(
        (m): m is MentionableBlock => m.type === 'block',
      )
      const blockPrompt = blocks
        .map(({ file, content }) => {
          return `\`\`\`${file.path}\n${content}\n\`\`\`\n`
        })
        .join('')

      const urls = Platform.isDesktop
        ? message.mentionables.filter(
            (m): m is MentionableUrl => m.type === 'url',
          )
        : []

      const urlPrompt =
        urls.length > 0
          ? `## Potentially Relevant Websearch Results
${(
  await Promise.all(
    urls.map(
      async ({ url }) => `\`\`\`
Website URL: ${url}
Website Content:
${await this.getWebsiteContent(url)}
\`\`\``,
    ),
  )
).join('\n')}
`
          : ''

      const imageDataUrls = message.mentionables
        .filter((m): m is MentionableImage => m.type === 'image')
        .map(({ data }) => data)

      // Reset query progress
      onQueryProgressChange?.({
        type: 'idle',
      })

      return {
        promptContent: [
          ...imageDataUrls.map(
            (data): ContentPart => ({
              type: 'image_url',
              image_url: {
                url: data,
              },
            }),
          ),
          ...pdfContentParts,
          {
            type: 'text',
            text: `${filePrompt}${pdfTextPrompt}${blockPrompt}${urlPrompt}\n\n${query}\n\n`,
          },
        ],
        shouldUseRAG,
        similaritySearchResults: similaritySearchResults,
      }
    } catch (error) {
      console.error('Failed to compile user message', error)
      onQueryProgressChange?.({
        type: 'idle',
      })
      throw error
    }
  }

  private async resolvePdfAttachmentsForModel(
    message: ChatUserMessage,
    model: Pick<ChatModel, 'providerType' | 'model'>,
  ): Promise<ChatUserMessage> {
    const pdfFiles = getMessagePdfFiles(message)
    const promptContent = message.promptContent
    if (promptContent === null) {
      return message
    }

    const hasExistingPdfFilePart =
      Array.isArray(promptContent) && promptContent.some(isPdfFileContentPart)

    if (pdfFiles.length === 0) {
      if (!hasExistingPdfFilePart) {
        return message
      }
      const canSendNative = supportsNativePdf(model.providerType)
      const maxBytes = getNativePdfMaxBytes(model.providerType)
      const filteredParts = promptContent.filter((part) => {
        if (!isPdfFileContentPart(part)) return true
        if (!canSendNative) return false
        if (maxBytes > 0) {
          return estimateBase64ByteLength(part.file.data) <= maxBytes
        }
        return true
      })
      if (filteredParts.length === promptContent.length) {
        return message
      }
      return {
        ...message,
        promptContent: filteredParts,
      }
    }

    const { pdfContentParts, pdfTextPrompt } = await this.compilePdfFiles(
      pdfFiles,
      model,
      { messageId: message.id },
    )

    const updatedPromptContent = injectPdfPartsIntoPromptContent({
      promptContent,
      pdfFiles,
      pdfContentParts,
      pdfTextPrompt,
    })

    return {
      ...message,
      promptContent: updatedPromptContent,
    }
  }

  private notifyPdfWarningOnce(
    key: string | null,
    message: string,
    timeoutMs: number,
  ): void {
    if (key) {
      if (this.notifiedPdfWarnings.has(key)) {
        return
      }
      this.notifiedPdfWarnings.add(key)
    }
    new Notice(message, timeoutMs)
  }

  private async compilePdfFiles(
    pdfFiles: TFile[],
    explicitModel?: Pick<ChatModel, 'providerType' | 'model'>,
    options?: { messageId?: string },
  ): Promise<{
    pdfContentParts: FileContentPart[]
    pdfTextPrompt: string
  }> {
    if (pdfFiles.length === 0) {
      return { pdfContentParts: [], pdfTextPrompt: '' }
    }

    const activeModel =
      explicitModel ??
      this.settings.chatModels.find(
        (model) => model.id === this.settings.chatModelId,
      )
    const providerType = activeModel?.providerType
    const canSendNative = providerType ? supportsNativePdf(providerType) : false
    const maxBytes = providerType ? getNativePdfMaxBytes(providerType) : 0

    const pdfContentParts: FileContentPart[] = []
    const pdfTextBlocks: string[] = []

    for (const file of pdfFiles) {
      const fileSize = file.stat?.size ?? 0
      if (canSendNative && (maxBytes <= 0 || fileSize <= maxBytes)) {
        const base64Data = await readPdfAsBase64(file, this.app)
        pdfContentParts.push({
          type: 'file',
          file: {
            filename: file.name,
            mimeType: 'application/pdf',
            data: base64Data,
          },
        })
        continue
      }

      if (canSendNative && maxBytes > 0 && fileSize > maxBytes) {
        const maxMb = Math.round(maxBytes / (1024 * 1024))
        this.notifyPdfWarningOnce(
          options?.messageId
            ? `${options.messageId}:${file.path}:${providerType ?? 'unknown'}:size-limit`
            : null,
          `${file.name} exceeds the ${maxMb} MB native PDF limit for this provider. Falling back to local text extraction.`,
          8000,
        )
      }

      const extracted = await extractPdfText(file, this.app)
      if (!extracted.hasText) {
        this.notifyPdfWarningOnce(
          options?.messageId
            ? `${options.messageId}:${file.path}:${providerType ?? 'unknown'}:no-text`
            : null,
          `No extractable text found in ${file.name}. Run "Convert PDF to Markdown (OCR)" for scanned PDFs.`,
          8000,
        )
        continue
      }

      const truncationNote = extracted.truncated
        ? '\n\n[PDF text truncated to fit length limit]'
        : ''
      pdfTextBlocks.push(
        `\`\`\`${file.path}\n${extracted.text}${truncationNote}\n\`\`\`\n`,
      )
    }

    return {
      pdfContentParts,
      pdfTextPrompt: pdfTextBlocks.join(''),
    }
  }

  private getSystemMessage(): RequestMessage {
    const modelPromptLevel = this.getModelPromptLevel()
    const systemPrompt = `You are an intelligent assistant to help answer any questions that the user has${modelPromptLevel == PromptLevel.Default ? `, particularly about editing and organizing markdown files in Obsidian` : ''}.

1. Please keep your response as concise as possible. Avoid being verbose.

2. Do not lie or make up facts.

3. Format your response in markdown.

${
  modelPromptLevel == PromptLevel.Default
    ? `4. Respond in the same language as the user's message.

5. When writing out new markdown blocks, also wrap them with <smtcmp_block> tags. For example:
<smtcmp_block language="markdown">
{{ content }}
</smtcmp_block>

6. When providing markdown blocks for an existing file, add the filename and language attributes to the <smtcmp_block> tags. Restate the relevant section or heading, so the user knows which part of the file you are editing. For example:
<smtcmp_block filename="path/to/file.md" language="markdown">
## Section Title
...
{{ content }}
...
</smtcmp_block>

7. When the user is asking for edits to their markdown, please provide a simplified version of the markdown block emphasizing only the changes. Use comments to show where unchanged content has been skipped. Wrap the markdown block with <smtcmp_block> tags. Add filename and language attributes to the <smtcmp_block> tags. For example:
<smtcmp_block filename="path/to/file.md" language="markdown">
<!-- ... existing content ... -->
{{ edit_1 }}
<!-- ... existing content ... -->
{{ edit_2 }}
<!-- ... existing content ... -->
</smtcmp_block>
The user has full access to the file, so they prefer seeing only the changes in the markdown. Often this will mean that the start/end of the file will be skipped, but that's okay! Rewrite the entire file only if specifically requested. Always provide a brief explanation of the updates, except when the user specifically asks for just the content.
`
    : ''
}`

    return {
      role: 'system',
      content: systemPrompt,
    }
  }

  private getCustomInstructionMessage(): RequestMessage | null {
    const customInstruction = this.settings.systemPrompt.trim()
    if (!customInstruction) {
      return null
    }
    return {
      role: 'user',
      content: `Here are additional instructions to follow in your responses when relevant. There's no need to explicitly acknowledge them:
<custom_instructions>
${customInstruction}
</custom_instructions>`,
    }
  }

  public async captureCurrentFile({
    message,
    previousMessages,
  }: {
    message: ChatUserMessage
    previousMessages: ChatMessage[]
  }): Promise<CurrentFileCapture | undefined> {
    const currentFile = message.mentionables.find(
      (m) => m.type === 'current-file',
    )?.file
    if (!currentFile || !this.settings.chatOptions.includeCurrentFileContent) {
      return undefined
    }
    const content = await readTFileContent(currentFile, this.app)
    const liveCapture = previousMessages
      .filter((m): m is ChatUserMessage => m.role === 'user' && !!m.currentFile)
      .pop()?.currentFile
    if (
      liveCapture?.path === currentFile.path &&
      liveCapture.content === content
    ) {
      return undefined
    }
    return { path: currentFile.path, content }
  }

  private getCurrentFilePrompt({ path, content }: CurrentFileCapture): string {
    return `# Inputs
## Current File
Here is the file I'm looking at.
\`\`\`${path}
${content}
\`\`\`\n\n`
  }

  private getRagInstructionPrompt(): string {
    return `If you need to reference any of the markdown blocks I gave you, add the startLine and endLine attributes to the <smtcmp_block> tags without any content inside. Write related content outside of the <smtcmp_block> tags. The content inside the <smtcmp_block> tags will be ignored and replaced with the actual content of the markdown block. For example:
<smtcmp_block filename="path/to/file.md" language="markdown" startLine="200" endLine="310"></smtcmp_block>

Never include line numbers in the output markdown. When writing out new markdown blocks, remember not to include "line_number|" at the beginning of each line.
`
  }

  private addLineNumbersToContent({
    content,
    startLine,
  }: {
    content: string
    startLine: number
  }): string {
    const lines = content.split('\n')
    const linesWithNumbers = lines.map((line, index) => {
      return `${startLine + index}|${line}`
    })
    return linesWithNumbers.join('\n')
  }

  /**
   * TODO: Improve markdown conversion logic
   * - filter visually hidden elements
   * ...
   */
  private async getWebsiteContent(url: string): Promise<string> {
    if (!Platform.isDesktop) {
      return 'Not fetched: external URL fetching is only supported on desktop for security reasons.'
    }
    if (!isPublicHttpUrl(url)) {
      return 'Not fetched: local and private network addresses are blocked.'
    }
    if (isYoutubeUrl(url)) {
      try {
        // TODO: pass language based on user preferences
        const { title, transcript } =
          await YoutubeTranscript.fetchTranscriptAndMetadata(url)

        return `Title: ${title}
Video Transcript:
${transcript
  .map((t) => `${t.offset}: ${t.text}`)
  .join('\n')
  .slice(0, MAX_FETCHED_TEXT_LENGTH)}`
      } catch (error) {
        console.error('Error fetching YouTube transcript', error)
      }
    }

    const response = await requestPublicUrl({ url })
    return htmlToMarkdown(response.text.slice(0, MAX_FETCHED_TEXT_LENGTH))
  }

  private getModelPromptLevel(): PromptLevel {
    const chatModel = this.settings.chatModels.find(
      (model) => model.id === this.settings.chatModelId,
    )
    return chatModel?.promptLevel ?? PromptLevel.Default
  }
}

function getMessagePdfFiles(message: ChatUserMessage): TFile[] {
  return deduplicateFiles([
    ...message.mentionables
      .filter((m): m is MentionablePdf => m.type === 'pdf')
      .map((m) => m.file),
    ...message.mentionables
      .filter((m): m is MentionableFile => m.type === 'file')
      .map((m) => m.file)
      .filter((file) => isPdf(file)),
  ])
}

function isPdfFileContentPart(part: ContentPart): part is FileContentPart {
  return part.type === 'file' && part.file.mimeType === 'application/pdf'
}

function estimateBase64ByteLength(base64: string): number {
  const padding = base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0
  return Math.max(0, Math.floor((base64.length * 3) / 4) - padding)
}

function stripPdfTextBlocks(text: string, pdfFiles: TFile[]): string {
  let result = text
  const closingMarker = '\n```\n'
  for (const file of pdfFiles) {
    const header = `\`\`\`${file.path}\n`
    let startIndex = result.indexOf(header)
    while (startIndex !== -1) {
      const endIndex = result.indexOf(closingMarker, startIndex + header.length)
      if (endIndex === -1) break
      result =
        result.slice(0, startIndex) +
        result.slice(endIndex + closingMarker.length)
      startIndex = result.indexOf(header, startIndex)
    }
  }
  return result
}

function injectPdfPartsIntoPromptContent({
  promptContent,
  pdfFiles,
  pdfContentParts,
  pdfTextPrompt,
}: {
  promptContent: string | ContentPart[]
  pdfFiles: TFile[]
  pdfContentParts: FileContentPart[]
  pdfTextPrompt: string
}): string | ContentPart[] {
  if (typeof promptContent === 'string') {
    const cleanedText = stripPdfTextBlocks(promptContent, pdfFiles)
    const nextText = `${pdfTextPrompt}${cleanedText}`
    if (pdfContentParts.length === 0) {
      return nextText
    }
    return [...pdfContentParts, { type: 'text', text: nextText }]
  }

  const baseParts = promptContent.filter((part) => !isPdfFileContentPart(part))
  const firstTextIndex = baseParts.findIndex((part) => part.type === 'text')

  let updatedParts: ContentPart[]
  if (firstTextIndex !== -1) {
    updatedParts = baseParts.map((part, index) => {
      if (index === firstTextIndex && part.type === 'text') {
        const cleanedText = stripPdfTextBlocks(part.text, pdfFiles)
        return { ...part, text: `${pdfTextPrompt}${cleanedText}` }
      }
      return part
    })
  } else if (pdfTextPrompt) {
    updatedParts = [...baseParts, { type: 'text', text: pdfTextPrompt }]
  } else {
    updatedParts = [...baseParts]
  }

  if (pdfContentParts.length === 0) {
    return updatedParts
  }

  // Insert native PDF parts after image parts and before the first text part
  const insertIndex = updatedParts.findIndex((part) => part.type === 'text')
  if (insertIndex === -1) {
    return [...updatedParts, ...pdfContentParts]
  }
  return [
    ...updatedParts.slice(0, insertIndex),
    ...pdfContentParts,
    ...updatedParts.slice(insertIndex),
  ]
}

function deduplicateFiles(files: TFile[]): TFile[] {
  const seen = new Set<string>()
  const unique: TFile[] = []
  for (const file of files) {
    if (seen.has(file.path)) continue
    seen.add(file.path)
    unique.push(file)
  }
  return unique
}

// The compaction the provider's adapter resumes from, if the message has one
function getProviderCompaction(
  message: ChatMessage,
  providerType: ChatModel['providerType'],
) {
  if (message.role !== 'assistant') return undefined
  switch (providerType) {
    case 'anthropic':
      return message.providerMetadata?.anthropic?.compaction
    case 'openai':
    case 'openai-plan':
      return message.providerMetadata?.openai?.compaction
    case 'xai':
      return message.providerMetadata?.xai?.compaction
    default:
      return undefined
  }
}

// Characters of the text sent for a message; images are not counted
function getRequestMessageChars(message: RequestMessage): number {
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
