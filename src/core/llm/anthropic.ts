import { ChatModel } from '../../types/chat-model.types'
import {
  LLMOptions,
  LLMRequest,
  LLMRequestNonStreaming,
  LLMRequestStreaming,
  RequestMessage,
  RequestTool,
  RequestToolChoice,
} from '../../types/llm/request'
import {
  LLMResponseNonStreaming,
  LLMResponseStreaming,
  ResponseUsage,
  ToolCall,
} from '../../types/llm/response'
import { LLMProvider } from '../../types/provider.types'
import {
  HttpRequestError,
  getJson,
  postStream,
} from '../../utils/llm/httpTransport'
import { parseImageDataUrl } from '../../utils/llm/image'
import { parseJsonSseStream } from '../../utils/llm/sse'

import { BaseLLMProvider } from './base'
import {
  LLMAPIKeyInvalidException,
  LLMAPIKeyNotSetException,
} from './exception'
import {
  REASONING_EFFORTS,
  getClaudeMaxOutputTokens,
} from './modelCompatibility'

const DEFAULT_ANTHROPIC_BASE_URL = 'https://api.anthropic.com'
const ANTHROPIC_VERSION = '2023-06-01'

export type AnthropicCacheControl = {
  type: 'ephemeral'
}

export type AnthropicBase64ImageMediaType =
  | 'image/jpeg'
  | 'image/png'
  | 'image/gif'
  | 'image/webp'

export type AnthropicTextBlockParam = {
  type: 'text'
  text: string
  cache_control?: AnthropicCacheControl
}

export type AnthropicImageBlockParam = {
  type: 'image'
  source: {
    type: 'base64'
    media_type: AnthropicBase64ImageMediaType
    data: string
  }
  cache_control?: AnthropicCacheControl
}

export type AnthropicToolUseBlockParam = {
  type: 'tool_use'
  id: string
  name: string
  input: unknown
  cache_control?: AnthropicCacheControl
}

export type AnthropicToolResultBlockParam = {
  type: 'tool_result'
  tool_use_id: string
  content: string
  cache_control?: AnthropicCacheControl
}

export type AnthropicCompactionBlockParam = {
  type: 'compaction'
  content: string
  cache_control?: AnthropicCacheControl
}

export type AnthropicContentBlockParam =
  | AnthropicTextBlockParam
  | AnthropicImageBlockParam
  | AnthropicToolUseBlockParam
  | AnthropicToolResultBlockParam
  | AnthropicCompactionBlockParam

export type AnthropicMessageParam = {
  role: 'user' | 'assistant'
  content: string | AnthropicContentBlockParam[]
}

export type AnthropicTool = {
  name: string
  description?: string
  input_schema: Record<string, unknown> & { type: 'object' }
}

export type AnthropicToolChoice =
  | { type: 'none' }
  | { type: 'auto' }
  | { type: 'any' }
  | { type: 'tool'; name: string }

export type AnthropicThinkingConfig = {
  type: 'adaptive'
  display: 'summarized'
}

export type AnthropicOutputConfig = {
  effort: (typeof REASONING_EFFORTS)[number]
}

export type AnthropicContextManagement = {
  edits: {
    type: 'compact_20260112'
    instructions?: string
  }[]
}

export type AnthropicMessageCreateParams = {
  model: string
  messages: AnthropicMessageParam[]
  system?: AnthropicTextBlockParam[]
  thinking?: AnthropicThinkingConfig
  output_config?: AnthropicOutputConfig
  tools?: AnthropicTool[]
  tool_choice?: AnthropicToolChoice
  max_tokens: number
  temperature?: number
  top_p?: number
  context_management?: AnthropicContextManagement
  stream?: boolean
}

export type AnthropicUsageIteration = {
  type?: string
  input_tokens?: number | null
  output_tokens?: number | null
  cache_read_input_tokens?: number | null
  cache_creation_input_tokens?: number | null
}

export type AnthropicUsage = {
  input_tokens?: number | null
  output_tokens?: number | null
  cache_read_input_tokens?: number | null
  cache_creation_input_tokens?: number | null
  iterations?: AnthropicUsageIteration[]
}

export type AnthropicResponseTextBlock = {
  type: 'text'
  text: string
}

export type AnthropicResponseThinkingBlock = {
  type: 'thinking'
  thinking: string
  signature?: string
}

export type AnthropicResponseToolUseBlock = {
  type: 'tool_use'
  id: string
  name: string
  input: unknown
}

export type AnthropicResponseCompactionBlock = {
  type: 'compaction'
  content?: string | null
}

export type AnthropicResponseContentBlock =
  | AnthropicResponseTextBlock
  | AnthropicResponseThinkingBlock
  | AnthropicResponseToolUseBlock
  | AnthropicResponseCompactionBlock

export type AnthropicMessage = {
  id: string
  type?: 'message'
  role: 'assistant'
  model: string
  content: AnthropicResponseContentBlock[]
  stop_reason: string | null
  stop_sequence?: string | null
  usage: AnthropicUsage
}

export type AnthropicContentBlockDelta =
  | { type: 'text_delta'; text: string }
  | { type: 'thinking_delta'; thinking: string }
  | { type: 'signature_delta'; signature: string }
  | { type: 'input_json_delta'; partial_json: string }
  | { type: 'compaction_delta'; content?: string | null }

export type AnthropicErrorEvent = {
  type: 'error'
  error?: {
    type?: string
    message?: string
  }
}

export type AnthropicMessageStreamEvent =
  | { type: 'message_start'; message: AnthropicMessage }
  | {
      type: 'content_block_start'
      index: number
      content_block: AnthropicResponseContentBlock
    }
  | {
      type: 'content_block_delta'
      index: number
      delta: AnthropicContentBlockDelta
    }
  | { type: 'content_block_stop'; index: number }
  | {
      type: 'message_delta'
      delta?: {
        stop_reason?: string | null
        stop_sequence?: string | null
      }
      usage?: Partial<AnthropicUsage> | null
    }
  | { type: 'message_stop' }
  | { type: 'ping' }
  | AnthropicErrorEvent

export type AnthropicModelInfo = {
  id?: string
  max_tokens?: number | null
}

export class AnthropicProvider extends BaseLLMProvider<
  Extract<LLMProvider, { type: 'anthropic' }>
> {
  private readonly baseUrl: string
  private readonly apiKey: string
  private fetchFn?: typeof fetch

  private static readonly DEFAULT_MAX_TOKENS = 8192
  private static readonly DEFAULT_MAX_RETRIES = 2
  private static readonly COMPACTION_BETA = 'compact-2026-01-12'
  private static readonly COMPACTION_INSTRUCTIONS =
    'Summarize the transcript inside <summary></summary> tags. Include relevant information in the summary for continuing the task in the next context window. Do not call any tools while writing this summary; respond with text only.'
  private static readonly MODEL_LOOKUP_TIMEOUT_MS = 3000
  // Max output per provider and model from the Models API (null: unknown)
  private static readonly maxOutputTokensCache = new Map<
    string,
    number | null
  >()

  constructor(provider: Extract<LLMProvider, { type: 'anthropic' }>) {
    super(provider)
    this.baseUrl = provider.baseUrl
      ? provider.baseUrl.replace(/\/+$/, '')
      : DEFAULT_ANTHROPIC_BASE_URL
    this.apiKey = provider.apiKey ?? ''
  }

  async generateResponse(
    model: ChatModel,
    request: LLMRequestNonStreaming,
    options?: LLMOptions,
  ): Promise<LLMResponseNonStreaming> {
    const { body, headers } = await this.prepareRequest(
      model,
      request,
      options,
      false,
    )

    try {
      // Streamed even here: non-streaming requests with high max_tokens can
      // hit idle timeouts on long generations.
      const streamSource = await postStream(
        `${this.baseUrl}/v1/messages`,
        { ...body, stream: true },
        {
          headers: this.getRequestHeaders(headers),
          signal: options?.signal,
          fetchFn: this.getFetchFn(),
          maxRetries: AnthropicProvider.DEFAULT_MAX_RETRIES,
        },
      )
      const response = await AnthropicProvider.accumulateStreamedMessage(
        parseJsonSseStream<AnthropicMessageStreamEvent>(streamSource),
      )

      return AnthropicProvider.parseNonStreamingResponse(response)
    } catch (error) {
      this.handleRequestError(error)
    }
  }

  async streamResponse(
    model: ChatModel,
    request: LLMRequestStreaming,
    options?: LLMOptions,
  ): Promise<AsyncIterable<LLMResponseStreaming>> {
    const { body, headers } = await this.prepareRequest(
      model,
      request,
      options,
      true,
    )

    try {
      const streamSource = await postStream(
        `${this.baseUrl}/v1/messages`,
        { ...body, stream: true },
        {
          headers: this.getRequestHeaders(headers),
          signal: options?.signal,
          fetchFn: this.getFetchFn(),
          maxRetries: AnthropicProvider.DEFAULT_MAX_RETRIES,
        },
      )

      return AnthropicProvider.streamResponseGenerator(
        parseJsonSseStream<AnthropicMessageStreamEvent>(streamSource),
      )
    } catch (error) {
      this.handleRequestError(error)
    }
  }

  private getFetchFn(): typeof fetch {
    return this.fetchFn ?? ((input, init) => globalThis.fetch(input, init))
  }

  private getRequestHeaders(
    extraHeaders?: Record<string, string>,
  ): Record<string, string> {
    return {
      'anthropic-version': ANTHROPIC_VERSION,
      'x-api-key': this.apiKey,
      'anthropic-dangerous-direct-browser-access': 'true',
      ...(extraHeaders ?? {}),
    }
  }

  private async prepareRequest(
    model: ChatModel,
    request: LLMRequest,
    options: LLMOptions | undefined,
    compaction: boolean,
  ): Promise<{
    body: AnthropicMessageCreateParams
    headers?: Record<string, string>
  }> {
    if (model.providerType !== 'anthropic') {
      throw new Error('Model is not a Anthropic model')
    }

    if (!this.apiKey) {
      throw new LLMAPIKeyNotSetException(
        `Provider ${this.provider.id} API key is missing. Please set it in settings menu.`,
      )
    }

    return AnthropicProvider.buildRequest(
      model,
      request,
      await this.getMaxTokens(model, request, options),
      compaction,
    )
  }

  private handleRequestError(error: unknown): never {
    if (error instanceof HttpRequestError && error.status === 401) {
      // Anthropic's CORS Policy Change (March 2025)
      // Issue: https://github.com/glowingjade/obsidian-smart-composer/issues/286
      //
      // Anthropic recently changed their CORS policy for new individual accounts:
      // - New individual accounts now have CORS restrictions by default
      // - The error occurs even with valid API keys and anthropic-dangerous-direct-browser-access: true
      // - The error message contains "CORS requests are not allowed for this Organization"
      //
      // Solution: Users need to create an organization in their Anthropic account
      if (
        error.message.includes(
          'CORS requests are not allowed for this Organization',
        )
      ) {
        throw new LLMAPIKeyInvalidException(
          `Provider ${this.provider.id} is experiencing a CORS issue. This is a known issue with new individual Anthropic accounts.

To resolve this issue:

1. Go to https://console.anthropic.com/settings/organization
2. Create a new organization
3. Your API key should work properly after creating an organization

For more information, please refer to the following issue:
https://github.com/glowingjade/obsidian-smart-composer/issues/286`,
          error,
        )
      }
      throw new LLMAPIKeyInvalidException(
        `Provider ${this.provider.id} API key is invalid. Please update it in settings menu.`,
        error,
      )
    }

    throw error
  }

  // Only conversation requests are compacted: a one-shot request needs its
  // whole input, and nothing keeps the summary for a later request.
  static buildRequest(
    model: ChatModel & { providerType: 'anthropic' },
    request: LLMRequest,
    maxTokens: number,
    compaction: boolean,
  ): { body: AnthropicMessageCreateParams; headers?: Record<string, string> } {
    const systemMessage = AnthropicProvider.validateSystemMessages(
      request.messages,
    )

    const body: AnthropicMessageCreateParams = {
      model: request.model,
      messages: AnthropicProvider.addCacheBreakpoints(
        AnthropicProvider.buildMessages(request.messages),
      ),
      system: systemMessage
        ? [
            {
              type: 'text',
              text: systemMessage,
              cache_control: { type: 'ephemeral' },
            },
          ]
        : undefined,
      ...AnthropicProvider.buildThinkingParams(model),
      tools: request.tools?.map((t) => AnthropicProvider.parseRequestTool(t)),
      tool_choice: request.tool_choice
        ? AnthropicProvider.parseRequestToolChoice(request.tool_choice)
        : undefined,
      max_tokens: maxTokens,
      temperature: request.temperature,
      top_p: request.top_p,
      ...(compaction && {
        context_management: {
          edits: [
            {
              type: 'compact_20260112' as const,
              // With tools defined, the model may call one instead of
              // summarizing, which yields a compaction block without content.
              ...(!!request.tools?.length && {
                instructions: AnthropicProvider.COMPACTION_INSTRUCTIONS,
              }),
            },
          ],
        },
      }),
    }
    return {
      body,
      headers: compaction
        ? { 'anthropic-beta': AnthropicProvider.COMPACTION_BETA }
        : undefined,
    }
  }

  // The model's maximum output, from the known models or else the Models API.
  // If neither knows it, the previous default is kept, since asking for more
  // than a model allows is rejected.
  private async getMaxTokens(
    model: ChatModel & { providerType: 'anthropic' },
    request: LLMRequest,
    options?: LLMOptions,
  ): Promise<number> {
    if (request.max_tokens) return request.max_tokens
    const known = getClaudeMaxOutputTokens(model.model)
    if (known) return known

    const key = `${this.provider.id}/${model.model}`
    if (!AnthropicProvider.maxOutputTokensCache.has(key)) {
      const controller = new AbortController()
      const timeoutId = setTimeout(() => {
        controller.abort(new Error('Model lookup timed out'))
      }, AnthropicProvider.MODEL_LOOKUP_TIMEOUT_MS)

      const parentSignal = options?.signal
      const onParentAbort = () => {
        controller.abort(parentSignal?.reason)
      }

      if (parentSignal) {
        if (parentSignal.aborted) {
          clearTimeout(timeoutId)
          controller.abort(parentSignal.reason)
        } else {
          parentSignal.addEventListener('abort', onParentAbort, { once: true })
        }
      }

      try {
        const info = await getJson<AnthropicModelInfo>(
          `${this.baseUrl}/v1/models/${encodeURIComponent(model.model)}`,
          {
            headers: this.getRequestHeaders(),
            signal: controller.signal,
            fetchFn: this.getFetchFn(),
          },
        )
        const max = info.max_tokens
        AnthropicProvider.maxOutputTokensCache.set(
          key,
          typeof max === 'number' && max > 0 ? max : null,
        )
      } catch {
        if (!options?.signal?.aborted) {
          AnthropicProvider.maxOutputTokensCache.set(key, null)
        }
      } finally {
        clearTimeout(timeoutId)
        parentSignal?.removeEventListener('abort', onParentAbort)
      }
    }
    return (
      AnthropicProvider.maxOutputTokensCache.get(key) ??
      AnthropicProvider.DEFAULT_MAX_TOKENS
    )
  }

  // Thinking is adaptive and always on. It takes `output_config.effort` and
  // always returns summaries.
  static buildThinkingParams(
    model: ChatModel & { providerType: 'anthropic' },
  ): {
    thinking: AnthropicThinkingConfig
    output_config?: AnthropicOutputConfig
  } {
    const { effort } = model.adaptive_thinking ?? {}
    const validEffort =
      effort && (REASONING_EFFORTS as readonly string[]).includes(effort)
        ? (effort as AnthropicOutputConfig['effort'])
        : undefined
    return {
      thinking: { type: 'adaptive', display: 'summarized' },
      ...(validEffort && {
        output_config: { effort: validEffort },
      }),
    }
  }

  private static createStreamError(event: AnthropicErrorEvent): Error {
    const errorType = event.error?.type
    const errorMessage = event.error?.message
    if (errorType && errorMessage) {
      return new Error(`Anthropic stream error (${errorType}): ${errorMessage}`)
    }
    if (errorMessage) {
      return new Error(`Anthropic stream error: ${errorMessage}`)
    }
    if (errorType) {
      return new Error(`Anthropic stream error (${errorType})`)
    }
    return new Error('Anthropic stream error')
  }

  static async accumulateStreamedMessage(
    stream: AsyncIterable<AnthropicMessageStreamEvent>,
  ): Promise<AnthropicMessage> {
    let message: AnthropicMessage | undefined
    const blocks = new Map<number, AnthropicResponseContentBlock>()
    const toolInputJson = new Map<number, string>()

    const finalizeToolInput = (index: number) => {
      const partialJson = toolInputJson.get(index)
      if (partialJson === undefined) return
      toolInputJson.delete(index)
      if (partialJson.length === 0) return
      const block = blocks.get(index)
      if (block?.type === 'tool_use') {
        block.input = JSON.parse(partialJson) as unknown
      }
    }

    for await (const chunk of stream) {
      if (chunk.type === 'error') {
        throw AnthropicProvider.createStreamError(chunk)
      }

      if (chunk.type === 'message_start') {
        message = {
          ...chunk.message,
          role: chunk.message.role ?? 'assistant',
          content: [],
          usage: chunk.message.usage ?? {},
        }
        if (Array.isArray(chunk.message.content)) {
          chunk.message.content.forEach((block, index) => {
            blocks.set(index, { ...block })
          })
        }
      } else if (chunk.type === 'content_block_start') {
        blocks.set(chunk.index, { ...chunk.content_block })
        if (chunk.content_block.type === 'tool_use') {
          toolInputJson.set(chunk.index, '')
        }
      } else if (chunk.type === 'content_block_delta') {
        const block = blocks.get(chunk.index)
        if (!block) continue

        if (chunk.delta.type === 'text_delta' && block.type === 'text') {
          block.text += chunk.delta.text
        } else if (
          chunk.delta.type === 'thinking_delta' &&
          block.type === 'thinking'
        ) {
          block.thinking += chunk.delta.thinking
        } else if (
          chunk.delta.type === 'signature_delta' &&
          block.type === 'thinking'
        ) {
          block.signature = (block.signature ?? '') + chunk.delta.signature
        } else if (
          chunk.delta.type === 'input_json_delta' &&
          block.type === 'tool_use'
        ) {
          toolInputJson.set(
            chunk.index,
            (toolInputJson.get(chunk.index) ?? '') + chunk.delta.partial_json,
          )
        } else if (
          chunk.delta.type === 'compaction_delta' &&
          block.type === 'compaction'
        ) {
          block.content = chunk.delta.content ?? null
        }
      } else if (chunk.type === 'content_block_stop') {
        finalizeToolInput(chunk.index)
      } else if (chunk.type === 'message_delta' && message) {
        if (chunk.delta?.stop_reason !== undefined) {
          message.stop_reason = chunk.delta.stop_reason
        }
        if (chunk.delta?.stop_sequence !== undefined) {
          message.stop_sequence = chunk.delta.stop_sequence
        }
        message.usage =
          AnthropicProvider.mergeUsage(message.usage, chunk.usage) ??
          message.usage
      }
    }

    if (!message) {
      throw new Error('Anthropic stream ended without a message_start event')
    }

    for (const index of Array.from(toolInputJson.keys())) {
      finalizeToolInput(index)
    }

    message.content = Array.from(blocks.entries())
      .sort(([a], [b]) => a - b)
      .map(([, block]) => block)

    return message
  }

  static async *streamResponseGenerator(
    stream: AsyncIterable<AnthropicMessageStreamEvent>,
  ): AsyncIterable<LLMResponseStreaming> {
    let messageId = ''
    let model = ''
    let usage: AnthropicUsage | undefined
    const compactions = new Map<number, string | null>()

    for await (const chunk of stream) {
      if (chunk.type === 'error') {
        throw AnthropicProvider.createStreamError(chunk)
      }

      if (chunk.type === 'message_start') {
        messageId = chunk.message.id
        model = chunk.message.model
        usage = chunk.message.usage
      } else if (
        chunk.type === 'content_block_start' &&
        chunk.content_block.type === 'compaction'
      ) {
        compactions.set(chunk.index, chunk.content_block.content ?? null)
      } else if (
        chunk.type === 'content_block_delta' &&
        chunk.delta.type === 'compaction_delta'
      ) {
        compactions.set(chunk.index, chunk.delta.content ?? null)
      } else if (
        chunk.type === 'content_block_start' ||
        chunk.type === 'content_block_delta'
      ) {
        const parsedChunk = AnthropicProvider.parseStreamingResponseChunk(
          chunk,
          messageId,
          model,
        )
        if (parsedChunk !== null) {
          yield parsedChunk
        }
      } else if (chunk.type === 'content_block_stop') {
        const content = compactions.get(chunk.index)
        if (typeof content === 'string') {
          yield {
            id: messageId,
            choices: [
              {
                finish_reason: null,
                delta: {
                  providerMetadata: {
                    anthropic: { compaction: { type: 'compaction', content } },
                  },
                },
              },
            ],
            object: 'chat.completion.chunk',
            model: model,
          }
        }
      } else if (chunk.type === 'message_delta') {
        usage = AnthropicProvider.mergeUsage(usage, chunk.usage)
      }
    }

    // After the stream is complete, yield the final usage
    yield {
      id: messageId,
      choices: [],
      object: 'chat.completion.chunk',
      model: model,
      usage: usage
        ? AnthropicProvider.parseUsage(usage)
        : { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
    }
  }

  // message_delta usage is cumulative, so its counts replace earlier ones.
  private static mergeUsage(
    usage: AnthropicUsage | undefined,
    delta: Partial<AnthropicUsage> | null | undefined,
  ): AnthropicUsage | undefined {
    if (!delta) return usage
    const defined = Object.fromEntries(
      Object.entries(delta).filter(([, value]) => value != null),
    )
    return { ...usage, ...defined } as AnthropicUsage
  }

  // The latest compaction block replaces everything before its assistant
  // message, so the earlier messages are not sent.
  static buildMessages(messages: RequestMessage[]): AnthropicMessageParam[] {
    let start = 0
    messages.forEach((message, index) => {
      if (
        message.role === 'assistant' &&
        message.providerMetadata?.anthropic?.compaction
      ) {
        start = index
      }
    })
    return messages
      .slice(start)
      .map((m) => AnthropicProvider.parseRequestMessage(m))
      .filter((m): m is AnthropicMessageParam => m !== null)
  }

  static parseRequestMessage(
    message: RequestMessage,
  ): AnthropicMessageParam | null {
    switch (message.role) {
      case 'user': {
        if (Array.isArray(message.content)) {
          const content = message.content.map(
            (part): AnthropicTextBlockParam | AnthropicImageBlockParam => {
              switch (part.type) {
                case 'text':
                  return { type: 'text', text: part.text }
                case 'image_url': {
                  const { mimeType, base64Data } = parseImageDataUrl(
                    part.image_url.url,
                  )
                  AnthropicProvider.validateImageType(mimeType)
                  return {
                    type: 'image',
                    source: {
                      data: base64Data,
                      media_type: mimeType as AnthropicBase64ImageMediaType,
                      type: 'base64',
                    },
                  }
                }
              }
            },
          )
          return { role: 'user', content }
        }
        return { role: 'user', content: message.content }
      }
      case 'assistant': {
        const anthropicToolCalls = message.tool_calls?.map(
          (toolCall): AnthropicToolUseBlockParam => {
            const parsedArgs = (() => {
              if (toolCall.arguments && toolCall.arguments.length > 0) {
                try {
                  return JSON.parse(toolCall.arguments) as unknown
                } catch (error) {
                  return {}
                }
              }
              return {}
            })()

            return {
              type: 'tool_use' as const,
              id: toolCall.id,
              name: toolCall.name,
              input: parsedArgs,
            }
          },
        )

        const compaction = message.providerMetadata?.anthropic?.compaction

        const messageContent: AnthropicContentBlockParam[] = [
          ...(compaction ? [compaction] : []),
          ...(message.content.trim() === ''
            ? []
            : [
                {
                  type: 'text' as const,
                  text: message.content,
                },
              ]),
          ...(anthropicToolCalls ? anthropicToolCalls : []),
        ]

        if (messageContent.length === 0) {
          // No content or tool calls, skip the message
          return null
        }

        return { role: 'assistant', content: messageContent }
      }
      case 'system': {
        // System messages should be extracted and handled separately
        return null
      }
      case 'tool': {
        return {
          role: 'user',
          content: [
            {
              type: 'tool_result',
              tool_use_id: message.tool_call.id,
              content: message.content,
            },
          ],
        }
      }
    }
  }

  static parseNonStreamingResponse(
    response: AnthropicMessage,
  ): LLMResponseNonStreaming {
    const textContent = response.content
      .filter((c): c is AnthropicResponseTextBlock => c.type === 'text')
      .map((c) => c.text)
      .join('')

    const reasoningContent =
      response.content
        .filter(
          (c): c is AnthropicResponseThinkingBlock => c.type === 'thinking',
        )
        .map((c) => c.thinking)
        .join('') || undefined

    const toolCalls: ToolCall[] = response.content
      .filter((c): c is AnthropicResponseToolUseBlock => c.type === 'tool_use')
      .map((c): ToolCall => {
        return {
          id: c.id,
          type: 'function',
          function: {
            name: c.name,
            arguments: JSON.stringify(c.input),
          },
        }
      })

    return {
      id: response.id,
      choices: [
        {
          finish_reason: response.stop_reason,
          message: {
            content: textContent,
            reasoning: reasoningContent,
            tool_calls: toolCalls.length > 0 ? toolCalls : undefined,
            role: response.role,
          },
        },
      ],
      model: response.model,
      object: 'chat.completion',
      usage: AnthropicProvider.parseUsage(response.usage),
    }
  }

  static parseStreamingResponseChunk(
    chunk: AnthropicMessageStreamEvent,
    messageId: string,
    model: string,
  ): LLMResponseStreaming | null {
    if (
      chunk.type !== 'content_block_start' &&
      chunk.type !== 'content_block_delta'
    ) {
      throw new Error('Unsupported chunk type')
    }

    if (chunk.type === 'content_block_start') {
      if (chunk.content_block.type === 'tool_use') {
        return {
          id: messageId,
          choices: [
            {
              finish_reason: null,
              delta: {
                tool_calls: [
                  {
                    index: chunk.index,
                    id: chunk.content_block.id,
                    type: 'function',
                    function: {
                      name: chunk.content_block.name,
                      // arguments are not provided in the start event
                    },
                  },
                ],
              },
            },
          ],
          object: 'chat.completion.chunk',
          model: model,
        }
      }
    }

    if (chunk.type === 'content_block_delta') {
      if (chunk.delta.type === 'text_delta') {
        return {
          id: messageId,
          choices: [
            {
              finish_reason: null,
              delta: {
                content: chunk.delta.text,
              },
            },
          ],
          object: 'chat.completion.chunk',
          model: model,
        }
      } else if (chunk.delta.type === 'thinking_delta') {
        return {
          id: messageId,
          choices: [
            {
              finish_reason: null,
              delta: {
                reasoning: chunk.delta.thinking,
              },
            },
          ],
          object: 'chat.completion.chunk',
          model: model,
        }
      } else if (chunk.delta.type === 'input_json_delta') {
        return {
          id: messageId,
          choices: [
            {
              finish_reason: null,
              delta: {
                tool_calls: [
                  {
                    index: chunk.index,
                    function: {
                      arguments: chunk.delta.partial_json,
                    },
                  },
                ],
              },
            },
          ],
          object: 'chat.completion.chunk',
          model: model,
        }
      }
    }
    return null
  }

  // Message breakpoints, next to the one on the system prompt: the compaction
  // block, the end of the history before the newest user turn (so a change
  // inside that turn only rewrites what follows), and the last block. A
  // breakpoint already set is not counted twice, so at most four are sent.
  static addCacheBreakpoints(
    messages: AnthropicMessageParam[],
  ): AnthropicMessageParam[] {
    const result = [...messages]
    const mark = (messageIndex: number, blockIndex?: number) => {
      const message = result[messageIndex]
      if (!message) return
      const content: AnthropicContentBlockParam[] =
        typeof message.content === 'string'
          ? [{ type: 'text', text: message.content }]
          : message.content
      const index = blockIndex ?? content.length - 1
      const block = content[index]
      if (!block || (block.type === 'text' && !block.text)) return
      result[messageIndex] = {
        ...message,
        content: content.map((b, i) =>
          i === index
            ? {
                ...b,
                cache_control: { type: 'ephemeral' },
              }
            : b,
        ),
      }
    }

    result.forEach((message, messageIndex) => {
      if (typeof message.content === 'string') return
      message.content.forEach((block, blockIndex) => {
        if (block.type === 'compaction') {
          mark(messageIndex, blockIndex)
        }
      })
    })

    // Tool results are sent as user messages but belong to the current turn.
    let newestUserTurn = -1
    result.forEach((message, index) => {
      if (
        message.role === 'user' &&
        (typeof message.content === 'string' ||
          message.content.some((block) => block.type !== 'tool_result'))
      ) {
        newestUserTurn = index
      }
    })
    if (newestUserTurn > 0) {
      mark(newestUserTurn - 1)
    }

    mark(result.length - 1)
    return result
  }

  // input_tokens excludes the tokens read from or written to the cache. With
  // compaction, the top-level counts leave out the compaction pass, which is
  // billed too and is only listed in `iterations`.
  private static parseUsage(usage: AnthropicUsage): ResponseUsage {
    const iterations = usage.iterations ?? []
    const parts: AnthropicUsageIteration[] = [
      usage,
      ...iterations.filter((iteration) => iteration.type === 'compaction'),
    ]
    let promptTokens = 0
    let completionTokens = 0
    let cacheRead = 0
    let cacheWrite = 0
    for (const part of parts) {
      const read = part.cache_read_input_tokens ?? 0
      const write = part.cache_creation_input_tokens ?? 0
      promptTokens += (part.input_tokens ?? 0) + read + write
      completionTokens += part.output_tokens ?? 0
      cacheRead += read
      cacheWrite += write
    }
    return {
      prompt_tokens: promptTokens,
      completion_tokens: completionTokens,
      total_tokens: promptTokens + completionTokens,
      cache_read_tokens: cacheRead,
      cache_write_tokens: cacheWrite,
    }
  }

  static validateSystemMessages(
    messages: RequestMessage[],
  ): string | undefined {
    const systemMessages = messages.filter((m) => m.role === 'system')
    if (systemMessages.length > 1) {
      throw new Error(`Anthropic does not support more than one system message`)
    }
    const systemMessage =
      systemMessages.length > 0 ? systemMessages[0].content : undefined
    if (systemMessage && typeof systemMessage !== 'string') {
      throw new Error(
        `Anthropic only supports string content for system messages`,
      )
    }
    return systemMessage
  }

  private static validateImageType(mimeType: string) {
    const SUPPORTED_IMAGE_TYPES = [
      'image/jpeg',
      'image/png',
      'image/gif',
      'image/webp',
    ]
    if (!SUPPORTED_IMAGE_TYPES.includes(mimeType)) {
      throw new Error(
        `Anthropic does not support image type ${mimeType}. Supported types: ${SUPPORTED_IMAGE_TYPES.join(
          ', ',
        )}`,
      )
    }
  }

  static parseRequestTool(tool: RequestTool): AnthropicTool {
    return {
      name: tool.function.name,
      input_schema: {
        ...tool.function.parameters,
        type: 'object',
      },
      description: tool.function.description,
    }
  }

  static parseRequestToolChoice(
    toolChoice: RequestToolChoice,
  ): AnthropicToolChoice {
    if (toolChoice === 'none') {
      return {
        type: 'none',
      }
    }
    if (toolChoice === 'auto') {
      return {
        type: 'auto',
      }
    }
    if (toolChoice === 'required') {
      return {
        type: 'any',
      }
    }
    if (typeof toolChoice === 'object' && toolChoice.type === 'function') {
      return {
        type: 'tool',
        name: toolChoice.function.name,
      }
    }
    throw new Error(`Unsupported tool choice: ${JSON.stringify(toolChoice)}`)
  }
}
