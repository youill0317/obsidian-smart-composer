import { LLMRequest } from '../../types/llm/request'
import { LLMProvider } from '../../types/provider.types'

import { BaseLLMProvider, ProviderModelInfo } from './base'
import { fetchOpenAICompatibleModels } from './modelDiscovery'
import { OpenAIClient } from './openaiClient'
import { OpenAIMessageAdapter } from './openaiMessageAdapter'
import { OpenAISdkProvider } from './openaiSdkProvider'

const DEFAULT_OPENROUTER_BASE_URL = 'https://openrouter.ai/api/v1'

// OpenRouter's context-compression plugin shortens prompts that exceed the
// model's context window instead of failing the request. Claude models only
// cache prompts that carry `cache_control`, and `session_id` keeps a
// conversation on the provider that holds its cache.
class OpenRouterMessageAdapter extends OpenAIMessageAdapter {
  protected override buildChatCompletionCreateParams<
    TStream extends boolean,
  >(params: { request: LLMRequest; stream: TStream }) {
    return Object.assign(super.buildChatCompletionCreateParams(params), {
      plugins: [{ id: 'context-compression' }],
      cache_control: { type: 'ephemeral' },
      session_id: params.request.prompt_cache_key,
    })
  }
}

export class OpenRouterProvider extends OpenAISdkProvider<
  Extract<LLMProvider, { type: 'openrouter' }>,
  OpenAIClient,
  OpenRouterMessageAdapter
> {
  protected readonly modelLabel = 'an OpenRouter model'

  constructor(provider: Extract<LLMProvider, { type: 'openrouter' }>) {
    super(
      provider,
      new OpenAIClient({
        apiKey: provider.apiKey ?? '',
        baseURL: provider.baseUrl
          ? provider.baseUrl?.replace(/\/+$/, '')
          : DEFAULT_OPENROUTER_BASE_URL,
        dangerouslyAllowBrowser: true,
      }),
      new OpenRouterMessageAdapter(),
    )
  }

  async listModels(): Promise<ProviderModelInfo[]> {
    const baseUrl = this.provider.baseUrl
      ? this.provider.baseUrl.replace(/\/+$/, '')
      : DEFAULT_OPENROUTER_BASE_URL
    return fetchOpenAICompatibleModels({
      action: 'OpenRouter model discovery',
      baseUrl,
      apiKey: this.provider.apiKey,
      timeoutMs: BaseLLMProvider.MODEL_DISCOVERY_TIMEOUT_MS,
    })
  }
}
