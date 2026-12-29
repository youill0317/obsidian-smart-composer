import { v4 as uuidv4 } from 'uuid'

import { ChatModel } from '../../types/chat-model.types'
import {
  LLMOptions,
  LLMRequest,
  LLMRequestNonStreaming,
  LLMRequestStreaming,
  RequestMessage,
  RequestTool,
} from '../../types/llm/request'
import {
  LLMResponseNonStreaming,
  LLMResponseStreaming,
  ResponseUsage,
} from '../../types/llm/response'
import { LLMProvider } from '../../types/provider.types'
import {
  HttpRequestError,
  getJson,
  postJson,
  postStream,
} from '../../utils/llm/httpTransport'
import { parseImageDataUrl } from '../../utils/llm/image'
import { parseJsonSseStream } from '../../utils/llm/sse'

import { BaseLLMProvider } from './base'
import {
  LLMAPIKeyInvalidException,
  LLMAPIKeyNotSetException,
  LLMRateLimitExceededException,
} from './exception'
import { GEMINI_THINKING_LEVELS } from './modelCompatibility'

const DEFAULT_GEMINI_BASE_URL = 'https://generativelanguage.googleapis.com'

type ThinkingLevel = 'LOW' | 'MEDIUM' | 'HIGH' | 'XHIGH'

type ThinkingConfig = {
  includeThoughts?: boolean
  thinkingLevel?: ThinkingLevel
}

type Schema = {
  type?: string
  description?: string
  properties?: Record<string, Schema>
  required?: string[]
  items?: Schema
  enum?: string[]
  [key: string]: unknown
}

type FunctionDeclaration = {
  name: string
  description?: string
  parameters?: Schema
}

type Tool = {
  functionDeclarations?: FunctionDeclaration[]
}

type FunctionCall = {
  id?: string
  name?: string
  args?: Record<string, unknown>
}

type FunctionResponse = {
  id?: string
  name: string
  response: Record<string, unknown>
}

type InlineData = {
  data: string
  mimeType: string
}

type Part = {
  text?: string
  thought?: boolean
  thoughtSignature?: string
  inlineData?: InlineData
  functionCall?: FunctionCall
  functionResponse?: FunctionResponse
}

type Content = {
  role?: 'user' | 'model'
  parts?: Part[]
}

type GroundingMetadata = {
  webSearchQueries?: string[]
  groundingChunks?: Record<string, unknown>[]
  groundingSupports?: Record<string, unknown>[]
  searchEntryPoint?: Record<string, unknown>
  [key: string]: unknown
}

type GenerateContentCandidate = {
  content?: Content
  finishReason?: string
  groundingMetadata?: GroundingMetadata
}

type UsageMetadata = {
  promptTokenCount?: number
  candidatesTokenCount?: number
  totalTokenCount?: number
  cachedContentTokenCount?: number
}

type GenerateContentResponse = {
  candidates?: GenerateContentCandidate[]
  usageMetadata?: UsageMetadata
  groundingMetadata?: GroundingMetadata
}

type GenerationConfig = {
  maxOutputTokens?: number
  temperature?: number
  topP?: number
  presencePenalty?: number
  frequencyPenalty?: number
  thinkingConfig?: ThinkingConfig
}

type GenerateContentRequestBody = {
  contents: Content[]
  systemInstruction?: {
    parts: [{ text: string }]
  }
  tools?: Tool[]
  generationConfig?: GenerationConfig
}

type Model = {
  name?: string
  inputTokenLimit?: number
  outputTokenLimit?: number
}

type BatchEmbedContentsRequestItem = {
  model: string
  content: {
    parts: [{ text: string }]
  }
  outputDimensionality?: number
}

type BatchEmbedContentsRequest = {
  requests: BatchEmbedContentsRequestItem[]
}

type BatchEmbedContentsResponse = {
  embeddings?: {
    values?: number[]
  }[]
}

/**
 * Note on OpenAI Compatibility API:
 * Gemini provides an OpenAI-compatible endpoint (https://ai.google.dev/gemini-api/docs/openai)
 * which allows using the OpenAI SDK with Gemini models. However, there are currently CORS issues
 * preventing its use in Obsidian. Consider switching to this endpoint in the future once these
 * issues are resolved.
 */
export class GeminiProvider extends BaseLLMProvider<
  Extract<LLMProvider, { type: 'gemini' }>
> {
  private readonly baseUrl: string
  private readonly apiKey: string

  constructor(provider: Extract<LLMProvider, { type: 'gemini' }>) {
    super(provider)

    this.baseUrl = provider.baseUrl
      ? provider.baseUrl.replace(/\/+$/, '')
      : DEFAULT_GEMINI_BASE_URL
    this.apiKey = provider.apiKey ?? ''
  }

  async generateResponse(
    model: ChatModel,
    request: LLMRequestNonStreaming,
    options?: LLMOptions,
  ): Promise<LLMResponseNonStreaming> {
    this.validateRequest(model)

    try {
      const modelPath = GeminiProvider.normalizeModelPath(request.model)
      const body = this.buildGenerateContentBody(model, request)
      const result = await postJson<GenerateContentResponse>(
        `${this.baseUrl}/v1beta/${modelPath}:generateContent`,
        body,
        {
          headers: this.getRequestHeaders(),
          signal: options?.signal,
          fetchFn: this.getFetchFn(),
        },
      )

      const messageId = crypto.randomUUID() // Gemini does not return a message id
      return GeminiProvider.parseNonStreamingResponse(
        result,
        request.model,
        messageId,
      )
    } catch (error) {
      this.handleRequestError(error)
    }
  }

  async streamResponse(
    model: ChatModel,
    request: LLMRequestStreaming,
    options?: LLMOptions,
  ): Promise<AsyncIterable<LLMResponseStreaming>> {
    this.validateRequest(model)

    try {
      const modelPath = GeminiProvider.normalizeModelPath(request.model)
      const body = this.buildGenerateContentBody(model, request)
      const streamSource = await postStream(
        `${this.baseUrl}/v1beta/${modelPath}:streamGenerateContent?alt=sse`,
        body,
        {
          headers: this.getRequestHeaders(),
          signal: options?.signal,
          fetchFn: this.getFetchFn(),
        },
      )

      const messageId = crypto.randomUUID() // Gemini does not return a message id
      return this.streamResponseGenerator(
        parseJsonSseStream<GenerateContentResponse>(streamSource),
        request.model,
        messageId,
      )
    } catch (error) {
      this.handleRequestError(error)
    }
  }

  private getFetchFn(): typeof fetch {
    return (input, init) => globalThis.fetch(input, init)
  }

  private getRequestHeaders(): Record<string, string> {
    return {
      'x-goog-api-key': this.apiKey,
    }
  }

  static normalizeModelPath(model: string): string {
    const stripped = model.replace(/^\/+/, '').replace(/^(?:models\/)+/, '')
    return `models/${stripped}`
  }

  private assertApiKey(): void {
    if (!this.apiKey) {
      throw new LLMAPIKeyNotSetException(
        `Provider ${this.provider.id} API key is missing. Please set it in settings menu.`,
      )
    }
  }

  private validateRequest(
    model: ChatModel,
  ): asserts model is ChatModel & { providerType: 'gemini' } {
    if (model.providerType !== 'gemini') {
      throw new Error('Model is not a Gemini model')
    }

    this.assertApiKey()
  }

  private buildGenerateContentBody(
    model: ChatModel & { providerType: 'gemini' },
    request: LLMRequest,
  ): GenerateContentRequestBody {
    const systemMessages = request.messages.filter((m) => m.role === 'system')
    const systemInstruction: string | undefined =
      systemMessages.length > 0
        ? systemMessages.map((m) => m.content).join('\n')
        : undefined

    const generationConfig: GenerationConfig = {
      ...(request.max_tokens !== undefined && {
        maxOutputTokens: request.max_tokens,
      }),
      ...(request.temperature !== undefined && {
        temperature: request.temperature,
      }),
      ...(request.top_p !== undefined && { topP: request.top_p }),
      ...(request.presence_penalty !== undefined && {
        presencePenalty: request.presence_penalty,
      }),
      ...(request.frequency_penalty !== undefined && {
        frequencyPenalty: request.frequency_penalty,
      }),
      thinkingConfig: GeminiProvider.buildThinkingConfig(model),
    }

    return {
      contents: request.messages
        .map((message) => GeminiProvider.parseRequestMessage(message))
        .filter((m): m is Content => m !== null),
      ...(systemInstruction !== undefined && {
        systemInstruction: { parts: [{ text: systemInstruction }] },
      }),
      ...(request.tools && {
        tools: request.tools.map((tool) =>
          GeminiProvider.parseRequestTool(tool),
        ),
      }),
      generationConfig,
    }
  }

  private handleRequestError(error: unknown): never {
    const message =
      error instanceof Error
        ? error.message
        : typeof (error as { message?: unknown } | null)?.message === 'string'
          ? (error as { message: string }).message
          : undefined
    const isInvalidApiKey =
      typeof message === 'string' &&
      (message.includes('API_KEY_INVALID') ||
        message.includes('API key not valid'))

    if (isInvalidApiKey) {
      throw new LLMAPIKeyInvalidException(
        `Provider ${this.provider.id} API key is invalid. Please update it in settings menu.`,
        error as Error,
      )
    }

    throw error
  }

  private async *streamResponseGenerator(
    stream: AsyncIterable<GenerateContentResponse>,
    model: string,
    messageId: string,
  ): AsyncIterable<LLMResponseStreaming> {
    for await (const chunk of stream) {
      yield GeminiProvider.parseStreamingResponseChunk(chunk, model, messageId)
    }
  }

  static parseRequestMessage(message: RequestMessage): Content | null {
    switch (message.role) {
      case 'system':
        // System messages should be extracted and handled separately
        return null
      case 'user': {
        const contentParts: Part[] = Array.isArray(message.content)
          ? message.content.map((part) => {
              switch (part.type) {
                case 'text':
                  return { text: part.text }
                case 'image_url': {
                  const { mimeType, base64Data } = parseImageDataUrl(
                    part.image_url.url,
                  )
                  GeminiProvider.validateImageType(mimeType)

                  return {
                    inlineData: {
                      data: base64Data,
                      mimeType,
                    },
                  }
                }
              }
            })
          : [{ text: message.content }]

        return {
          role: 'user',
          parts: contentParts,
        }
      }
      case 'assistant': {
        const thoughtSignature =
          message.providerMetadata?.gemini?.thoughtSignature
        const hasToolCalls = message.tool_calls && message.tool_calls.length > 0

        const contentParts: Part[] = []

        // Add text content part
        if (message.content !== '') {
          // If no tool calls and we have a signature, attach it to the text part
          if (!hasToolCalls && thoughtSignature) {
            contentParts.push({ text: message.content, thoughtSignature })
          } else {
            contentParts.push({ text: message.content })
          }
        }

        // Add function call parts
        if (message.tool_calls) {
          message.tool_calls.forEach((toolCall, index) => {
            let args: Record<string, unknown>
            try {
              args = JSON.parse(toolCall.arguments ?? '{}')
            } catch {
              args = {}
            }

            const part: Part = {
              functionCall: {
                name: toolCall.name,
                args,
              },
            }

            // Attach signature to the first function call part
            if (index === 0 && thoughtSignature) {
              part.thoughtSignature = thoughtSignature
            }

            contentParts.push(part)
          })
        }

        if (contentParts.length === 0) {
          return null
        }

        return {
          role: 'model',
          parts: contentParts,
        }
      }
      case 'tool': {
        return {
          role: 'user',
          parts: [
            {
              functionResponse: {
                name: message.tool_call.name,
                response: { result: message.content }, // Gemini requires a response object
              },
            },
          ],
        }
      }
    }
  }

  static parseNonStreamingResponse(
    response: GenerateContentResponse,
    model: string,
    messageId: string,
  ): LLMResponseNonStreaming {
    const parts = response.candidates?.[0]?.content?.parts
    const thoughtSignature = GeminiProvider.extractThoughtSignature(parts)
    const reasoning = GeminiProvider.extractThoughtSummaries(parts)
    const text = GeminiProvider.extractText(parts)
    const functionCalls = GeminiProvider.extractFunctionCalls(parts)

    return {
      id: messageId,
      choices: [
        {
          finish_reason: response.candidates?.[0]?.finishReason ?? null,
          message: {
            content: text ?? '',
            reasoning: reasoning,
            role: 'assistant',
            tool_calls: GeminiProvider.parseFunctionCalls(functionCalls),
            providerMetadata: thoughtSignature
              ? { gemini: { thoughtSignature } }
              : undefined,
          },
        },
      ],
      created: Date.now(),
      model: model,
      object: 'chat.completion',
      usage: GeminiProvider.parseUsage(response.usageMetadata),
    }
  }

  static parseStreamingResponseChunk(
    chunk: GenerateContentResponse,
    model: string,
    messageId: string,
  ): LLMResponseStreaming {
    const parts = chunk.candidates?.[0]?.content?.parts
    const thoughtSignature = GeminiProvider.extractThoughtSignature(parts)
    const reasoning = GeminiProvider.extractThoughtSummaries(parts)
    const text = GeminiProvider.extractText(parts)
    const functionCalls = GeminiProvider.extractFunctionCalls(parts)

    return {
      id: messageId,
      choices: [
        {
          finish_reason: chunk.candidates?.[0]?.finishReason ?? null,
          delta: {
            content: text ?? null,
            reasoning: reasoning,
            tool_calls:
              GeminiProvider.parseFunctionCallsForStreaming(functionCalls),
            providerMetadata: thoughtSignature
              ? { gemini: { thoughtSignature } }
              : undefined,
          },
        },
      ],
      created: Date.now(),
      model: model,
      object: 'chat.completion.chunk',
      usage: GeminiProvider.parseUsage(chunk.usageMetadata),
    }
  }

  private static extractText(parts: Part[] | undefined): string | undefined {
    if (!parts || parts.length === 0) {
      return undefined
    }

    let text = ''
    let hasText = false
    for (const part of parts) {
      if (typeof part.text === 'string' && !part.thought) {
        hasText = true
        text += part.text
      }
    }

    return hasText ? text : undefined
  }

  private static extractFunctionCalls(
    parts: Part[] | undefined,
  ): FunctionCall[] | undefined {
    if (!parts || parts.length === 0) {
      return undefined
    }

    const functionCalls = parts
      .map((part) => part.functionCall)
      .filter((fc): fc is FunctionCall => fc !== undefined)

    return functionCalls.length > 0 ? functionCalls : undefined
  }

  // promptTokenCount already includes the cached tokens.
  private static parseUsage(
    usage: GenerateContentResponse['usageMetadata'],
  ): ResponseUsage | undefined {
    if (!usage) return undefined
    return {
      prompt_tokens: usage.promptTokenCount ?? 0,
      completion_tokens: usage.candidatesTokenCount ?? 0,
      total_tokens: usage.totalTokenCount ?? 0,
      ...(usage.cachedContentTokenCount !== undefined && {
        cache_read_tokens: usage.cachedContentTokenCount,
      }),
    }
  }

  private static parseFunctionCalls(functionCalls: FunctionCall[] | undefined) {
    return functionCalls?.map((f) => ({
      id: f.id ?? uuidv4(),
      type: 'function' as const,
      function: {
        name: f.name ?? '',
        arguments: JSON.stringify(f.args ?? {}),
      },
    }))
  }

  private static parseFunctionCallsForStreaming(
    functionCalls: FunctionCall[] | undefined,
  ) {
    return functionCalls?.map((f, index) => ({
      index,
      id: f.id ?? uuidv4(),
      type: 'function' as const,
      function: {
        name: f.name ?? '',
        arguments: JSON.stringify(f.args ?? {}),
      },
    }))
  }

  /**
   * Extracts the thought signature from Gemini response parts.
   * Per Gemini docs:
   * - With function calls: signature is on the first functionCall part
   * - Without function calls: signature is on the last part
   */
  private static extractThoughtSignature(
    parts: Part[] | undefined,
  ): string | undefined {
    if (!parts || parts.length === 0) {
      return undefined
    }

    // Check if there are function calls
    const hasFunctionCalls = parts.some((part) => part.functionCall)

    if (hasFunctionCalls) {
      // Signature is on the first function call part
      const firstFcPart = parts.find((part) => part.functionCall)
      return firstFcPart?.thoughtSignature
    } else {
      // Signature is on the last part
      const lastPart = parts[parts.length - 1]
      return lastPart?.thoughtSignature
    }
  }

  /**
   * Extracts thought summaries from Gemini response parts.
   * Thought summaries are parts with thought: true and contain reasoning text.
   */
  private static extractThoughtSummaries(
    parts: Part[] | undefined,
  ): string | undefined {
    if (!parts || parts.length === 0) {
      return undefined
    }

    const thoughtParts = parts.filter((part) => part.thought && part.text)
    if (thoughtParts.length === 0) {
      return undefined
    }

    return thoughtParts.map((part) => part.text).join('')
  }

  private static removeAdditionalProperties(schema: unknown): unknown {
    // TODO: Remove this function when Gemini supports additionalProperties field in JSON schema
    if (typeof schema !== 'object' || schema === null) {
      return schema
    }

    if (Array.isArray(schema)) {
      return schema.map((item) => this.removeAdditionalProperties(item))
    }

    const { additionalProperties: _, ...rest } = schema as Record<
      string,
      unknown
    >

    return Object.fromEntries(
      Object.entries(rest).map(([key, value]) => [
        key,
        this.removeAdditionalProperties(value),
      ]),
    )
  }

  static parseRequestTool(tool: RequestTool): Tool {
    // Gemini does not support additionalProperties field in JSON schema, so we need to clean it
    const cleanedParameters = this.removeAdditionalProperties(
      tool.function.parameters,
    ) as Record<string, unknown>

    const required = Array.isArray(cleanedParameters.required)
      ? cleanedParameters.required.filter(
          (item): item is string => typeof item === 'string',
        )
      : undefined
    const description =
      typeof cleanedParameters.description === 'string'
        ? cleanedParameters.description
        : undefined

    const parameters: Schema = {
      type: 'OBJECT',
      properties: cleanedParameters.properties as Record<string, Schema>,
      ...(required && required.length > 0 && { required }),
      ...(description !== undefined && { description }),
    }

    return {
      functionDeclarations: [
        {
          name: tool.function.name,
          description: tool.function.description,
          parameters,
        },
      ],
    }
  }

  private static validateImageType(mimeType: string) {
    const SUPPORTED_IMAGE_TYPES = [
      'image/png',
      'image/jpeg',
      'image/webp',
      'image/heic',
      'image/heif',
    ]
    if (!SUPPORTED_IMAGE_TYPES.includes(mimeType)) {
      throw new Error(
        `Gemini does not support image type ${mimeType}. Supported types: ${SUPPORTED_IMAGE_TYPES.join(
          ', ',
        )}`,
      )
    }
  }

  private static readonly THINKING_LEVEL_MAP: Record<string, ThinkingLevel> = {
    low: 'LOW',
    medium: 'MEDIUM',
    high: 'HIGH',
    xhigh: 'XHIGH',
  }

  /**
   * Builds the thinking config for Gemini API based on model settings.
   */
  static buildThinkingConfig(
    model: ChatModel & { providerType: 'gemini' },
  ): ThinkingConfig {
    const { thinking_level } = model.thinking ?? {}
    const config: ThinkingConfig = { includeThoughts: true }

    if (
      thinking_level &&
      (GEMINI_THINKING_LEVELS as readonly string[]).includes(thinking_level)
    ) {
      config.thinkingLevel = this.THINKING_LEVEL_MAP[thinking_level]
    }

    return config
  }

  override getContextWindow(model: string): Promise<number | undefined> {
    return this.lookupContextWindow(model, async () => {
      const modelPath = GeminiProvider.normalizeModelPath(model)
      const result = await getJson<Model>(
        `${this.baseUrl}/v1beta/${modelPath}`,
        {
          headers: this.getRequestHeaders(),
          signal: AbortSignal.timeout(
            BaseLLMProvider.MODEL_LIMIT_LOOKUP_TIMEOUT_MS,
          ),
          fetchFn: this.getFetchFn(),
        },
      )
      return result.inputTokenLimit
    })
  }

  private async requestEmbeddings(
    model: string,
    texts: string[],
    options?: { dimensions?: number },
  ): Promise<BatchEmbedContentsResponse> {
    this.assertApiKey()

    const modelPath = GeminiProvider.normalizeModelPath(model)
    const body: BatchEmbedContentsRequest = {
      requests: texts.map((text) => ({
        model: modelPath,
        content: {
          parts: [{ text }],
        },
        ...(options?.dimensions !== undefined && {
          outputDimensionality: options.dimensions,
        }),
      })),
    }

    try {
      return await postJson<BatchEmbedContentsResponse>(
        `${this.baseUrl}/v1beta/${modelPath}:batchEmbedContents`,
        body,
        {
          headers: this.getRequestHeaders(),
          fetchFn: this.getFetchFn(),
        },
      )
    } catch (error) {
      if (
        (error instanceof HttpRequestError && error.status === 429) ||
        (error as { status?: unknown } | null)?.status === 429
      ) {
        throw new LLMRateLimitExceededException(
          'Gemini API rate limit exceeded. Please try again later.',
        )
      }
      this.handleRequestError(error)
    }
  }

  async getEmbedding(
    model: string,
    text: string,
    options?: { dimensions?: number },
  ): Promise<number[]> {
    const response = await this.requestEmbeddings(model, [text], options)
    return response.embeddings?.[0]?.values ?? []
  }

  override async getEmbeddings(
    model: string,
    texts: string[],
    options?: { dimensions?: number },
  ): Promise<number[][]> {
    if (texts.length === 0) {
      return []
    }
    const response = await this.requestEmbeddings(model, texts, options)
    return (response.embeddings ?? []).map(
      (embedding) => embedding.values ?? [],
    )
  }
}
