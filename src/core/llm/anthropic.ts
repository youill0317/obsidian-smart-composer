import { BaseAnthropic } from '@anthropic-ai/sdk/client'
import { AuthenticationError } from '@anthropic-ai/sdk/core/error'
import {
  BetaAssistantMessageParam,
  BetaBase64ImageSource,
  BetaCompactionBlockParam,
  BetaContentBlockParam,
  BetaContextManagementConfig,
  BetaImageBlockParam,
  BetaMessage,
  BetaMessageDeltaUsage,
  BetaMessageStreamParams,
  BetaRawMessageStreamEvent,
  BetaTextBlockParam,
  BetaTool,
  BetaToolChoice,
  BetaUsage,
  BetaUserMessageParam,
  Messages,
} from '@anthropic-ai/sdk/resources/beta/messages'
import {
  OutputConfig,
  ThinkingConfigAdaptive,
} from '@anthropic-ai/sdk/resources/messages'
import { Models } from '@anthropic-ai/sdk/resources/models'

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
import { parseImageDataUrl } from '../../utils/llm/image'

import { BaseLLMProvider } from './base'
import {
  LLMAPIKeyInvalidException,
  LLMAPIKeyNotSetException,
} from './exception'
import {
  REASONING_EFFORTS,
  getClaudeMaxOutputTokens,
} from './modelCompatibility'

type AnthropicMessageParam = BetaUserMessageParam | BetaAssistantMessageParam

export class AnthropicProvider extends BaseLLMProvider<
  Extract<LLMProvider, { type: 'anthropic' }>
> {
  private client: BaseAnthropic
  private betaMessages: Messages
  private models: Models

  private static readonly DEFAULT_MAX_TOKENS = 8192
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
    this.client = new BaseAnthropic({
      apiKey: provider.apiKey,
      baseURL: provider.baseUrl
        ? provider.baseUrl.replace(/\/+$/, '')
        : undefined, // use default
      dangerouslyAllowBrowser: true,
    })
    this.betaMessages = new Messages(this.client)
    this.models = new Models(this.client)
  }

  async generateResponse(
    model: ChatModel,
    request: LLMRequestNonStreaming,
    options?: LLMOptions,
  ): Promise<LLMResponseNonStreaming> {
    const { body } = await this.prepareRequest(model, request, options, false)

    try {
      // Streamed even here: the SDK rejects non-streaming requests whose
      // max_tokens could take longer than ten minutes.
      const response = await this.betaMessages
        .stream(body, { signal: options?.signal })
        .finalMessage()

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
      const stream = await this.betaMessages.create(
        { ...body, stream: true },
        { signal: options?.signal, headers },
      )

      return AnthropicProvider.streamResponseGenerator(stream)
    } catch (error) {
      this.handleRequestError(error)
    }
  }

  private async prepareRequest(
    model: ChatModel,
    request: LLMRequest,
    options: LLMOptions | undefined,
    compaction: boolean,
  ): Promise<{
    body: BetaMessageStreamParams
    headers?: Record<string, string>
  }> {
    if (model.providerType !== 'anthropic') {
      throw new Error('Model is not a Anthropic model')
    }

    if (!this.client.apiKey) {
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
    if (error instanceof AuthenticationError) {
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
  ): { body: BetaMessageStreamParams; headers?: Record<string, string> } {
    const systemMessage = AnthropicProvider.validateSystemMessages(
      request.messages,
    )

    const contextManagement: BetaContextManagementConfig | undefined =
      compaction
        ? {
            edits: [
              {
                type: 'compact_20260112',
                // With tools defined, the model may call one instead of
                // summarizing, which yields a compaction block without content.
                ...(!!request.tools?.length && {
                  instructions: AnthropicProvider.COMPACTION_INSTRUCTIONS,
                }),
              },
            ],
          }
        : undefined

    const body: BetaMessageStreamParams = {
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
      ...(contextManagement && {
        context_management: contextManagement,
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
      try {
        const info = await this.models.retrieve(
          encodeURIComponent(model.model),
          undefined,
          {
            signal: options?.signal,
            timeout: AnthropicProvider.MODEL_LOOKUP_TIMEOUT_MS,
            maxRetries: 0,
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
    thinking: ThinkingConfigAdaptive
    output_config?: OutputConfig
  } {
    const { effort } = model.adaptive_thinking ?? {}
    const validEffort = REASONING_EFFORTS.find((e) => e === effort)
    return {
      thinking: { type: 'adaptive', display: 'summarized' },
      ...(validEffort && {
        output_config: { effort: validEffort },
      }),
    }
  }

  static async *streamResponseGenerator(
    stream: AsyncIterable<BetaRawMessageStreamEvent>,
  ): AsyncIterable<LLMResponseStreaming> {
    let messageId = ''
    let model = ''
    let usage: BetaUsage | undefined
    const compactions = new Map<number, string | null>()

    for await (const chunk of stream) {
      if (chunk.type === 'message_start') {
        messageId = chunk.message.id
        model = chunk.message.model
        usage = chunk.message.usage
      } else if (
        chunk.type === 'content_block_start' &&
        chunk.content_block.type === 'compaction'
      ) {
        compactions.set(chunk.index, chunk.content_block.content)
      } else if (
        chunk.type === 'content_block_delta' &&
        chunk.delta.type === 'compaction_delta'
      ) {
        compactions.set(chunk.index, chunk.delta.content)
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
    usage: BetaUsage | undefined,
    delta: BetaMessageDeltaUsage | null | undefined,
  ): BetaUsage | undefined {
    if (!delta) return usage
    if (!usage) {
      return {
        cache_creation: null,
        cache_creation_input_tokens: delta.cache_creation_input_tokens,
        cache_read_input_tokens: delta.cache_read_input_tokens,
        fallback_credit: delta.fallback_credit,
        inference_geo: null,
        input_tokens: delta.input_tokens ?? 0,
        iterations: delta.iterations,
        output_tokens: delta.output_tokens,
        output_tokens_details: delta.output_tokens_details,
        server_tool_use: delta.server_tool_use,
        service_tier: null,
        speed: null,
      }
    }
    return {
      ...usage,
      input_tokens: delta.input_tokens ?? usage.input_tokens,
      output_tokens: delta.output_tokens,
      cache_read_input_tokens:
        delta.cache_read_input_tokens ?? usage.cache_read_input_tokens,
      cache_creation_input_tokens:
        delta.cache_creation_input_tokens ?? usage.cache_creation_input_tokens,
      iterations: delta.iterations ?? usage.iterations,
    }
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
            (part): BetaTextBlockParam | BetaImageBlockParam => {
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
                      media_type:
                        mimeType as BetaBase64ImageSource['media_type'],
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
          (toolCall): BetaContentBlockParam => {
            const parsedArgs = (() => {
              if (toolCall.arguments && toolCall.arguments.length > 0) {
                try {
                  return JSON.parse(toolCall.arguments) as unknown
                } catch {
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

        const compaction: BetaCompactionBlockParam | undefined =
          message.providerMetadata?.anthropic?.compaction

        const messageContent: BetaContentBlockParam[] = [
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
    response: BetaMessage,
  ): LLMResponseNonStreaming {
    const textContent = response.content
      .filter((c) => c.type === 'text')
      .map((c) => c.text)
      .join('')

    const reasoningContent =
      response.content
        .filter((c) => c.type === 'thinking')
        .map((c) => c.thinking)
        .join('') || undefined

    const toolCalls: ToolCall[] = response.content
      .filter((c) => c.type === 'tool_use')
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
    chunk: BetaRawMessageStreamEvent,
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
    const withCacheControl = (
      block: BetaContentBlockParam,
    ): BetaContentBlockParam => {
      switch (block.type) {
        case 'text':
        case 'image':
        case 'tool_use':
        case 'tool_result':
        case 'compaction':
          return {
            ...block,
            cache_control: { type: 'ephemeral' },
          }
        default:
          return block
      }
    }
    const mark = (messageIndex: number, blockIndex?: number) => {
      const message = result[messageIndex]
      if (!message) return
      const content: BetaContentBlockParam[] =
        typeof message.content === 'string'
          ? [{ type: 'text', text: message.content }]
          : message.content
      const index = blockIndex ?? content.length - 1
      const block = content[index]
      if (!block || (block.type === 'text' && !block.text)) return
      result[messageIndex] = {
        ...message,
        content: content.map((b, i) => (i === index ? withCacheControl(b) : b)),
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
  private static parseUsage(usage: BetaUsage): ResponseUsage {
    const iterations = usage.iterations ?? []
    const parts = [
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
      promptTokens += part.input_tokens + read + write
      completionTokens += part.output_tokens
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

  static parseRequestTool(tool: RequestTool): BetaTool {
    return {
      name: tool.function.name,
      input_schema: {
        ...tool.function.parameters,
        type: 'object',
      },
      description: tool.function.description,
    }
  }

  static parseRequestToolChoice(toolChoice: RequestToolChoice): BetaToolChoice {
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
