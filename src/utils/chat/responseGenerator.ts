import { v4 as uuidv4 } from 'uuid'

import { BaseLLMProvider } from '../../core/llm/base'
import {
  getClientHistoryLimit,
  needsContextWindowLookup,
} from '../../core/llm/modelCompatibility'
import { ToolManager } from '../../core/tools/toolManager'
import {
  ChatAssistantMessage,
  ChatMessage,
  ChatToolMessage,
} from '../../types/chat'
import { ChatModel } from '../../types/chat-model.types'
import { RequestTool } from '../../types/llm/request'
import {
  Annotation,
  LLMResponseStreaming,
  ResponseProviderMetadata,
  ToolCallDelta,
} from '../../types/llm/response'
import { LLMProvider } from '../../types/provider.types'
import {
  ToolCallRequest,
  ToolCallResponseStatus,
} from '../../types/tool-call.types'
import { isHttpUrl } from '../fetch-utils'
import { FrameBatchScheduler } from '../frameBatchScheduler'

import {
  DEFAULT_MAX_COMPACTION_INPUT_CHARS,
  summarizeConversation,
} from './compaction'
import { fetchAnnotationTitles } from './fetch-annotation-titles'
import { PromptGenerator, hasHistoryCalibration } from './promptGenerator'
import { getToolCallExecutionId } from './tool-calls'

export type AutoCompactionProgress = {
  mode: 'auto'
  targetUserMessageId: string
}

export type ResponseGeneratorParams = {
  providerClient: BaseLLMProvider<LLMProvider>
  model: ChatModel
  messages: ChatMessage[]
  conversationId: string
  enableTools: boolean
  enableAutoCompaction?: boolean
  continueFromPartialAssistant?: boolean
  maxAutoIterations: number
  promptGenerator: PromptGenerator
  toolManager: ToolManager
  abortSignal?: AbortSignal
  onCompactionStateChange?: (state: AutoCompactionProgress | null) => void
  onCompactionFallback?: (error: unknown) => void
}

const CONTINUE_PARTIAL_ASSISTANT_INSTRUCTION =
  'Continue your previous response from where you stopped without repeating prior text.'

export class ResponseGenerator {
  private readonly providerClient: BaseLLMProvider<LLMProvider>
  private readonly model: ChatModel
  private readonly conversationId: string
  private readonly enableTools: boolean
  private readonly enableAutoCompaction: boolean
  private readonly continueFromPartialAssistant: boolean
  private readonly promptGenerator: PromptGenerator
  private readonly toolManager: ToolManager
  private readonly abortSignal?: AbortSignal
  private readonly onCompactionStateChange?: (
    state: AutoCompactionProgress | null,
  ) => void
  private readonly onCompactionFallback?: (error: unknown) => void
  private readonly receivedMessages: ChatMessage[]
  private readonly maxAutoIterations: number

  private updatedReceivedMessages: ChatMessage[] = []
  private responseMessages: ChatMessage[] = [] // Response messages that are generated after the initial messages
  private subscribers: ((messages: ChatMessage[]) => void)[] = []
  private readonly scheduler = new FrameBatchScheduler(
    () => this.notifySubscribers(),
    () => this.subscribers.length > 0,
  )

  constructor(params: ResponseGeneratorParams) {
    this.providerClient = params.providerClient
    this.model = params.model
    this.conversationId = params.conversationId
    this.enableTools = params.enableTools
    this.enableAutoCompaction = params.enableAutoCompaction ?? false
    this.continueFromPartialAssistant =
      params.continueFromPartialAssistant ?? false
    this.maxAutoIterations = Math.max(1, params.maxAutoIterations) // Ensure maxAutoIterations is at least 1
    this.receivedMessages = [...params.messages]
    this.promptGenerator = params.promptGenerator
    this.toolManager = params.toolManager
    this.abortSignal = params.abortSignal
    this.onCompactionStateChange = params.onCompactionStateChange
    this.onCompactionFallback = params.onCompactionFallback
  }

  public subscribe(callback: (messages: ChatMessage[]) => void) {
    this.subscribers.push(callback)

    return () => {
      this.subscribers = this.subscribers.filter((cb) => cb !== callback)
      if (this.subscribers.length === 0) {
        this.scheduler.cancel()
      }
    }
  }

  public async run() {
    const startedAt = Date.now()
    try {
      await this.runIterations()
    } finally {
      const lastAssistant = [...this.responseMessages]
        .reverse()
        .find((message) => message.role === 'assistant')
      // An aborted run's chat may already have moved on
      if (lastAssistant && !this.abortSignal?.aborted) {
        const elapsedMs = Date.now() - startedAt
        this.updateResponseMessages((messages) =>
          messages.map((message) =>
            message.id === lastAssistant.id && message.role === 'assistant'
              ? {
                  ...message,
                  metadata: {
                    ...message.metadata,
                    durationMs: (message.metadata?.durationMs ?? 0) + elapsedMs,
                  },
                }
              : message,
          ),
        )
      } else {
        this.flushPendingNotification()
      }
    }
  }

  private async runIterations() {
    for (let i = 0; i < this.maxAutoIterations; i++) {
      if (this.abortSignal?.aborted) return
      const { toolCallRequests, availableToolNames } =
        await this.streamSingleResponse(i === 0)
      if (toolCallRequests.length === 0) {
        return
      }

      const toolMessage: ChatToolMessage = {
        role: 'tool' as const,
        id: uuidv4(),
        toolCalls: await Promise.all(
          toolCallRequests.map(async (toolCall) => ({
            request: toolCall,
            response: this.abortSignal?.aborted
              ? { status: ToolCallResponseStatus.Aborted }
              : // Only tools offered in this request may run (disabled tools and
                // enableTools=false are excluded from the offered list).
                !availableToolNames.has(toolCall.name)
                ? {
                    status: ToolCallResponseStatus.Error,
                    error: `Tool ${toolCall.name} is not available.`,
                  }
                : await this.toolManager.prepareCall(
                    toolCall,
                    this.conversationId,
                  ),
          })),
        ),
      }

      // Keep a result for every request so Continue can send a valid tool history.
      if (this.abortSignal?.aborted) {
        toolMessage.toolCalls = toolMessage.toolCalls.map((call) => ({
          ...call,
          response: { status: ToolCallResponseStatus.Aborted },
        }))
      }
      this.updateResponseMessages((messages) => [...messages, toolMessage])
      if (this.abortSignal?.aborted) return

      await Promise.all(
        toolMessage.toolCalls
          .filter(
            (toolCall) =>
              toolCall.response.status === ToolCallResponseStatus.Running,
          )
          .map(async (toolCall) => {
            const response = this.abortSignal?.aborted
              ? { status: ToolCallResponseStatus.Aborted as const }
              : await this.toolManager.callTool({
                  name: toolCall.request.name,
                  args: toolCall.request.arguments,
                  id: getToolCallExecutionId(
                    toolMessage.id,
                    toolCall.request.id,
                  ),
                  signal: this.abortSignal,
                })
            this.updateResponseMessages((messages) =>
              messages.map((message) =>
                message.id === toolMessage.id && message.role === 'tool'
                  ? {
                      ...message,
                      toolCalls: message.toolCalls?.map((tc) =>
                        tc.request.id === toolCall.request.id
                          ? {
                              ...tc,
                              response,
                            }
                          : tc,
                      ),
                    }
                  : message,
              ),
            )
          }),
      )

      const updatedToolMessage = this.responseMessages.find(
        (message) => message.id === toolMessage.id && message.role === 'tool',
      ) as ChatToolMessage | undefined
      if (
        !updatedToolMessage?.toolCalls?.every((toolCall) =>
          [
            ToolCallResponseStatus.Success,
            ToolCallResponseStatus.Error,
          ].includes(toolCall.response.status),
        )
      ) {
        // Exit the auto-iteration loop if any tool call hasn't completed
        // Only 'success' or 'error' states are considered complete
        return
      }
    }
  }

  private async streamSingleResponse(isFirstIteration: boolean): Promise<{
    toolCallRequests: ToolCallRequest[]
    availableToolNames: Set<string>
  }> {
    if (this.abortSignal?.aborted) {
      return {
        toolCallRequests: [],
        availableToolNames: new Set(),
      }
    }

    const allMessages = this.getAllMessages()
    const needsLookup = needsContextWindowLookup(this.model)
    const manualContextWindow =
      'contextWindow' in this.model ? this.model.contextWindow : undefined
    const shouldLookupContextWindow =
      needsLookup && hasHistoryCalibration(allMessages)

    const contextWindowInput: number | Promise<number | undefined> | undefined =
      shouldLookupContextWindow
        ? this.providerClient
            .getContextWindow(this.model.model)
            .then((found) => found ?? manualContextWindow)
        : needsLookup
          ? manualContextWindow
          : undefined

    const contextWindowPromise = Promise.resolve(contextWindowInput)
    const promptPromise = this.promptGenerator.generateRequestMessages({
      messages: allMessages,
      model: this.model,
      contextWindow: contextWindowInput,
    })
    const toolsPromise = this.enableTools
      ? this.toolManager.listAvailableTools()
      : Promise.resolve([])

    const preflightResult = await raceWithAbort(
      Promise.all([contextWindowPromise, promptPromise, toolsPromise]),
      this.abortSignal,
    )
    if (preflightResult.aborted) {
      return {
        toolCallRequests: [],
        availableToolNames: new Set(),
      }
    }

    const [contextWindow, initialGeneratedRequest, availableTools] =
      preflightResult.value
    let generatedRequest = initialGeneratedRequest

    const historyLimit = getClientHistoryLimit(this.model, contextWindow)
    if (
      this.enableAutoCompaction &&
      historyLimit &&
      generatedRequest.didAdvanceHistoryStart &&
      generatedRequest.requestStartId
    ) {
      const maxInputChars = Math.min(
        DEFAULT_MAX_COMPACTION_INPUT_CHARS,
        Math.max(4_000, Math.floor(historyLimit.target * 2)),
      )
      const compacted = await this.tryAutoCompactHistory({
        requestStartId: generatedRequest.requestStartId,
        previousRequestStartId: generatedRequest.previousRequestStartId,
        maxInputChars,
      })
      if (compacted) {
        generatedRequest = await this.promptGenerator.generateRequestMessages({
          messages: this.getAllMessages(),
          model: this.model,
          contextWindow,
        })
      }
    }

    const { requestMessages, requestStartId, requestChars } = generatedRequest
    const lastRequestMessage = requestMessages[requestMessages.length - 1]
    const messagesForRequest =
      this.continueFromPartialAssistant &&
      isFirstIteration &&
      lastRequestMessage?.role === 'assistant'
        ? [
            ...requestMessages,
            {
              role: 'user' as const,
              content: CONTINUE_PARTIAL_ASSISTANT_INSTRUCTION,
            },
          ]
        : requestMessages

    // Set tools to undefined when no tools are available since some providers
    // reject empty tools arrays.
    const tools: RequestTool[] | undefined =
      availableTools.length > 0
        ? availableTools.map((tool) => ({
            type: 'function',
            function: {
              name: tool.name,
              description: tool.description,
              parameters: {
                ...tool.inputSchema,
                properties: tool.inputSchema.properties ?? {},
              },
            },
          }))
        : undefined

    const stream = await this.providerClient.streamResponse(
      this.model,
      {
        model: this.model.model,
        messages: messagesForRequest,
        tools,
        prompt_cache_key: this.conversationId,
        stream: true,
      },
      {
        signal: this.abortSignal,
      },
    )

    const partialAssistantToExtend = isFirstIteration
      ? this.getEligiblePartialAssistantMessage()
      : null

    let responseMessageId: string | null = null
    const ensureResponseAssistantMessage = (): string => {
      if (responseMessageId) return responseMessageId
      // Create or seed an assistant message for the response if it doesn't exist
      if (
        this.responseMessages[this.responseMessages.length - 1]?.role !==
        'assistant'
      ) {
        if (partialAssistantToExtend) {
          this.responseMessages.push({
            ...partialAssistantToExtend,
            toolCallRequests: undefined,
            providerMetadata: retainCompactionProviderMetadata(
              partialAssistantToExtend.providerMetadata,
            ),
            metadata: {
              ...partialAssistantToExtend.metadata,
              model: this.model,
            },
            requestStartId:
              requestStartId ?? partialAssistantToExtend.requestStartId,
            requestChars,
          })
        } else {
          this.responseMessages.push({
            role: 'assistant',
            content: '',
            id: uuidv4(),
            metadata: {
              model: this.model,
            },
            // Recorded so later requests leave out at least the same messages
            requestStartId,
            requestChars,
          })
        }
      }
      const lastMessage =
        this.responseMessages[this.responseMessages.length - 1]
      if (lastMessage?.role !== 'assistant') {
        throw new Error('Last message is not an assistant message')
      }
      responseMessageId = lastMessage.id
      return responseMessageId
    }

    if (!partialAssistantToExtend) {
      ensureResponseAssistantMessage()
    }

    let responseToolCalls: Record<number, ToolCallDelta> = {}
    for await (const chunk of stream) {
      if (
        partialAssistantToExtend &&
        !responseMessageId &&
        !hasChunkPayload(chunk)
      ) {
        continue
      }
      const targetMessageId = ensureResponseAssistantMessage()
      const { updatedToolCalls } = this.processChunk(
        chunk,
        targetMessageId,
        responseToolCalls,
      )
      responseToolCalls = updatedToolCalls
    }
    const toolCallRequests: ToolCallRequest[] = Object.values(responseToolCalls)
      .map((toolCall) => {
        // filter out invalid tool calls without a name
        if (!toolCall.function?.name) {
          return null
        }
        return {
          id: toolCall.id ?? uuidv4(),
          name: toolCall.function.name,
          arguments: toolCall.function.arguments,
        }
      })
      .filter((toolCall) => toolCall !== null)

    if (responseMessageId) {
      this.updateResponseMessages((messages) =>
        messages.map((message) =>
          message.id === responseMessageId && message.role === 'assistant'
            ? {
                ...message,
                toolCallRequests:
                  toolCallRequests.length > 0 ? toolCallRequests : undefined,
              }
            : message,
        ),
      )
    }
    return {
      toolCallRequests: toolCallRequests,
      availableToolNames: new Set(availableTools.map((tool) => tool.name)),
    }
  }

  private processChunk(
    chunk: LLMResponseStreaming,
    responseMessageId: string,
    responseToolCalls: Record<number, ToolCallDelta>,
  ): {
    updatedToolCalls: Record<number, ToolCallDelta>
  } {
    const content = chunk.choices[0]?.delta?.content ?? ''
    const reasoning = chunk.choices[0]?.delta?.reasoning
    const toolCalls = chunk.choices[0]?.delta?.tool_calls
    const rawAnnotations = chunk.choices[0]?.delta?.annotations
    const annotations = rawAnnotations?.filter(
      (annotation) =>
        annotation.type === 'url_citation' &&
        isHttpUrl(annotation.url_citation.url),
    )

    const updatedToolCalls = toolCalls
      ? this.mergeToolCallDeltas(toolCalls, responseToolCalls)
      : responseToolCalls

    if (annotations && annotations.length > 0) {
      // For annotations with empty titles, fetch the title of the URL and update the chat messages
      fetchAnnotationTitles(annotations, (url, title) => {
        this.updateResponseMessages((messages) =>
          messages.map((message) =>
            message.id === responseMessageId && message.role === 'assistant'
              ? {
                  ...message,
                  annotations: message.annotations?.map((a) =>
                    a.type === 'url_citation' && a.url_citation.url === url
                      ? {
                          ...a,
                          url_citation: {
                            ...a.url_citation,
                            title: title ?? undefined,
                          },
                        }
                      : a,
                  ),
                }
              : message,
          ),
        )
      })
    }

    const providerMetadata = chunk.choices[0]?.delta?.providerMetadata

    this.updateResponseMessages(
      (messages) =>
        messages.map((message) =>
          message.id === responseMessageId && message.role === 'assistant'
            ? {
                ...message,
                content: message.content + content,
                reasoning: reasoning
                  ? (message.reasoning ?? '') + reasoning
                  : message.reasoning,
                annotations: this.mergeAnnotations(
                  message.annotations,
                  annotations,
                ),
                metadata: {
                  ...message.metadata,
                  usage: chunk.usage ?? message.metadata?.usage,
                },
                providerMetadata: mergeProviderMetadata(
                  message.providerMetadata,
                  providerMetadata,
                ),
              }
            : message,
        ),
      { batched: true },
    )

    return {
      updatedToolCalls,
    }
  }

  private async tryAutoCompactHistory({
    requestStartId,
    previousRequestStartId,
    maxInputChars,
  }: {
    requestStartId: string
    previousRequestStartId?: string
    maxInputChars: number
  }): Promise<boolean> {
    const allMessages = this.getAllMessages()
    const startIndex = allMessages.findIndex((m) => m.id === requestStartId)
    if (startIndex <= 0) return false

    const previousStartIndex = previousRequestStartId
      ? allMessages.findIndex((m) => m.id === previousRequestStartId)
      : 0
    if (previousStartIndex < 0 || previousStartIndex >= startIndex) {
      return false
    }

    let anchorIndex = -1
    for (let i = startIndex - 1; i >= previousStartIndex; i--) {
      if (allMessages[i].role === 'assistant') {
        anchorIndex = i
        break
      }
    }
    if (anchorIndex === -1) return false

    const anchorMessage = allMessages[anchorIndex]
    if (anchorMessage.role !== 'assistant') return false

    this.onCompactionStateChange?.({
      mode: 'auto',
      targetUserMessageId: requestStartId,
    })

    try {
      const summary = await summarizeConversation({
        providerClient: this.providerClient,
        model: this.model,
        messages: allMessages.slice(previousStartIndex, startIndex),
        promptGenerator: this.promptGenerator,
        maxInputChars,
        abortSignal: this.abortSignal,
      })
      if (this.abortSignal?.aborted) {
        return false
      }

      const updatedAnchor: ChatAssistantMessage = {
        ...anchorMessage,
        clientCompaction: {
          summary,
          mode: 'auto',
        },
      }

      const responseIndex = this.responseMessages.findIndex(
        (m) => m.id === updatedAnchor.id,
      )
      if (responseIndex >= 0) {
        this.updateResponseMessages((messages) =>
          messages.map((message, index) =>
            index === responseIndex ? updatedAnchor : message,
          ),
        )
      } else {
        const receivedIndex = this.receivedMessages.findIndex(
          (m) => m.id === updatedAnchor.id,
        )
        if (receivedIndex >= 0) {
          this.receivedMessages[receivedIndex] = updatedAnchor
          const existingIdx = this.updatedReceivedMessages.findIndex(
            (m) => m.id === updatedAnchor.id,
          )
          if (existingIdx >= 0) {
            this.updatedReceivedMessages[existingIdx] = updatedAnchor
          } else {
            this.updatedReceivedMessages.push(updatedAnchor)
          }
          this.notifySubscribers()
        }
      }
      return true
    } catch (error) {
      if (this.abortSignal?.aborted) {
        throw error
      }
      console.error(
        'Automatic client compaction failed; falling back to history cutoff',
        error,
      )
      this.onCompactionFallback?.(error)
      return false
    } finally {
      this.onCompactionStateChange?.(null)
    }
  }

  private getEligiblePartialAssistantMessage(): ChatAssistantMessage | null {
    if (!this.continueFromPartialAssistant) return null
    const lastReceivedMessage =
      this.receivedMessages[this.receivedMessages.length - 1]
    if (
      !lastReceivedMessage ||
      lastReceivedMessage.role !== 'assistant' ||
      lastReceivedMessage.clientCompaction ||
      lastReceivedMessage.liveVoice
    ) {
      return null
    }
    return lastReceivedMessage
  }

  private getAllMessages(): ChatMessage[] {
    if (this.responseMessages.length === 0) {
      return [...this.receivedMessages]
    }
    const responseIds = new Set(
      this.responseMessages.map((message) => message.id),
    )
    return [
      ...this.receivedMessages.filter(
        (message) => !responseIds.has(message.id),
      ),
      ...this.responseMessages,
    ]
  }

  private updateResponseMessages(
    updaterFunction: (messages: ChatMessage[]) => ChatMessage[],
    options?: { batched?: boolean },
  ) {
    this.responseMessages = updaterFunction(this.responseMessages)
    if (options?.batched) {
      this.scheduler.schedule()
      return
    }
    this.scheduler.cancel()
    this.notifySubscribers()
  }

  private flushPendingNotification() {
    this.scheduler.flush()
  }

  private notifySubscribers() {
    const payload =
      this.updatedReceivedMessages.length > 0
        ? [...this.updatedReceivedMessages, ...this.responseMessages]
        : this.responseMessages
    this.subscribers.forEach((callback) => callback(payload))
  }

  private mergeToolCallDeltas(
    toolCalls: ToolCallDelta[],
    existingToolCalls: Record<number, ToolCallDelta>,
  ): Record<number, ToolCallDelta> {
    const merged = { ...existingToolCalls }

    for (const toolCall of toolCalls) {
      const { index } = toolCall

      if (!merged[index]) {
        merged[index] = toolCall
        continue
      }

      const mergedToolCall: ToolCallDelta = {
        index,
        id: merged[index].id ?? toolCall.id,
        type: merged[index].type ?? toolCall.type,
      }

      if (merged[index].function || toolCall.function) {
        const existingArgs = merged[index].function?.arguments
        const newArgs = toolCall.function?.arguments

        mergedToolCall.function = {
          name: merged[index].function?.name ?? toolCall.function?.name,
          arguments:
            existingArgs || newArgs
              ? [existingArgs ?? '', newArgs ?? ''].join('')
              : undefined,
        }
      }

      merged[index] = mergedToolCall
    }

    return merged
  }

  private mergeAnnotations(
    prevAnnotations?: Annotation[],
    newAnnotations?: Annotation[],
  ): Annotation[] | undefined {
    const validNewAnnotations = newAnnotations?.filter(
      (annotation) =>
        annotation.type === 'url_citation' &&
        isHttpUrl(annotation.url_citation.url),
    )
    if (!validNewAnnotations || validNewAnnotations.length === 0) {
      return prevAnnotations
    }
    if (!prevAnnotations) return validNewAnnotations

    const mergedAnnotations = [...prevAnnotations]
    for (const newAnnotation of validNewAnnotations) {
      if (
        !mergedAnnotations.find(
          (annotation) =>
            annotation.url_citation.url === newAnnotation.url_citation.url,
        )
      ) {
        mergedAnnotations.push(newAnnotation)
      }
    }
    return mergedAnnotations
  }
}

function raceWithAbort<T>(
  promise: Promise<T>,
  signal?: AbortSignal,
): Promise<{ aborted: true } | { aborted: false; value: T }> {
  if (!signal) {
    return promise.then((value) => ({ aborted: false as const, value }))
  }
  if (signal.aborted) {
    void promise.catch(() => {})
    return Promise.resolve({ aborted: true as const })
  }
  const result = promise.then((value) => ({ aborted: false as const, value }))
  let onAbort: () => void
  const aborted = new Promise<{ aborted: true }>((resolve) => {
    onAbort = () => resolve({ aborted: true })
    signal.addEventListener('abort', onAbort, { once: true })
  })
  return Promise.race([result, aborted]).finally(() => {
    signal.removeEventListener('abort', onAbort)
  })
}

function hasChunkPayload(chunk: LLMResponseStreaming): boolean {
  const delta = chunk.choices[0]?.delta
  return Boolean(
    delta?.content ||
      delta?.reasoning ||
      (delta?.tool_calls && delta.tool_calls.length > 0) ||
      delta?.annotations?.some(
        (annotation) =>
          annotation.type === 'url_citation' &&
          isHttpUrl(annotation.url_citation.url),
      ) ||
      delta?.providerMetadata ||
      chunk.usage,
  )
}

// Retain only history-level compaction anchors when extending a partial
// assistant message so turn-specific metadata (e.g. Gemini thoughtSignature,
// DeepSeek reasoningContent) from the previous response cannot leak onto a
// continuation's new tool calls or response.
function retainCompactionProviderMetadata(
  providerMetadata: ResponseProviderMetadata | undefined,
): ResponseProviderMetadata | undefined {
  if (!providerMetadata) return undefined
  const retained: ResponseProviderMetadata = {}
  if (providerMetadata.anthropic?.compaction) {
    retained.anthropic = { compaction: providerMetadata.anthropic.compaction }
  }
  if (providerMetadata.openai?.compaction) {
    retained.openai = providerMetadata.openai
  }
  if (providerMetadata.xai?.compaction) {
    retained.xai = {
      compaction: providerMetadata.xai.compaction,
      ...(providerMetadata.xai.tailLength !== undefined && {
        tailLength: providerMetadata.xai.tailLength,
      }),
    }
  }
  return Object.keys(retained).length > 0 ? retained : undefined
}

// Keep the first entry received per provider (signatures are sent once), but
// the latest compaction, which replaces any earlier one.
function mergeProviderMetadata(
  current: ResponseProviderMetadata | undefined,
  incoming: ResponseProviderMetadata | undefined,
): ResponseProviderMetadata | undefined {
  if (!current || !incoming) return current ?? incoming
  return {
    ...incoming,
    ...current,
    ...(incoming.anthropic && { anthropic: incoming.anthropic }),
    ...(incoming.openai && { openai: incoming.openai }),
    ...(incoming.xai && {
      xai: {
        ...current.xai,
        ...incoming.xai,
      },
    }),
  }
}
