import OpenAI from 'openai'

import { LLMRequest } from '../../types/llm/request'
import { LLMProvider } from '../../types/provider.types'

import { ProviderConnectionTestOptions } from './base'
import { LLMAPIKeyInvalidException } from './exception'
import { OpenAIMessageAdapter } from './openaiMessageAdapter'
import { OpenAISdkProvider } from './openaiSdkProvider'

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
  OpenAI,
  OpenRouterMessageAdapter
> {
  protected readonly modelLabel = 'an OpenRouter model'

  constructor(provider: Extract<LLMProvider, { type: 'openrouter' }>) {
    super(
      provider,
      new OpenAI({
        apiKey: provider.apiKey ?? '',
        baseURL: provider.baseUrl
          ? provider.baseUrl?.replace(/\/+$/, '')
          : 'https://openrouter.ai/api/v1',
        dangerouslyAllowBrowser: true,
      }),
      new OpenRouterMessageAdapter(),
    )
  }

  override async testConnection(
    options?: ProviderConnectionTestOptions,
  ): Promise<void> {
    this.assertApiKey()
    await this.runWithConnectionTimeout(
      options,
      async ({ signal, timeoutMs }) => {
        const baseUrl = this.client.baseURL.replace(/\/+$/, '')
        const response = await fetch(`${baseUrl}/auth/key`, {
          method: 'GET',
          headers: {
            Authorization: `Bearer ${this.client.apiKey}`,
          },
          signal,
        })
        if (response.status === 401 || response.status === 403) {
          throw new LLMAPIKeyInvalidException(
            `Provider ${this.provider.id} API key is invalid. Please update it in settings menu.`,
          )
        }
        if (response.status === 404) {
          // Fall back to /models for custom OpenRouter-compatible proxies.
          try {
            await this.client.models.list({
              signal,
              timeout: timeoutMs,
              maxRetries: 0,
            })
            return
          } catch (error) {
            if (error instanceof OpenAI.AuthenticationError) {
              throw new LLMAPIKeyInvalidException(
                `Provider ${this.provider.id} API key is invalid. Please update it in settings menu.`,
                error,
              )
            }
            throw error
          }
        }
        if (!response.ok) {
          throw OpenAI.APIError.generate(
            response.status,
            undefined,
            await response.text(),
            response.headers,
          )
        }
      },
    )
  }
}
