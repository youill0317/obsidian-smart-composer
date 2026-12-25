import OpenAI from 'openai'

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

import {
  BaseLLMProvider,
  ProviderConnectionTestOptions,
  ProviderEmbeddingOptions,
} from './base'
import { LLMRateLimitExceededException } from './exception'
import { OpenAIMessageAdapter } from './openaiMessageAdapter'

export class LmStudioProvider extends BaseLLMProvider<
  Extract<LLMProvider, { type: 'lm-studio' }>
> {
  private adapter: OpenAIMessageAdapter
  private client: OpenAI

  constructor(provider: Extract<LLMProvider, { type: 'lm-studio' }>) {
    super(provider)
    this.adapter = new OpenAIMessageAdapter()
    this.client = new OpenAI({
      apiKey: provider.apiKey ?? '',
      baseURL: `${provider.baseUrl ? provider.baseUrl.replace(/\/+$/, '') : 'http://127.0.0.1:1234'}/v1`,
      dangerouslyAllowBrowser: true,
    })
  }

  async generateResponse(
    model: ChatModel,
    request: LLMRequestNonStreaming,
    options?: LLMOptions,
  ): Promise<LLMResponseNonStreaming> {
    if (model.providerType !== 'lm-studio') {
      throw new Error('Model is not an LM Studio model')
    }

    return this.adapter.generateResponse(this.client, request, options)
  }

  async streamResponse(
    model: ChatModel,
    request: LLMRequestStreaming,
    options?: LLMOptions,
  ): Promise<AsyncIterable<LLMResponseStreaming>> {
    if (model.providerType !== 'lm-studio') {
      throw new Error('Model is not an LM Studio model')
    }

    return this.adapter.streamResponse(this.client, request, options)
  }

  override async testConnection(
    options?: ProviderConnectionTestOptions,
  ): Promise<void> {
    await this.runWithConnectionTimeout(
      options,
      async ({ signal, timeoutMs }) => {
        await this.client.models.list({
          signal,
          timeout: timeoutMs,
          maxRetries: 0,
        })
      },
    )
  }

  async getEmbedding(
    model: string,
    text: string,
    options?: ProviderEmbeddingOptions,
  ): Promise<number[]> {
    return this.adapter.getEmbedding(this.client, model, text, options)
  }

  override async getEmbeddings(
    model: string,
    texts: string[],
    options?: { dimensions?: number },
  ): Promise<number[][]> {
    if (texts.length === 0) {
      return []
    }
    try {
      const embedding = await this.client.embeddings.create({
        model: model,
        input: texts,
        encoding_format: 'float',
        ...(options?.dimensions && { dimensions: options.dimensions }),
      })
      return [...embedding.data]
        .sort((a, b) => a.index - b.index)
        .map((item) => item.embedding)
    } catch (error) {
      if (error.status === 429) {
        throw new LLMRateLimitExceededException(
          'LM Studio API rate limit exceeded. Please try again later.',
        )
      }
      throw error
    }
  }
}
