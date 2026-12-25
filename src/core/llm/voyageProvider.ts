import { z } from 'zod'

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

const voyageEmbeddingResponseSchema = z.object({
  data: z.array(
    z.object({
      index: z.number().optional(),
      embedding: z.array(z.number()),
    }),
  ),
})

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

  override async testConnection(options?: {
    signal?: AbortSignal
  }): Promise<void> {
    if (!this.apiKey) {
      throw new LLMAPIKeyNotSetException(
        `Provider ${this.provider.id} API key is missing. Please set it in settings menu.`,
      )
    }
    const { signal, cleanup } = this.withConnectionTestTimeout(options?.signal)
    try {
      const response = await fetch(`${this.baseUrl}/embeddings`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${this.apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          input: 'test',
          model: 'voyage-4-lite',
        }),
        signal,
      })
      if (response.status === 401 || response.status === 403) {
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
          `Voyage AI connection test failed with status ${response.status}.`,
        )
      }
    } finally {
      cleanup()
    }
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

  async getEmbedding(
    model: string,
    text: string,
    options?: ProviderEmbeddingOptions,
  ): Promise<number[]> {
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
        input: text,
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

    const parsed = voyageEmbeddingResponseSchema.parse(await response.json())
    const firstEmbedding = parsed.data[0]?.embedding
    if (!firstEmbedding || firstEmbedding.length === 0) {
      throw new Error('Voyage AI embedding response did not include a vector.')
    }
    if (
      options?.dimensions !== undefined &&
      firstEmbedding.length !== options.dimensions
    ) {
      throw new Error(
        `Embedding dimension mismatch: expected ${options.dimensions}, got ${firstEmbedding.length}`,
      )
    }

    return firstEmbedding
  }

  override async getEmbeddings(
    model: string,
    texts: string[],
    options?: ProviderEmbeddingOptions,
  ): Promise<number[][]> {
    if (texts.length === 0) {
      return []
    }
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
        input: texts,
        model,
        ...(options?.purpose && { input_type: options.purpose }),
        ...(options?.dimensions && {
          output_dimension: options.dimensions,
        }),
      }),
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

    const parsed = voyageEmbeddingResponseSchema.parse(await response.json())
    const items = parsed.data.every((item) => item.index !== undefined)
      ? [...parsed.data].sort((a, b) => (a.index ?? 0) - (b.index ?? 0))
      : parsed.data

    if (items.length !== texts.length) {
      throw new Error(
        `Voyage AI embedding count mismatch: expected ${texts.length}, got ${items.length}`,
      )
    }

    const embeddings = items.map((item) => item.embedding)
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
}
