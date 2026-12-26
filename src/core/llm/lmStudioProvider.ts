import { LLMProvider } from '../../types/provider.types'

import { BaseLLMProvider, ProviderModelInfo } from './base'
import { fetchOpenAICompatibleModels } from './modelDiscovery'
import { OpenAIClient } from './openaiClient'
import { OpenAIMessageAdapter } from './openaiMessageAdapter'
import { OpenAISdkEmbeddingProvider } from './openaiSdkProvider'

const DEFAULT_LM_STUDIO_BASE_URL = 'http://127.0.0.1:1234'

export class LmStudioProvider extends OpenAISdkEmbeddingProvider<
  Extract<LLMProvider, { type: 'lm-studio' }>
> {
  protected readonly modelLabel = 'an LM Studio model'
  protected readonly embeddingRateLimitMessage =
    'LM Studio API rate limit exceeded. Please try again later.'

  constructor(provider: Extract<LLMProvider, { type: 'lm-studio' }>) {
    super(
      provider,
      new OpenAIClient({
        apiKey: provider.apiKey ?? '',
        baseURL: `${provider.baseUrl ? provider.baseUrl.replace(/\/+$/, '') : DEFAULT_LM_STUDIO_BASE_URL}/v1`,
        dangerouslyAllowBrowser: true,
      }),
      new OpenAIMessageAdapter(),
    )
  }

  async listModels(): Promise<ProviderModelInfo[]> {
    const baseUrl = `${this.provider.baseUrl ? this.provider.baseUrl.replace(/\/+$/, '') : DEFAULT_LM_STUDIO_BASE_URL}/v1`
    return fetchOpenAICompatibleModels({
      action: 'LM Studio model discovery',
      baseUrl,
      apiKey: this.provider.apiKey,
      timeoutMs: BaseLLMProvider.MODEL_DISCOVERY_TIMEOUT_MS,
    })
  }
}
