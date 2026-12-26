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
import { LLMAPIKeyNotSetException } from './exception'
import { OpenAIClient } from './openaiClient'
import { OpenAIMessageAdapter } from './openaiMessageAdapter'

export type OpenAISdkMessageAdapter<
  TClient extends OpenAIClient = OpenAIClient,
> = {
  generateResponse(
    client: TClient,
    request: LLMRequestNonStreaming,
    options?: LLMOptions,
  ): Promise<LLMResponseNonStreaming>
  streamResponse(
    client: TClient,
    request: LLMRequestStreaming,
    options?: LLMOptions,
  ): Promise<AsyncIterable<LLMResponseStreaming>>
}

export abstract class OpenAISdkProvider<
  P extends LLMProvider,
  TClient extends OpenAIClient = OpenAIClient,
  TAdapter extends
    OpenAISdkMessageAdapter<TClient> = OpenAISdkMessageAdapter<TClient>,
> extends BaseLLMProvider<P> {
  protected adapter: TAdapter
  protected client: TClient

  constructor(provider: P, client: TClient, adapter: TAdapter) {
    super(provider)
    this.adapter = adapter
    this.client = client
  }

  protected abstract readonly modelLabel: string

  protected assertModelProviderType(
    model: ChatModel,
  ): Extract<ChatModel, { providerType: P['type'] }> {
    if (model.providerType !== this.provider.type) {
      throw new Error(`Model is not ${this.modelLabel}`)
    }
    return model as Extract<ChatModel, { providerType: P['type'] }>
  }

  protected assertApiKey(): void {
    if (!this.client.apiKey) {
      throw new LLMAPIKeyNotSetException(
        `Provider ${this.provider.id} API key is missing. Please set it in settings menu.`,
      )
    }
  }

  protected prepareRequest<
    T extends LLMRequestNonStreaming | LLMRequestStreaming,
  >(model: ChatModel, request: T): T {
    this.assertModelProviderType(model)
    return request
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
}

export abstract class OpenAISdkEmbeddingProvider<
  P extends LLMProvider,
  TClient extends OpenAIClient = OpenAIClient,
> extends OpenAISdkProvider<P, TClient, OpenAIMessageAdapter> {
  protected abstract readonly embeddingRateLimitMessage: string

  override async getEmbedding(
    model: string,
    text: string,
    options?: ProviderEmbeddingOptions,
  ): Promise<number[]> {
    return this.adapter.getEmbedding(this.client, model, text, options)
  }

  override async getEmbeddings(
    model: string,
    texts: string[],
    options?: ProviderEmbeddingOptions,
  ): Promise<number[][]> {
    return this.adapter.getEmbeddings(
      this.client,
      model,
      texts,
      options,
      this.embeddingRateLimitMessage,
    )
  }
}
