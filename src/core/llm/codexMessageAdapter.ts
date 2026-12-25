import type {
  FunctionTool,
  ResponseUsage as OpenAIResponseUsage,
  Response,
  ResponseCreateParamsBase,
  ResponseInput,
  ResponseInputItem,
  ResponseInputMessageContentList,
  ResponseReasoningItem,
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
  LLMResponseNonStreaming,
  LLMResponseStreaming,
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
    // Codex Responses require stream: true; build a snapshot from the stream.
    const body = this.buildRequestBody({ request, stream: true })
    const stream = await postStream(this.endpoint, body, {
      headers,
      signal: options?.signal,
      fetchFn: this.fetchFn,
    })

    let summaryText = ''
    let responsePayload: Response | undefined
    let compaction: OpenAICompactionItem | undefined
    let finishReason: 'stop' | 'length' | undefined
    for await (const chunk of parseJsonSseStream<ResponseStreamEvent>(stream)) {
      if (chunk.type === 'response.created') {
        responsePayload = chunk.response
        continue
      }

      if (
        !this.clientCompaction &&
        chunk.type === 'response.output_item.done' &&
        chunk.item.type === 'compaction'
      ) {
        compaction = toCompactionItem(chunk.item)
      }

      if (chunk.type === 'error') {
        throw toStreamError(chunk, 'Response stream error')
      }

      if (chunk.type === 'response.failed') {
        throw toStreamError(chunk.response.error, 'Response failed')
      }

      if (chunk.type === 'response.completed') {
        finishReason = 'stop'
      } else if (chunk.type === 'response.incomplete') {
        finishReason = 'length'
      }

      if (!responsePayload) {
        throw new Error(
          `Stream event received before response.created: ${chunk.type}`,
        )
      }

      if (chunk.type === 'response.reasoning_summary_text.delta') {
        summaryText += chunk.delta
        continue
      }

      if (chunk.type === 'response.reasoning_summary_text.done') {
        if (!summaryText.length) {
          summaryText = chunk.text
        }
        continue
      }

      responsePayload = accumulateResponseSnapshot(responsePayload, chunk)
    }

    if (!responsePayload) {
      throw new Error('Stream ended without receiving a response payload')
    }
    if (!finishReason) {
      throw new ResponseStreamError('Response stream ended before completion')
    }

    const content = extractResponseText(responsePayload)
    const toolCalls = extractToolCalls(responsePayload)
    const reasoningSummary =
      extractReasoningSummary(responsePayload) ??
      (summaryText.length ? summaryText : undefined)
    if (!this.clientCompaction) {
      compaction = compaction ?? extractCompaction(responsePayload)
    }

    return {
      id: responsePayload.id,
      created: responsePayload.created_at,
      model: responsePayload.model,
      object: 'chat.completion',
      choices: [
        {
          finish_reason: finishReason,
          message: {
            role: 'assistant',
            content,
            ...(reasoningSummary ? { reasoning: reasoningSummary } : {}),
            ...(toolCalls.length > 0 ? { tool_calls: toolCalls } : {}),
            ...(compaction && {
              providerMetadata: {
                openai: { compaction, endpoint: this.endpoint },
              },
            }),
          },
        },
      ],
      system_fingerprint: getSystemFingerprint(responsePayload),
      usage: mapUsage(responsePayload.usage),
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
    let systemFingerprint: string | undefined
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
    for await (const chunk of parseJsonSseStream<ResponseStreamEvent>(body)) {
      if (chunk.type === 'response.created') {
        responseId = chunk.response.id
        created = chunk.response.created_at
        resolvedModel = chunk.response.model
        systemFingerprint = getSystemFingerprint(chunk.response)
        continue
      }

      if (chunk.type === 'response.output_item.added') {
        if (chunk.item.type === 'message' && !sentRole) {
          sentRole = true
          yield {
            id: getChunkId(),
            created,
            model: resolvedModel,
            object: 'chat.completion.chunk',
            system_fingerprint: systemFingerprint,
            choices: [
              {
                finish_reason: null,
                delta: {
                  role: chunk.item.role,
                },
              },
            ],
          }
        }
        if (chunk.item.type === 'function_call') {
          const toolCallIndex = chunk.output_index
          const toolCallDelta: ToolCallDelta = {
            index: toolCallIndex,
            id: chunk.item.call_id,
            type: 'function',
            function: {
              name: chunk.item.name,
              ...(chunk.item.arguments?.length
                ? { arguments: chunk.item.arguments }
                : {}),
            },
          }
          toolCallInfoByIndex.set(toolCallIndex, {
            id: chunk.item.call_id,
            name: chunk.item.name,
          })
          yield {
            id: getChunkId(),
            created,
            model: resolvedModel,
            object: 'chat.completion.chunk',
            system_fingerprint: systemFingerprint,
            choices: [
              {
                finish_reason: null,
                delta: {
                  tool_calls: [toolCallDelta],
                },
              },
            ],
          }
        }
        continue
      }

      if (
        !this.clientCompaction &&
        chunk.type === 'response.output_item.done' &&
        chunk.item.type === 'compaction'
      ) {
        sawCompaction = true
        yield {
          id: getChunkId(),
          created,
          model: resolvedModel,
          object: 'chat.completion.chunk',
          system_fingerprint: systemFingerprint,
          choices: [
            {
              finish_reason: null,
              delta: {
                providerMetadata: {
                  openai: {
                    compaction: toCompactionItem(chunk.item),
                    endpoint: this.endpoint,
                  },
                },
              },
            },
          ],
        }
        continue
      }

      if (chunk.type === 'response.output_text.delta') {
        const deltaRole = sentRole ? undefined : 'assistant'
        sentRole = true
        yield {
          id: getChunkId(chunk.item_id),
          created,
          model: resolvedModel,
          object: 'chat.completion.chunk',
          system_fingerprint: systemFingerprint,
          choices: [
            {
              finish_reason: null,
              delta: {
                content: chunk.delta,
                ...(deltaRole ? { role: deltaRole } : {}),
              },
            },
          ],
        }
        continue
      }

      if (chunk.type === 'response.reasoning_summary_text.delta') {
        summaryHasDelta.add(`${chunk.item_id}/${chunk.summary_index}`)
        yield {
          id: getChunkId(chunk.item_id),
          created,
          model: resolvedModel,
          object: 'chat.completion.chunk',
          system_fingerprint: systemFingerprint,
          choices: [
            {
              finish_reason: null,
              delta: {
                reasoning: chunk.delta,
              },
            },
          ],
        }
        continue
      }

      if (chunk.type === 'response.reasoning_summary_text.done') {
        // The deltas already carried this text
        if (summaryHasDelta.has(`${chunk.item_id}/${chunk.summary_index}`)) {
          continue
        }
        yield {
          id: getChunkId(chunk.item_id),
          created,
          model: resolvedModel,
          object: 'chat.completion.chunk',
          system_fingerprint: systemFingerprint,
          choices: [
            {
              finish_reason: null,
              delta: {
                reasoning: chunk.text,
              },
            },
          ],
        }
        continue
      }

      if (chunk.type === 'response.function_call_arguments.delta') {
        const toolCallIndex = chunk.output_index
        const toolCallInfo = toolCallInfoByIndex.get(toolCallIndex)
        toolCallHasDelta.add(chunk.output_index)
        yield {
          id: getChunkId(chunk.item_id),
          created,
          model: resolvedModel,
          object: 'chat.completion.chunk',
          system_fingerprint: systemFingerprint,
          choices: [
            {
              finish_reason: null,
              delta: {
                tool_calls: [
                  {
                    index: toolCallIndex,
                    id: toolCallInfo?.id,
                    type: 'function',
                    function: {
                      ...(toolCallInfo?.name
                        ? { name: toolCallInfo.name }
                        : {}),
                      arguments: chunk.delta,
                    },
                  },
                ],
              },
            },
          ],
        }
        continue
      }

      if (chunk.type === 'response.function_call_arguments.done') {
        if (!toolCallHasDelta.has(chunk.output_index)) {
          const toolCallIndex = chunk.output_index
          const toolCallInfo = toolCallInfoByIndex.get(toolCallIndex)
          yield {
            id: getChunkId(chunk.item_id),
            created,
            model: resolvedModel,
            object: 'chat.completion.chunk',
            system_fingerprint: systemFingerprint,
            choices: [
              {
                finish_reason: null,
                delta: {
                  tool_calls: [
                    {
                      index: toolCallIndex,
                      id: toolCallInfo?.id,
                      type: 'function',
                      function: {
                        ...(toolCallInfo?.name
                          ? { name: toolCallInfo.name }
                          : {}),
                        arguments: chunk.arguments,
                      },
                    },
                  ],
                },
              },
            ],
          }
        }
        continue
      }

      if (chunk.type === 'response.completed') {
        sawTerminal = true
        const compaction =
          sawCompaction || this.clientCompaction
            ? undefined
            : extractCompaction(chunk.response)
        yield {
          id: getChunkId(),
          created,
          model: resolvedModel,
          object: 'chat.completion.chunk',
          system_fingerprint: systemFingerprint,
          choices: [
            {
              finish_reason: 'stop',
              delta: compaction
                ? {
                    providerMetadata: {
                      openai: { compaction, endpoint: this.endpoint },
                    },
                  }
                : {},
            },
          ],
          usage: mapUsage(chunk.response.usage),
        }
        continue
      }

      if (chunk.type === 'response.incomplete') {
        sawTerminal = true
        yield {
          id: getChunkId(),
          created,
          model: resolvedModel,
          object: 'chat.completion.chunk',
          system_fingerprint: systemFingerprint,
          choices: [
            {
              finish_reason: 'length',
              delta: {},
            },
          ],
          usage: mapUsage(chunk.response.usage),
        }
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
          } as ResponseInputItem)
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

function extractResponseText(payload: Response): string {
  if (payload.output_text) {
    return payload.output_text
  }
  return payload.output
    .flatMap((item) => (item.type === 'message' ? item.content : []))
    .flatMap((part) => (part.type === 'output_text' ? [part.text] : []))
    .join('')
}

function extractToolCalls(payload: Response): ToolCall[] {
  const toolCalls: ToolCall[] = []
  for (const output of payload.output) {
    if (output.type === 'function_call') {
      toolCalls.push({
        id: output.call_id,
        type: 'function',
        function: {
          name: output.name,
          ...(output.arguments?.length ? { arguments: output.arguments } : {}),
        },
      })
    }
  }
  return toolCalls
}

function extractReasoningSummary(payload: Response): string | undefined {
  const reasoningItem = payload.output.find(
    (item): item is ResponseReasoningItem => item.type === 'reasoning',
  )
  if (!reasoningItem?.summary?.length) return undefined
  const summaryText = reasoningItem.summary
    .filter((part) => part.type === 'summary_text')
    .map((part) => part.text)
    .join('')
  return summaryText.length > 0 ? summaryText : undefined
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

function getSystemFingerprint(payload: Response): string | undefined {
  return (payload as { system_fingerprint?: string }).system_fingerprint
}

function accumulateResponseSnapshot(
  snapshot: Response,
  event: ResponseStreamEvent,
): Response {
  switch (event.type) {
    case 'response.output_item.added': {
      snapshot.output.push(event.item)
      return snapshot
    }
    case 'response.content_part.added': {
      const output = snapshot.output[event.output_index]
      if (!output) {
        throw new Error(`missing output at index ${event.output_index}`)
      }
      const part = event.part
      if (output.type === 'message' && part.type !== 'reasoning_text') {
        output.content.push(part)
      } else if (
        output.type === 'reasoning' &&
        part.type === 'reasoning_text'
      ) {
        if (!output.content) {
          output.content = []
        }
        output.content.push(part)
      }
      return snapshot
    }
    case 'response.output_text.delta': {
      const output = snapshot.output[event.output_index]
      if (!output) {
        throw new Error(`missing output at index ${event.output_index}`)
      }
      if (output.type === 'message') {
        const content = output.content[event.content_index]
        if (!content) {
          throw new Error(`missing content at index ${event.content_index}`)
        }
        if (content.type !== 'output_text') {
          throw new Error(
            `expected content to be 'output_text', got ${content.type}`,
          )
        }
        content.text += event.delta
      }
      return snapshot
    }
    case 'response.function_call_arguments.delta': {
      const output = snapshot.output[event.output_index]
      if (!output) {
        throw new Error(`missing output at index ${event.output_index}`)
      }
      if (output.type === 'function_call') {
        output.arguments += event.delta
      }
      return snapshot
    }
    case 'response.function_call_arguments.done': {
      const output = snapshot.output[event.output_index]
      if (!output) {
        throw new Error(`missing output at index ${event.output_index}`)
      }
      if (output.type === 'function_call' && !output.arguments?.length) {
        output.arguments = event.arguments
      }
      return snapshot
    }
    case 'response.reasoning_text.delta': {
      const output = snapshot.output[event.output_index]
      if (!output) {
        throw new Error(`missing output at index ${event.output_index}`)
      }
      if (output.type === 'reasoning') {
        const content = output.content?.[event.content_index]
        if (!content) {
          throw new Error(`missing content at index ${event.content_index}`)
        }
        if (content.type !== 'reasoning_text') {
          const contentType = (content as { type: string }).type
          throw new Error(
            `expected content to be 'reasoning_text', got ${contentType}`,
          )
        }
        content.text += event.delta
      }
      return snapshot
    }
    case 'response.completed':
      return event.response
    case 'response.incomplete':
      return event.response
    case 'error':
      return snapshot
  }
  return snapshot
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
