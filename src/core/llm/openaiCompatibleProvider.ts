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
import { formatMessages } from '../../utils/llm/request'

import {
  BaseLLMProvider,
  ProviderConnectionTestOptions,
  ProviderEmbeddingOptions,
} from './base'
import {
  LLMAPIKeyInvalidException,
  LLMBaseUrlNotSetException,
  LLMRateLimitExceededException,
} from './exception'
import { NoStainlessOpenAI } from './NoStainlessOpenAI'
import { OpenAIMessageAdapter } from './openaiMessageAdapter'

export class OpenAICompatibleProvider extends BaseLLMProvider<
  Extract<LLMProvider, { type: 'openai-compatible' }>
> {
  private adapter: OpenAIMessageAdapter
  private client: OpenAI

  constructor(provider: Extract<LLMProvider, { type: 'openai-compatible' }>) {
    super(provider)
    this.adapter = new OpenAIMessageAdapter()
    this.client = new (
      provider.additionalSettings?.noStainless ? NoStainlessOpenAI : OpenAI
    )({
      apiKey: provider.apiKey ?? '',
      baseURL: provider.baseUrl ? provider.baseUrl?.replace(/\/+$/, '') : '',
      dangerouslyAllowBrowser: true,
    })
  }

  async generateResponse(
    model: ChatModel,
    request: LLMRequestNonStreaming,
    options?: LLMOptions,
  ): Promise<LLMResponseNonStreaming> {
    const formattedRequest = this.prepareRequest(model, request)
    return this.adapter.generateResponse(this.client, formattedRequest, options)
  }

  async streamResponse(
    model: ChatModel,
    request: LLMRequestStreaming,
    options?: LLMOptions,
  ): Promise<AsyncIterable<LLMResponseStreaming>> {
    const formattedRequest = this.prepareRequest(model, request)
    return this.adapter.streamResponse(this.client, formattedRequest, options)
  }

  override async testConnection(
    options?: ProviderConnectionTestOptions,
  ): Promise<void> {
    if (!this.provider.baseUrl) {
      throw new LLMBaseUrlNotSetException(
        `Provider ${this.provider.id} base URL is missing. Please set it in settings menu.`,
      )
    }
    await this.runWithConnectionTimeout(
      options,
      async ({ signal, timeoutMs }) => {
        try {
          await this.client.models.list({
            signal,
            timeout: timeoutMs,
            maxRetries: 0,
          })
        } catch (error) {
          if (error instanceof OpenAI.AuthenticationError) {
            throw new LLMAPIKeyInvalidException(
              `Provider ${this.provider.id} API key is invalid. Please update it in settings menu.`,
              error,
            )
          }
          throw error
        }
      },
    )
  }

  private prepareRequest<
    T extends LLMRequestNonStreaming | LLMRequestStreaming,
  >(model: ChatModel, request: T): T {
    if (model.providerType !== 'openai-compatible') {
      throw new Error('Model is not an OpenAI Compatible model')
    }

    if (!this.provider.baseUrl) {
      throw new LLMBaseUrlNotSetException(
        `Provider ${this.provider.id} base URL is missing. Please set it in settings menu.`,
      )
    }

    return {
      ...request,
      messages: formatMessages(request.messages),
    }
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
          'OpenAI Compatible API rate limit exceeded. Please try again later.',
        )
      }
      throw error
    }
  }
}
