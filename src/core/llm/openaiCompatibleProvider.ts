import { ChatModel } from '../../types/chat-model.types'
import {
  LLMRequestNonStreaming,
  LLMRequestStreaming,
} from '../../types/llm/request'
import { LLMProvider } from '../../types/provider.types'
import { formatMessages } from '../../utils/llm/request'

import { BaseLLMProvider, ProviderModelInfo } from './base'
import { LLMBaseUrlNotSetException } from './exception'
import { fetchOpenAICompatibleModels } from './modelDiscovery'
import { NoStainlessOpenAI } from './NoStainlessOpenAI'
import { OpenAIClient } from './openaiClient'
import { OpenAIMessageAdapter } from './openaiMessageAdapter'
import { OpenAISdkEmbeddingProvider } from './openaiSdkProvider'

export class OpenAICompatibleProvider extends OpenAISdkEmbeddingProvider<
  Extract<LLMProvider, { type: 'openai-compatible' }>
> {
  protected readonly modelLabel = 'an OpenAI Compatible model'
  protected readonly embeddingRateLimitMessage =
    'OpenAI Compatible API rate limit exceeded. Please try again later.'

  constructor(provider: Extract<LLMProvider, { type: 'openai-compatible' }>) {
    super(
      provider,
      new (provider.additionalSettings?.noStainless
        ? NoStainlessOpenAI
        : OpenAIClient)({
        apiKey: provider.apiKey ?? '',
        baseURL: provider.baseUrl ? provider.baseUrl?.replace(/\/+$/, '') : '',
        dangerouslyAllowBrowser: true,
      }),
      new OpenAIMessageAdapter(),
    )
  }

  async listModels(): Promise<ProviderModelInfo[]> {
    if (!this.provider.baseUrl) {
      throw new LLMBaseUrlNotSetException(
        `Provider ${this.provider.id} base URL is missing. Please set it in settings menu.`,
      )
    }

    return fetchOpenAICompatibleModels({
      action: `${this.provider.id} model discovery`,
      baseUrl: this.provider.baseUrl,
      apiKey: this.provider.apiKey,
      timeoutMs: BaseLLMProvider.MODEL_DISCOVERY_TIMEOUT_MS,
    })
  }

  protected override prepareRequest<
    T extends LLMRequestNonStreaming | LLMRequestStreaming,
  >(model: ChatModel, request: T): T {
    this.assertModelProviderType(model)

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
}
