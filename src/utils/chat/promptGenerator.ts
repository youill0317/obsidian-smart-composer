import { App, Platform, htmlToMarkdown } from 'obsidian'

import { editorStateToPlainText } from '../../components/chat-view/chat-input/utils/editor-state-to-plain-text'
import { QueryProgressState } from '../../components/chat-view/QueryProgress'
import { getClientHistoryLimit } from '../../core/llm/modelCompatibility'
import { RAGEngine } from '../../core/rag/ragEngine'
import { classifyRAGError } from '../../core/rag/ragErrors'
import { SelectEmbedding } from '../../database/schema'
import { SmartComposerSettings } from '../../settings/schema/setting.types'
import {
  ChatAssistantMessage,
  ChatMessage,
  ChatToolMessage,
  ChatUserMessage,
  ClientCompaction,
  CurrentFileCapture,
} from '../../types/chat'
import { ChatModel } from '../../types/chat-model.types'
import { ContentPart, RequestMessage } from '../../types/llm/request'
import {
  MentionableBlock,
  MentionableFile,
  MentionableFolder,
  MentionableImage,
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
import { compileIndexPatterns, matchesIndexPatterns } from '../glob-utils'
import { tokenCount } from '../llm/token'
import {
  getNestedFiles,
  readMultipleTFiles,
  readTFileContent,
} from '../obsidian'

import {
  formatClientCompactionSummary,
  getRequestMessageChars,
  isClientCompactionOnlyMessage,
} from './compaction'
import { filterValidToolPairs } from './tool-calls'
import { YoutubeTranscript, isYoutubeUrl } from './youtube-transcript'

export class PromptGenerator {
  private getRagEngine: () => Promise<RAGEngine>
  private app: App
  private settings: SmartComposerSettings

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
    contextWindow?: number | Promise<number | undefined>
  }): Promise<{
    requestMessages: RequestMessage[]
    // Characters of the request as the provider's adapter sends it
    requestChars: number
    // Id of the first chat message sent, when older ones were left out
    requestStartId?: string
    // Id of the first chat message sent before this request advanced the cutoff
    previousRequestStartId?: string
    // True when getHistoryStart moved the cutoff forward on this request
    didAdvanceHistoryStart: boolean
  }> {
    if (messages.length === 0) {
      throw new Error('No messages provided')
    }

    const compiledMessages = await this.ensureCompiledUserMessages(messages)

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
    const resolvedContextWindow = await contextWindow
    const { start, previousStart, didAdvance, requestMessages, requestChars } =
      this.getHistoryStart({
        messages: compiledMessages,
        model,
        contextWindow: resolvedContextWindow,
        buildRequest: (from) =>
          this.buildRequest({
            messages: compiledMessages.slice(from),
            model,
            systemMessage,
            customInstructionMessage,
            capturingMessage,
          }),
      })

    return {
      requestMessages,
      requestChars,
      requestStartId: start > 0 ? compiledMessages[start].id : undefined,
      previousRequestStartId:
        previousStart > 0 ? compiledMessages[previousStart].id : undefined,
      didAdvanceHistoryStart: didAdvance,
    }
  }

  /**
   * Builds the active conversation messages to summarize for client compaction,
   * starting from the latest client compaction anchor or existing history
   * cutoff so turns already excluded from outgoing requests are not resent.
   */
  public async generateCompactionHistoryMessages({
    messages,
    model,
  }: {
    messages: ChatMessage[]
    model: Pick<ChatModel, 'providerType' | 'model'>
  }): Promise<RequestMessage[]> {
    if (messages.length === 0) {
      return []
    }

    const compiledMessages = await this.ensureCompiledUserMessages(messages)
    const historyStart = this.getExistingHistoryStart(compiledMessages)
    let cut = -1
    let compactionAnchor: CompactionAnchor | undefined
    compiledMessages.forEach((message, index) => {
      const found = getCompactionAnchor(message, model.providerType)
      if (found) {
        cut = index
        compactionAnchor = found
      }
    })
    let anchor = cut + 1
    while (cut >= 0 && compiledMessages[anchor]?.role === 'tool') anchor++

    if (compactionAnchor?.kind === 'client' && anchor >= historyStart) {
      return [
        {
          role: 'user',
          content: formatClientCompactionSummary(
            compactionAnchor.compaction.summary,
          ),
        },
        ...this.getChatHistoryMessages({
          messages: compiledMessages.slice(anchor),
        }),
      ]
    }

    return this.getChatHistoryMessages({
      messages: compiledMessages.slice(historyStart),
    })
  }

  private async ensureCompiledUserMessages(
    messages: ChatMessage[],
  ): Promise<ChatMessage[]> {
    // Ensure all user messages have prompt content
    // This is a fallback for cases where compilation was missed earlier in the process
    return Promise.all(
      messages.map(async (message) => {
        if (message.role === 'user' && !message.promptContent) {
          const {
            promptContent,
            similaritySearchResults,
            similaritySearchEmptyReason,
            similaritySearchExcludedCount,
          } = await this.compileUserMessagePrompt({
            message,
          })
          return {
            ...message,
            promptContent,
            similaritySearchResults,
            ...(similaritySearchEmptyReason !== undefined
              ? { similaritySearchEmptyReason }
              : {}),
            ...(similaritySearchExcludedCount !== undefined
              ? { similaritySearchExcludedCount }
              : {}),
          }
        }
        return message
      }),
    )
  }

  // Builds the request for a history. A provider's adapter sends nothing
  // before the provider's latest compaction, and a client compaction anchor
  // replaces all earlier history with its summary. Custom instructions and a
  // current file captured before the anchor follow the compacted turn instead.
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
    let compactionAnchor: CompactionAnchor | undefined
    messages.forEach((message, index) => {
      const found = getCompactionAnchor(message, model.providerType)
      if (found) {
        cut = index
        compactionAnchor = found
      }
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

    const sentPrefix: RequestMessage[] =
      compactionAnchor?.kind === 'client'
        ? [
            {
              role: 'user' as const,
              content: formatClientCompactionSummary(
                compactionAnchor.compaction.summary,
              ),
            },
          ]
        : cut >= 0
          ? history(messages.slice(cut, anchor))
          : []

    const sent: RequestMessage[] = [
      ...sentPrefix,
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
      compactionAnchor?.kind === 'provider'
        ? compactionAnchor.compaction
        : undefined
    const providerCompactionChars =
      compaction && 'content' in compaction ? compaction.content.length : 0

    return {
      requestMessages: [
        systemMessage,
        ...(compactionAnchor?.kind !== 'client' && cut > 0
          ? history(messages.slice(0, cut))
          : []),
        ...sent,
      ],
      requestChars:
        [systemMessage, ...sent].reduce(
          (sum, message) => sum + getRequestMessageChars(message),
          0,
        ) + providerCompactionChars,
    }
  }

  private getExistingHistoryStart(messages: ChatMessage[]): number {
    let currentTurn = 0
    const messageIndexById = new Map<string, number>()
    for (let index = 0; index < messages.length; index++) {
      const message = messages[index]
      if (!messageIndexById.has(message.id)) {
        messageIndexById.set(message.id, index)
      }
      if (message.role === 'user') {
        currentTurn = index
      }
    }
    // A cut must name a user message that still exists up to the current turn
    const cutIndex = (id: string | undefined, before: number) => {
      const index = id ? (messageIndexById.get(id) ?? -1) : -1
      return index > 0 && index <= before && messages[index].role === 'user'
        ? index
        : 0
    }
    let start = 0
    for (const message of messages) {
      if (message.role !== 'assistant') continue
      start = Math.max(start, cutIndex(message.requestStartId, currentTurn))
    }
    return start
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
    buildRequest,
  }: {
    messages: ChatMessage[]
    model: Pick<ChatModel, 'providerType' | 'model'>
    contextWindow?: number
    buildRequest: (start: number) => {
      requestMessages: RequestMessage[]
      requestChars: number
    }
  }): {
    start: number
    previousStart: number
    didAdvance: boolean
    requestMessages: RequestMessage[]
    requestChars: number
  } {
    let currentTurn = 0
    messages.forEach((message, index) => {
      if (message.role === 'user') currentTurn = index
    })
    const previousStart = this.getExistingHistoryStart(messages)
    const start = previousStart
    const tokensPerChar = getHistoryTokensPerChar(messages)

    const historyLimit = getClientHistoryLimit(model, contextWindow)
    if (!historyLimit || tokensPerChar <= 0) {
      return {
        start,
        previousStart,
        didAdvance: false,
        ...buildRequest(start),
      }
    }

    const initialRequest = buildRequest(start)
    if (
      tokensPerChar * initialRequest.requestChars < historyLimit.limit ||
      start === currentTurn
    ) {
      return {
        start,
        previousStart,
        didAdvance: false,
        ...initialRequest,
      }
    }

    const candidateTurns: number[] = []
    for (let i = start + 1; i < currentTurn; i++) {
      if (messages[i].role === 'user') {
        candidateTurns.push(i)
      }
    }

    let low = 0
    let high = candidateTurns.length
    let best:
      | {
          start: number
          requestMessages: RequestMessage[]
          requestChars: number
        }
      | undefined

    while (low < high) {
      const mid = Math.floor((low + high) / 2)
      const candidateStart = candidateTurns[mid]
      const candidateRequest = buildRequest(candidateStart)
      if (
        tokensPerChar * candidateRequest.requestChars <=
        historyLimit.target
      ) {
        best = { start: candidateStart, ...candidateRequest }
        high = mid
      } else {
        low = mid + 1
      }
    }

    if (best) {
      return {
        ...best,
        previousStart,
        didAdvance: true,
      }
    }

    return {
      start: currentTurn,
      previousStart,
      didAdvance: currentTurn > start,
      ...buildRequest(currentTurn),
    }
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

    return filterValidToolPairs(requestMessages)
  }

  private parseAssistantMessage({
    message,
  }: {
    message: ChatAssistantMessage
  }): RequestMessage[] {
    if (isClientCompactionOnlyMessage(message)) {
      return []
    }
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
    includeExcludedInScope,
    onQueryProgressChange,
  }: {
    message: ChatUserMessage
    previousMessages: ChatMessage[]
    useVaultSearch?: boolean
    includeExcludedInScope?: boolean
    onQueryProgressChange?: (queryProgress: QueryProgressState) => void
  }): Promise<
    Pick<
      ChatUserMessage,
      | 'promptContent'
      | 'similaritySearchResults'
      | 'similaritySearchEmptyReason'
      | 'similaritySearchExcludedCount'
      | 'currentFile'
    >
  > {
    const {
      promptContent,
      similaritySearchResults,
      similaritySearchEmptyReason,
      similaritySearchExcludedCount,
    } = await this.compileUserMessagePrompt({
      message,
      useVaultSearch,
      includeExcludedInScope,
      onQueryProgressChange,
    })
    const currentFile = await this.captureCurrentFile({
      message,
      previousMessages,
    })
    return {
      promptContent,
      similaritySearchResults,
      ...(similaritySearchEmptyReason !== undefined
        ? { similaritySearchEmptyReason }
        : {}),
      ...(similaritySearchExcludedCount !== undefined
        ? { similaritySearchExcludedCount }
        : {}),
      currentFile,
    }
  }

  public async compileUserMessagePrompt({
    message,
    useVaultSearch,
    includeExcludedInScope = false,
    onQueryProgressChange,
  }: {
    message: ChatUserMessage
    useVaultSearch?: boolean
    includeExcludedInScope?: boolean
    onQueryProgressChange?: (queryProgress: QueryProgressState) => void
  }): Promise<{
    promptContent: ChatUserMessage['promptContent']
    shouldUseRAG: boolean
    similaritySearchResults?: (Omit<SelectEmbedding, 'embedding'> & {
      similarity: number
    })[]
    similaritySearchEmptyReason?: string
    similaritySearchExcludedCount?: number
  }> {
    try {
      if (!message.content) {
        return {
          promptContent: '',
          shouldUseRAG: false,
        }
      }
      const query = editorStateToPlainText(message.content)
      let similaritySearchResults:
        | (Omit<SelectEmbedding, 'embedding'> & {
            similarity: number
          })[]
        | undefined = undefined
      let similaritySearchEmptyReason: string | undefined = undefined
      let similaritySearchExcludedCount: number | undefined = undefined

      useVaultSearch =
        (useVaultSearch ?? Boolean(message.useVaultSearch)) ||
        message.mentionables.some(
          (m): m is MentionableVault => m.type === 'vault',
        )

      onQueryProgressChange?.({
        type: 'reading-mentionables',
      })
      const files = message.mentionables
        .filter((m): m is MentionableFile => m.type === 'file')
        .map((m) => m.file)
      const folders = message.mentionables
        .filter((m): m is MentionableFolder => m.type === 'folder')
        .map((m) => m.folder)
      const nestedFiles = folders.flatMap((folder) =>
        getNestedFiles(folder, this.app.vault),
      )
      const allFiles = [...files, ...nestedFiles]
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
        let totalUniqueMentionedFiles = 0
        if (useVaultSearch) {
          similaritySearchResults = await (
            await this.getRagEngine()
          ).processQuery({
            query,
            onQueryProgressChange: onQueryProgressChange,
          }) // TODO: Add similarity boosting for mentioned files or folders
        } else {
          const uniqueMentionedPaths = Array.from(
            new Set(allFiles.map((file) => file.path)),
          )
          totalUniqueMentionedFiles = uniqueMentionedPaths.length
          if (!includeExcludedInScope && uniqueMentionedPaths.length > 0) {
            const compiledPatterns = compileIndexPatterns({
              excludePatterns: this.settings.ragOptions.excludePatterns,
              includePatterns: this.settings.ragOptions.includePatterns,
            })
            const excludedCount = uniqueMentionedPaths.filter(
              (path) => !matchesIndexPatterns(path, compiledPatterns),
            ).length
            if (excludedCount > 0) {
              similaritySearchExcludedCount = excludedCount
            }
          }
          try {
            similaritySearchResults = await (
              await this.getRagEngine()
            ).processQuery({
              query,
              scope: {
                files: files.map((f) => f.path),
                folders: folders.map((f) => f.path),
              },
              includeExcludedInScope,
              onQueryProgressChange: onQueryProgressChange,
            })
          } catch (error) {
            console.warn(
              'Scoped RAG retrieval failed for explicit mentions:',
              error,
            )
            const summary = classifyRAGError(error, {
              modelId: this.settings.embeddingModelId,
            })
            similaritySearchResults = []
            similaritySearchEmptyReason = summary.message
              ? `Embedding failed while retrieving snippets from the mentioned files: ${summary.message}`
              : 'Embedding failed while retrieving snippets from the mentioned files.'
          }
        }

        if (similaritySearchResults.length > 0) {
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
          filePrompt = ''
          if (!similaritySearchEmptyReason) {
            if (useVaultSearch) {
              similaritySearchEmptyReason =
                'No vault snippets met the minimum similarity threshold.'
            } else if (
              similaritySearchExcludedCount !== undefined &&
              similaritySearchExcludedCount > 0
            ) {
              const noteLabel =
                similaritySearchExcludedCount === 1 ? 'note' : 'notes'
              if (
                totalUniqueMentionedFiles > 0 &&
                similaritySearchExcludedCount >= totalUniqueMentionedFiles
              ) {
                similaritySearchEmptyReason = `${similaritySearchExcludedCount} mentioned ${noteLabel} ${similaritySearchExcludedCount === 1 ? 'is' : 'are'} excluded by RAG include/exclude patterns.`
              } else {
                similaritySearchEmptyReason = `No snippets from non-excluded mentioned files met the minimum similarity threshold (${similaritySearchExcludedCount} ${noteLabel} ${similaritySearchExcludedCount === 1 ? 'was' : 'were'} excluded by RAG patterns).`
              }
            } else {
              similaritySearchEmptyReason =
                'No snippets from the mentioned files met the minimum similarity threshold.'
            }
          }
        }
      } else {
        filePrompt = allFiles
          .map((file, index) => {
            return `\`\`\`${file.path}\n${fileContents[index]}\n\`\`\`\n`
          })
          .join('')
      }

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
          {
            type: 'text',
            text: `${filePrompt}${blockPrompt}${urlPrompt}\n\n${query}\n\n`,
          },
        ],
        shouldUseRAG,
        similaritySearchResults: similaritySearchResults,
        ...(similaritySearchEmptyReason !== undefined
          ? { similaritySearchEmptyReason }
          : {}),
        ...(similaritySearchExcludedCount !== undefined
          ? { similaritySearchExcludedCount }
          : {}),
      }
    } catch (error) {
      console.error('Failed to compile user message', error)
      onQueryProgressChange?.({
        type: 'idle',
      })
      throw error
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

type CompactionAnchor =
  | {
      kind: 'client'
      compaction: ClientCompaction
    }
  | {
      kind: 'provider'
      compaction: NonNullable<ReturnType<typeof getProviderCompaction>>
    }

function getCompactionAnchor(
  message: ChatMessage,
  providerType: ChatModel['providerType'],
): CompactionAnchor | undefined {
  if (message.role !== 'assistant') return undefined
  if (message.clientCompaction) {
    return {
      kind: 'client',
      compaction: message.clientCompaction,
    }
  }
  const providerCompaction = getProviderCompaction(message, providerType)
  if (providerCompaction) {
    return {
      kind: 'provider',
      compaction: providerCompaction,
    }
  }
  return undefined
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

function getHistoryTokensPerChar(messages: ChatMessage[]): number {
  let tokensPerChar = 0
  for (const message of messages) {
    if (message.role !== 'assistant') continue
    const promptTokens = message.metadata?.usage?.prompt_tokens
    if (promptTokens && message.requestChars) {
      tokensPerChar = promptTokens / message.requestChars
    }
  }
  return tokensPerChar
}

export function hasHistoryCalibration(messages: ChatMessage[]): boolean {
  return getHistoryTokensPerChar(messages) > 0
}
