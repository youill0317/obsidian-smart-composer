import OpenAI from 'openai'
import {
  ChatCompletion,
  ChatCompletionChunk,
  ChatCompletionContentPart,
  ChatCompletionCreateParamsNonStreaming,
  ChatCompletionCreateParamsStreaming,
  ChatCompletionMessageFunctionToolCall,
  ChatCompletionMessageParam,
  ChatCompletionMessageToolCall,
} from 'openai/resources/chat/completions'
import { CompletionUsage } from 'openai/resources/completions'

import {
  LLMOptions,
  LLMRequest,
  LLMRequestNonStreaming,
  LLMRequestStreaming,
  RequestMessage,
} from '../../types/llm/request'
import {
  LLMResponseNonStreaming,
  LLMResponseStreaming,
  ResponseUsage,
  ToolCall,
} from '../../types/llm/response'

import { ProviderEmbeddingOptions } from './base'
import { LLMRateLimitExceededException } from './exception'

// prompt_tokens already includes the cached tokens. DeepSeek reports its
// cache hits as prompt_cache_hit_tokens.
export function mapChatCompletionUsage(
  usage: CompletionUsage | null | undefined,
): ResponseUsage | undefined {
  if (!usage) return undefined
  const details = usage.prompt_tokens_details as
    | { cached_tokens?: number; cache_write_tokens?: number }
    | undefined
  const cacheRead =
    (usage as { prompt_cache_hit_tokens?: number }).prompt_cache_hit_tokens ??
    details?.cached_tokens
  const cacheWrite = details?.cache_write_tokens
  return {
    prompt_tokens: usage.prompt_tokens,
    completion_tokens: usage.completion_tokens,
    total_tokens: usage.total_tokens,
    ...(cacheRead !== undefined && { cache_read_tokens: cacheRead }),
    ...(cacheWrite !== undefined && { cache_write_tokens: cacheWrite }),
  }
}

export class OpenAIMessageAdapter {
  protected normalizeToolCalls(
    toolCalls: ChatCompletionMessageToolCall[] | undefined,
  ): ToolCall[] | undefined {
    if (!toolCalls || toolCalls.length === 0) {
      return undefined
    }

    const functionToolCalls = toolCalls.filter(
      (toolCall): toolCall is ChatCompletionMessageFunctionToolCall =>
        toolCall.type === 'function',
    )

    if (functionToolCalls.length === 0) {
      return undefined
    }

    return functionToolCalls.map((toolCall) => ({
      id: toolCall.id,
      type: 'function',
      function: {
        arguments: toolCall.function.arguments,
        name: toolCall.function.name,
      },
    }))
  }

  async generateResponse(
    client: OpenAI,
    request: LLMRequestNonStreaming,
    options?: LLMOptions,
  ): Promise<LLMResponseNonStreaming> {
    const response = await client.chat.completions.create(
      this.buildChatCompletionCreateParams({
        request,
        stream: false,
      }),
      {
        signal: options?.signal,
      },
    )
    return this.parseNonStreamingResponse(response)
  }

  async streamResponse(
    client: OpenAI,
    request: LLMRequestStreaming,
    options?: LLMOptions,
  ): Promise<AsyncIterable<LLMResponseStreaming>> {
    const stream = await client.chat.completions.create(
      this.buildChatCompletionCreateParams({
        request,
        stream: true,
      }),
      {
        signal: options?.signal,
      },
    )

    return this.streamResponseGenerator(stream)
  }

  async getEmbedding(
    client: OpenAI,
    model: string,
    text: string,
    options?: ProviderEmbeddingOptions,
  ): Promise<number[]> {
    const embedding = await client.embeddings.create({
      model,
      input: text,
      encoding_format: 'float',
      ...(options?.dimensions && { dimensions: options.dimensions }),
    })
    return embedding.data[0].embedding
  }

  async getEmbeddings(
    client: OpenAI,
    model: string,
    texts: string[],
    options?: ProviderEmbeddingOptions,
    rateLimitMessage?: string,
  ): Promise<number[][]> {
    if (texts.length === 0) {
      return []
    }
    try {
      const embedding = await client.embeddings.create({
        model,
        input: texts,
        encoding_format: 'float',
        ...(options?.dimensions && { dimensions: options.dimensions }),
      })
      return [...embedding.data]
        .sort((a, b) => a.index - b.index)
        .map((item) => item.embedding)
    } catch (error) {
      if (
        rateLimitMessage &&
        typeof error === 'object' &&
        error !== null &&
        'status' in error &&
        (error as { status?: unknown }).status === 429
      ) {
        throw new LLMRateLimitExceededException(rateLimitMessage)
      }
      throw error
    }
  }

  private async *streamResponseGenerator(
    stream: AsyncIterable<ChatCompletionChunk>,
  ): AsyncIterable<LLMResponseStreaming> {
    for await (const chunk of stream) {
      yield this.parseStreamingResponseChunk(chunk)
    }
  }

  protected buildChatCompletionCreateParams(params: {
    request: LLMRequest
    stream: false
  }): ChatCompletionCreateParamsNonStreaming
  protected buildChatCompletionCreateParams(params: {
    request: LLMRequest
    stream: true
  }): ChatCompletionCreateParamsStreaming
  protected buildChatCompletionCreateParams({
    request,
    stream,
  }: {
    request: LLMRequest
    stream: boolean
  }):
    | ChatCompletionCreateParamsStreaming
    | ChatCompletionCreateParamsNonStreaming {
    return {
      model: request.model,
      tools: request.tools,
      tool_choice: request.tool_choice,
      reasoning_effort: request.reasoning_effort,
      web_search_options: request.web_search_options,
      messages: request.messages.map((m) => this.parseRequestMessage(m)),
      // TODO: max_tokens is deprecated in the OpenAI API, with max_completion_tokens being the
      // recommended replacement. Reasoning models do not support max_tokens at all.
      // However, many OpenAI-compatible APIs still only support max_tokens.
      // Consider implementing a solution that works with both OpenAI and compatible APIs.
      max_tokens: request.max_tokens,
      temperature: request.temperature,
      top_p: request.top_p,
      frequency_penalty: request.frequency_penalty,
      presence_penalty: request.presence_penalty,
      logit_bias: request.logit_bias,
      prediction: request.prediction,
      ...(stream && {
        stream: true,
        stream_options: {
          include_usage: true,
        },
      }),
    }
  }

  protected parseRequestMessage(
    message: RequestMessage,
  ): ChatCompletionMessageParam {
    switch (message.role) {
      case 'user': {
        const content = Array.isArray(message.content)
          ? message.content.map((part): ChatCompletionContentPart => {
              switch (part.type) {
                case 'text':
                  return { type: 'text', text: part.text }
                case 'image_url':
                  return { type: 'image_url', image_url: part.image_url }
                case 'file':
                  return {
                    type: 'file',
                    file: {
                      filename: part.file.filename,
                      file_data: `data:${part.file.mimeType};base64,${part.file.data}`,
                    },
                  }
              }
            })
          : message.content
        return { role: 'user', content }
      }
      case 'assistant': {
        if (Array.isArray(message.content)) {
          throw new Error('Assistant message should be a string')
        }
        return {
          role: 'assistant',
          content: message.content,
          tool_calls: message.tool_calls?.map((toolCall) => ({
            id: toolCall.id,
            function: {
              arguments: toolCall.arguments ?? '{}',
              name: toolCall.name,
            },
            type: 'function',
          })),
        }
      }
      case 'system': {
        if (Array.isArray(message.content)) {
          throw new Error('System message should be a string')
        }
        return { role: 'system', content: message.content }
      }
      case 'tool': {
        return {
          role: 'tool',
          content: message.content,
          tool_call_id: message.tool_call.id,
        }
      }
    }
  }

  protected parseNonStreamingResponse(
    response: ChatCompletion,
  ): LLMResponseNonStreaming {
    return {
      id: response.id,
      choices: response.choices.map((choice) => ({
        finish_reason: choice.finish_reason,
        message: {
          content: choice.message.content,
          role: choice.message.role,
          tool_calls: this.normalizeToolCalls(choice.message.tool_calls),
        },
      })),
      created: response.created,
      model: response.model,
      object: 'chat.completion',
      usage: mapChatCompletionUsage(response.usage),
    }
  }

  protected parseStreamingResponseChunk(
    chunk: ChatCompletionChunk,
  ): LLMResponseStreaming {
    return {
      id: chunk.id,
      choices: chunk.choices.map((choice) => ({
        finish_reason: choice.finish_reason ?? null,
        delta: {
          content: choice.delta.content ?? null,
          role: choice.delta.role,
          tool_calls: choice.delta.tool_calls,
        },
      })),
      created: chunk.created,
      model: chunk.model,
      object: 'chat.completion.chunk',
      usage: mapChatCompletionUsage(chunk.usage),
    }
  }
}
