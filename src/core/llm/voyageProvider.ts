import { ChatModel } from '../../types/chat-model.types'
import {
  LLMOptions,
  LLMRequestNonStreaming,
  LLMRequestStreaming,
} from '../../types/llm/request'
import {
  LLMResponseNonStreaming,
  LLMResponseStreaming,
} from '../../types/llm/response'
import { LLMProvider } from '../../types/provider.types'

import { BaseLLMProvider, ProviderEmbeddingOptions } from './base'
import {
  LLMAPIKeyInvalidException,
  LLMAPIKeyNotSetException,
  LLMRateLimitExceededException,
} from './exception'

type VoyageEmbeddingItem = {
  index?: number
  embedding: number[]
}

type VoyageEmbeddingResponse = {
  data: VoyageEmbeddingItem[]
}

function parseVoyageEmbeddingResponse(
  payload: unknown,
): VoyageEmbeddingResponse {
  if (
    typeof payload !== 'object' ||
    payload === null ||
    Array.isArray(payload)
  ) {
    throw new Error('Invalid Voyage AI embedding response: expected an object.')
  }

  const { data } = payload as { data?: unknown }
  if (!Array.isArray(data)) {
    throw new Error(
      'Invalid Voyage AI embedding response: expected "data" to be an array.',
    )
  }

  const items: VoyageEmbeddingItem[] = new Array(data.length)
  for (let i = 0; i < data.length; i += 1) {
    const entry: unknown = data[i]
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
      throw new Error(
        `Invalid Voyage AI embedding response: expected data[${i}] to be an object.`,
      )
    }

    const { index, embedding } = entry as {
      index?: unknown
      embedding?: unknown
    }

    if (
      index !== undefined &&
      (typeof index !== 'number' || !Number.isFinite(index))
    ) {
      throw new Error(
        `Invalid Voyage AI embedding response: expected data[${i}].index to be a finite number.`,
      )
    }

    if (!Array.isArray(embedding)) {
      throw new Error(
        `Invalid Voyage AI embedding response: expected data[${i}].embedding to be an array.`,
      )
    }

    for (let j = 0; j < embedding.length; j += 1) {
      const value: unknown = embedding[j]
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        throw new Error(
          `Invalid Voyage AI embedding response: expected data[${i}].embedding[${j}] to be a finite number.`,
        )
      }
    }

    items[i] =
      index === undefined
        ? { embedding: embedding as number[] }
        : { index, embedding: embedding as number[] }
  }

  return { data: items }
}

export class VoyageProvider extends BaseLLMProvider<
  Extract<LLMProvider, { type: 'voyage' }>
> {
  private readonly apiKey: string
  private readonly baseUrl: string

  constructor(provider: Extract<LLMProvider, { type: 'voyage' }>) {
    super(provider)
    this.apiKey = provider.apiKey ?? ''
    this.baseUrl = provider.baseUrl
      ? provider.baseUrl.replace(/\/+$/, '')
      : 'https://api.voyageai.com/v1'
  }

  async generateResponse(
    _model: ChatModel,
    _request: LLMRequestNonStreaming,
    _options?: LLMOptions,
  ): Promise<LLMResponseNonStreaming> {
    throw new Error(
      `Provider ${this.provider.id} does not support chat responses. Please use it only for embeddings.`,
    )
  }

  async streamResponse(
    _model: ChatModel,
    _request: LLMRequestStreaming,
    _options?: LLMOptions,
  ): Promise<AsyncIterable<LLMResponseStreaming>> {
    throw new Error(
      `Provider ${this.provider.id} does not support chat responses. Please use it only for embeddings.`,
    )
  }

  private async requestEmbeddings(
    model: string,
    input: string | string[],
    options?: ProviderEmbeddingOptions,
  ): Promise<number[][]> {
    if (!this.apiKey) {
      throw new LLMAPIKeyNotSetException(
        `Provider ${this.provider.id} API key is missing. Please set it in settings menu.`,
      )
    }

    const response = await fetch(`${this.baseUrl}/embeddings`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        input,
        model,
        ...(options?.purpose && { input_type: options.purpose }),
        ...(options?.dimensions && {
          output_dimension: options.dimensions,
        }),
      }),
      // A stalled response would otherwise block indexing indefinitely.
      // ponytail: no byte cap; a fast oversized body is still parsed whole.
      signal: AbortSignal.timeout(60_000),
    })

    if (response.status === 401) {
      throw new LLMAPIKeyInvalidException(
        `Provider ${this.provider.id} API key is invalid. Please update it in settings menu.`,
      )
    }
    if (response.status === 429) {
      throw new LLMRateLimitExceededException(
        'Voyage AI API rate limit exceeded. Please try again later.',
      )
    }
    if (!response.ok) {
      throw new Error(
        `Voyage AI embedding request failed with status ${response.status}.`,
      )
    }

    const parsed = parseVoyageEmbeddingResponse(await response.json())

    let embeddings: number[][]
    if (Array.isArray(input)) {
      const items = parsed.data.every((item) => item.index !== undefined)
        ? [...parsed.data].sort((a, b) => (a.index ?? 0) - (b.index ?? 0))
        : parsed.data

      if (items.length !== input.length) {
        throw new Error(
          `Voyage AI embedding count mismatch: expected ${input.length}, got ${items.length}`,
        )
      }

      embeddings = items.map((item) => item.embedding)
    } else {
      const firstEmbedding = parsed.data[0]?.embedding
      if (!firstEmbedding) {
        throw new Error(
          'Voyage AI embedding response did not include a vector.',
        )
      }
      embeddings = [firstEmbedding]
    }

    for (const embedding of embeddings) {
      if (embedding.length === 0) {
        throw new Error(
          'Voyage AI embedding response did not include a vector.',
        )
      }
      if (
        options?.dimensions !== undefined &&
        embedding.length !== options.dimensions
      ) {
        throw new Error(
          `Embedding dimension mismatch: expected ${options.dimensions}, got ${embedding.length}`,
        )
      }
    }

    return embeddings
  }

  async getEmbedding(
    model: string,
    text: string,
    options?: ProviderEmbeddingOptions,
  ): Promise<number[]> {
    const [embedding] = await this.requestEmbeddings(model, text, options)
    return embedding
  }

  override async getEmbeddings(
    model: string,
    texts: string[],
    options?: ProviderEmbeddingOptions,
  ): Promise<number[][]> {
    if (texts.length === 0) {
      return []
    }
    return this.requestEmbeddings(model, texts, options)
  }
}
