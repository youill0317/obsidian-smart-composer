import type {
  FunctionTool,
  ResponseUsage as OpenAIResponseUsage,
  Response,
  ResponseCreateParamsBase,
  ResponseInput,
  ResponseInputItem,
  ResponseInputMessageContentList,
  ResponseStreamEvent,
} from 'openai/resources/responses/responses'

import { CODEX_RESPONSES_ENDPOINT } from '../../constants'
import {
  LLMOptions,
  LLMRequest,
  LLMRequestNonStreaming,
  LLMRequestStreaming,
  OpenAICompactionItem,
  RequestMessage,
  XaiCompactionItem,
} from '../../types/llm/request'
import {
  Annotation,
  LLMResponseNonStreaming,
  LLMResponseStreaming,
  ResponseProviderMetadata,
  ResponseUsage,
  ToolCall,
  ToolCallDelta,
} from '../../types/llm/response'
import { StreamSource, postStream } from '../../utils/llm/httpTransport'
import { parseJsonSseStream } from '../../utils/llm/sse'

type CodexAdapterConfig = {
  endpoint?: string
  fetchFn?: typeof fetch
  includeMaxOutputTokens?: boolean
  // Wrap function tools in a namespace (required by ChatGPT plan usage).
  toolNamespace?: string
  // The caller compacts through /responses/compact and passes the result as
  // the input head (xAI). Server-side compaction is not requested.
  clientCompaction?: boolean
}

/** A Responses stream that failed, was interrupted, or reported an error. */
export class ResponseStreamError extends Error {
  constructor(
    message: string,
    public code?: string,
    public param?: string,
  ) {
    super(message)
    this.name = 'ResponseStreamError'
  }
}

function toStreamError(
  error:
    | { code?: string | null; message?: string; param?: string | null }
    | null
    | undefined,
  fallback: string,
) {
  return new ResponseStreamError(
    error?.message ?? fallback,
    error?.code ?? undefined,
    error?.param ?? undefined,
  )
}

export class CodexMessageAdapter {
  private endpoint: string
  private fetchFn?: typeof fetch
  private includeMaxOutputTokens: boolean
  private toolNamespace?: string
  private clientCompaction: boolean

  constructor(config: CodexAdapterConfig = {}) {
    this.endpoint = config.endpoint ?? CODEX_RESPONSES_ENDPOINT
    this.fetchFn = config.fetchFn
    this.includeMaxOutputTokens = config.includeMaxOutputTokens ?? false
    this.toolNamespace = config.toolNamespace
    this.clientCompaction = config.clientCompaction ?? false
  }

  async generateResponse(
    request: LLMRequestNonStreaming,
    options?: LLMOptions,
    headers?: Record<string, string>,
  ): Promise<LLMResponseNonStreaming> {
    // Codex Responses require stream: true; aggregate the streaming chunks.
    const body = this.buildRequestBody({ request, stream: true })
    const stream = await postStream(this.endpoint, body, {
      headers,
      signal: options?.signal,
      fetchFn: this.fetchFn,
    })

    let id = 'codex-response'
    let created: number | undefined
    let model = request.model
    let finishReason: string | null = null
    let usage: ResponseUsage | undefined
    let role = 'assistant'
    let content = ''
    let reasoning = ''
    const annotations: Annotation[] = []
    let providerMetadata: ResponseProviderMetadata | undefined
    const toolCallsByIndex = new Map<
      number,
      { id?: string; name: string; arguments: string }
    >()

    for await (const chunk of this.streamResponseGenerator(
      stream,
      request.model,
    )) {
      id = chunk.id
      if (chunk.created !== undefined) {
        created = chunk.created
      }
      model = chunk.model
      if (chunk.usage !== undefined) {
        usage = chunk.usage
      }

      const choice = chunk.choices[0]
      if (!choice) {
        continue
      }

      if (choice.finish_reason !== null) {
        finishReason = choice.finish_reason
      }

      const { delta } = choice
      if (delta.role) {
        role = delta.role
      }
      if (delta.content) {
        content += delta.content
      }
      if (delta.reasoning) {
        reasoning += delta.reasoning
      }
      if (delta.annotations?.length) {
        annotations.push(...delta.annotations)
      }
      if (delta.providerMetadata) {
        providerMetadata = delta.providerMetadata
      }
      if (delta.tool_calls?.length) {
        for (const toolCallDelta of delta.tool_calls) {
          const existing = toolCallsByIndex.get(toolCallDelta.index) ?? {
            name: '',
            arguments: '',
          }
          if (toolCallDelta.id !== undefined) {
            existing.id = toolCallDelta.id
          }
          if (toolCallDelta.function?.name) {
            existing.name = toolCallDelta.function.name
          }
          if (toolCallDelta.function?.arguments) {
            existing.arguments += toolCallDelta.function.arguments
          }
          toolCallsByIndex.set(toolCallDelta.index, existing)
        }
      }
    }

    const toolCalls: ToolCall[] = Array.from(toolCallsByIndex.entries())
      .sort(([a], [b]) => a - b)
      .map(([, call]) => ({
        ...(call.id !== undefined ? { id: call.id } : {}),
        type: 'function',
        function: {
          name: call.name,
          ...(call.arguments.length > 0 ? { arguments: call.arguments } : {}),
        },
      }))

    return {
      id,
      ...(created !== undefined ? { created } : {}),
      model,
      object: 'chat.completion',
      choices: [
        {
          finish_reason: finishReason,
          message: {
            role,
            content,
            ...(reasoning.length > 0 ? { reasoning } : {}),
            ...(annotations.length > 0 ? { annotations } : {}),
            ...(toolCalls.length > 0 ? { tool_calls: toolCalls } : {}),
            ...(providerMetadata ? { providerMetadata } : {}),
          },
        },
      ],
      ...(usage !== undefined ? { usage } : {}),
    }
  }

  async streamResponse(
    request: LLMRequestStreaming,
    options?: LLMOptions,
    headers?: Record<string, string>,
    head?: XaiCompactionItem,
  ): Promise<AsyncIterable<LLMResponseStreaming>> {
    const body = this.buildRequestBody({ request, stream: true, head })
    const stream = await postStream(this.endpoint, body, {
      headers,
      signal: options?.signal,
      fetchFn: this.fetchFn,
    })
    return this.streamResponseGenerator(stream, request.model)
  }

  private async *streamResponseGenerator(
    body: StreamSource,
    model: string,
  ): AsyncIterable<LLMResponseStreaming> {
    let responseId = ''
    let created = Math.floor(Date.now() / 1000)
    let resolvedModel = model
    let sentRole = false
    const toolCallInfoByIndex = new Map<
      number,
      { id?: string; name?: string }
    >()
    const toolCallHasDelta = new Set<number>()
    const summaryHasDelta = new Set<string>()
    let sawCompaction = false
    let sawTerminal = false

    const getChunkId = (itemId?: string) =>
      responseId.length > 0 ? responseId : (itemId ?? 'codex-response')
    const buildChunk = (
      delta: LLMResponseStreaming['choices'][number]['delta'],
      options?: {
        itemId?: string
        finishReason?: string | null
        usage?: ResponseUsage
      },
    ): LLMResponseStreaming => ({
      id: getChunkId(options?.itemId),
      created,
      model: resolvedModel,
      object: 'chat.completion.chunk',
      choices: [
        {
          finish_reason: options?.finishReason ?? null,
          delta,
        },
      ],
      ...(options?.usage !== undefined ? { usage: options.usage } : {}),
    })
    const buildToolCallArgumentsDelta = (
      outputIndex: number,
      argumentsText: string,
    ): LLMResponseStreaming['choices'][number]['delta'] => {
      const toolCallInfo = toolCallInfoByIndex.get(outputIndex)
      return {
        tool_calls: [
          {
            index: outputIndex,
            id: toolCallInfo?.id,
            type: 'function',
            function: {
              ...(toolCallInfo?.name ? { name: toolCallInfo.name } : {}),
              arguments: argumentsText,
            },
          },
        ],
      }
    }
    for await (const chunk of parseJsonSseStream<ResponseStreamEvent>(body)) {
      if (chunk.type === 'response.created') {
        responseId = chunk.response.id
        created = chunk.response.created_at
        resolvedModel = chunk.response.model
        continue
      }

      if (chunk.type === 'response.output_item.added') {
        if (chunk.item.type === 'message' && !sentRole) {
          sentRole = true
          yield buildChunk({ role: chunk.item.role })
        }
        if (chunk.item.type === 'function_call') {
          const toolCallIndex = chunk.output_index
          const hasInitialArguments = Boolean(chunk.item.arguments?.length)
          const toolCallDelta: ToolCallDelta = {
            index: toolCallIndex,
            id: chunk.item.call_id,
            type: 'function',
            function: {
              name: chunk.item.name,
              ...(hasInitialArguments
                ? { arguments: chunk.item.arguments }
                : {}),
            },
          }
          toolCallInfoByIndex.set(toolCallIndex, {
            id: chunk.item.call_id,
            name: chunk.item.name,
          })
          if (hasInitialArguments) {
            toolCallHasDelta.add(toolCallIndex)
          }
          yield buildChunk({ tool_calls: [toolCallDelta] })
        }
        continue
      }

      if (
        !this.clientCompaction &&
        chunk.type === 'response.output_item.done' &&
        chunk.item.type === 'compaction'
      ) {
        sawCompaction = true
        yield buildChunk({
          providerMetadata: {
            openai: {
              compaction: toCompactionItem(chunk.item),
              endpoint: this.endpoint,
            },
          },
        })
        continue
      }

      if (chunk.type === 'response.output_text.delta') {
        const deltaRole = sentRole ? undefined : 'assistant'
        sentRole = true
        yield buildChunk(
          {
            content: chunk.delta,
            ...(deltaRole ? { role: deltaRole } : {}),
          },
          { itemId: chunk.item_id },
        )
        continue
      }

      if (chunk.type === 'response.reasoning_summary_text.delta') {
        summaryHasDelta.add(`${chunk.item_id}/${chunk.summary_index}`)
        yield buildChunk({ reasoning: chunk.delta }, { itemId: chunk.item_id })
        continue
      }

      if (chunk.type === 'response.reasoning_summary_text.done') {
        // The deltas already carried this text
        if (summaryHasDelta.has(`${chunk.item_id}/${chunk.summary_index}`)) {
          continue
        }
        yield buildChunk({ reasoning: chunk.text }, { itemId: chunk.item_id })
        continue
      }

      if (chunk.type === 'response.function_call_arguments.delta') {
        toolCallHasDelta.add(chunk.output_index)
        yield buildChunk(
          buildToolCallArgumentsDelta(chunk.output_index, chunk.delta),
          { itemId: chunk.item_id },
        )
        continue
      }

      if (chunk.type === 'response.function_call_arguments.done') {
        if (!toolCallHasDelta.has(chunk.output_index)) {
          yield buildChunk(
            buildToolCallArgumentsDelta(chunk.output_index, chunk.arguments),
            { itemId: chunk.item_id },
          )
        }
        continue
      }

      if (chunk.type === 'response.completed') {
        sawTerminal = true
        const compaction =
          sawCompaction || this.clientCompaction
            ? undefined
            : extractCompaction(chunk.response)
        yield buildChunk(
          compaction
            ? {
                providerMetadata: {
                  openai: { compaction, endpoint: this.endpoint },
                },
              }
            : {},
          {
            finishReason: 'stop',
            usage: mapUsage(chunk.response.usage),
          },
        )
        continue
      }

      if (chunk.type === 'response.incomplete') {
        sawTerminal = true
        yield buildChunk(
          {},
          {
            finishReason: 'length',
            usage: mapUsage(chunk.response.usage),
          },
        )
        continue
      }

      if (chunk.type === 'error') {
        throw toStreamError(chunk, 'Response stream error')
      }
      if (chunk.type === 'response.failed') {
        throw toStreamError(chunk.response.error, 'Response failed')
      }
    }
    if (!sawTerminal) {
      throw new ResponseStreamError('Response stream ended before completion')
    }
  }

  private buildRequestBody({
    request,
    stream,
    head,
  }: {
    request: LLMRequest
    stream: boolean
    head?: XaiCompactionItem
  }): ResponseCreateParamsBase {
    const { input, instructions } = buildResponsesInput(
      request.messages,
      this.toolNamespace,
      this.clientCompaction ? undefined : this.endpoint,
    )
    const functionTools = request.tools?.map(
      (tool): FunctionTool => ({
        type: 'function',
        name: tool.function.name,
        description: tool.function.description ?? null,
        parameters: tool.function.parameters,
        strict: false,
      }),
    )
    // The installed SDK types predate namespace tools.
    const tools =
      functionTools && this.toolNamespace
        ? ([
            {
              type: 'namespace',
              name: this.toolNamespace,
              description: 'Smart Composer tools for the Obsidian vault.',
              tools: functionTools,
            },
          ] as unknown as FunctionTool[])
        : functionTools
    const reasoning =
      request.reasoning_effort || request.reasoning_summary
        ? {
            ...(request.reasoning_effort && {
              effort: request.reasoning_effort,
            }),
            ...(request.reasoning_summary && {
              summary: request.reasoning_summary,
            }),
          }
        : undefined

    // OpenAI places top-level instructions after the input, where they are not
    // cached, so the system prompt is sent as the first developer message.
    const systemItems: ResponseInput =
      !this.clientCompaction && instructions
        ? [{ role: 'developer', content: instructions }]
        : []

    const body: ResponseCreateParamsBase = {
      model: request.model,
      // The compaction item heads the input and holds the system prompt.
      input: head ? [head, ...input] : [...systemItems, ...input],
      instructions: this.clientCompaction && !head ? instructions : undefined,
      store: false,
      stream,
      tools,
      tool_choice: normalizeToolChoice(request.tool_choice),
      ...(this.includeMaxOutputTokens && {
        max_output_tokens: request.max_tokens,
      }),
      ...(reasoning && {
        reasoning,
      }),
      // xAI keeps its cache per server and routes by this key. OpenAI does not
      // need it, and a key would keep conversations from sharing a prefix.
      ...(this.clientCompaction && {
        prompt_cache_key: request.prompt_cache_key,
      }),
      // The installed SDK types predate context_management.
      ...(!this.clientCompaction &&
        ({ context_management: [{ type: 'compaction' }] } as object)),
    }
    return body
  }
}

/** Input for /responses/compact: the head or else the system prompt, then the messages. */
export function buildCompactInput(
  messages: RequestMessage[],
  head?: XaiCompactionItem,
): ResponseInput {
  const { input, instructions } = buildResponsesInput(messages)
  if (head) return [head, ...input]
  return instructions
    ? [{ role: 'system', content: instructions }, ...input]
    : input
}

function buildResponsesInput(
  messages: RequestMessage[],
  toolNamespace?: string,
  // Endpoint whose compaction items are replayed
  compactionEndpoint?: string,
): {
  input: ResponseInput
  instructions?: string
} {
  const getCompaction = (message: RequestMessage) => {
    const openai =
      message.role === 'assistant'
        ? message.providerMetadata?.openai
        : undefined
    return compactionEndpoint && openai?.endpoint === compactionEndpoint
      ? openai.compaction
      : undefined
  }
  const systemMessages = messages.filter((msg) => msg.role === 'system')
  const instructions = systemMessages
    .map((msg) => (typeof msg.content === 'string' ? msg.content : ''))
    .filter((content) => content.trim().length > 0)
    .join('\n\n')

  const input: ResponseInputItem[] = []

  // Items before the latest compaction item are not needed with store: false.
  let start = 0
  messages.forEach((message, index) => {
    if (message.role === 'assistant' && getCompaction(message)) {
      start = index
    }
  })

  for (const message of messages.slice(start)) {
    if (message.role === 'system') {
      continue
    }

    if (message.role === 'user') {
      input.push({
        role: 'user',
        content: normalizeUserContent(message.content),
      })
      continue
    }

    if (message.role === 'assistant') {
      const compaction = getCompaction(message)
      if (compaction) {
        input.push(compaction)
      }
      input.push({
        role: 'assistant',
        content: message.content,
      })
      if (message.tool_calls?.length) {
        for (const toolCall of message.tool_calls) {
          input.push({
            type: 'function_call',
            call_id: toolCall.id,
            name: toolCall.name,
            arguments: toolCall.arguments ?? '{}',
            ...(toolNamespace && { namespace: toolNamespace }),
          })
        }
      }
      continue
    }

    if (message.role === 'tool') {
      input.push({
        type: 'function_call_output',
        call_id: message.tool_call.id,
        output: message.content,
      })
      continue
    }
  }

  return {
    input,
    instructions: instructions.length > 0 ? instructions : undefined,
  }
}

function normalizeToolChoice(
  choice: LLMRequest['tool_choice'],
): ResponseCreateParamsBase['tool_choice'] {
  if (!choice) {
    return undefined
  }
  if (typeof choice === 'string') {
    return choice
  }
  return {
    type: 'function',
    name: choice.function.name,
  }
}

function normalizeUserContent(
  content: RequestMessage['content'],
): ResponseInputMessageContentList {
  if (typeof content === 'string') {
    return [{ type: 'input_text', text: content }]
  }

  return content.map((part) => {
    if (part.type === 'text') {
      return { type: 'input_text', text: part.text }
    }
    if (part.type === 'image_url') {
      return {
        type: 'input_image',
        image_url: part.image_url.url,
        detail: 'auto',
      }
    }
    return { type: 'input_text', text: '' }
  })
}

function toCompactionItem(item: {
  id?: string | null
  encrypted_content: string
}): OpenAICompactionItem {
  return {
    type: 'compaction',
    ...(item.id && { id: item.id }),
    encrypted_content: item.encrypted_content,
  }
}

// The latest compaction item carries the context for the next request.
function extractCompaction(
  payload: Response,
): OpenAICompactionItem | undefined {
  let compaction: OpenAICompactionItem | undefined
  for (const item of payload.output ?? []) {
    if (item.type === 'compaction') {
      compaction = toCompactionItem(item)
    }
  }
  return compaction
}

// input_tokens already includes the cached tokens and cache writes.
function mapUsage(usage?: OpenAIResponseUsage): ResponseUsage | undefined {
  if (!usage) {
    return undefined
  }
  const details = usage.input_tokens_details as
    | { cached_tokens?: number; cache_write_tokens?: number }
    | undefined
  return {
    prompt_tokens: usage.input_tokens,
    completion_tokens: usage.output_tokens,
    total_tokens: usage.total_tokens,
    ...(details?.cached_tokens !== undefined && {
      cache_read_tokens: details.cached_tokens,
    }),
    ...(details?.cache_write_tokens !== undefined && {
      cache_write_tokens: details.cache_write_tokens,
    }),
  }
}
