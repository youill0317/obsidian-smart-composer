import OpenAI from 'openai'

import { LLMProvider } from '../../types/provider.types'

import { BaseLLMProvider, ProviderConnectionTestOptions } from './base'
import { LLMAPIKeyInvalidException } from './exception'
import { MistralMessageAdapter } from './mistralMessageAdapter'
import { NoStainlessOpenAI } from './NoStainlessOpenAI'
import { OpenAISdkProvider } from './openaiSdkProvider'

export class MistralProvider extends OpenAISdkProvider<
  Extract<LLMProvider, { type: 'mistral' }>,
  NoStainlessOpenAI,
  MistralMessageAdapter
> {
  protected readonly modelLabel = 'a Mistral model'

  constructor(provider: Extract<LLMProvider, { type: 'mistral' }>) {
    super(
      provider,
      new NoStainlessOpenAI({
        apiKey: provider.apiKey ?? '',
        baseURL: provider.baseUrl
          ? provider.baseUrl.replace(/\/+$/, '')
          : 'https://api.mistral.ai/v1',
        dangerouslyAllowBrowser: true,
      }),
      new MistralMessageAdapter(),
    )
  }

  override async testConnection(
    options?: ProviderConnectionTestOptions,
  ): Promise<void> {
    this.assertApiKey()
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

  override getContextWindow(model: string): Promise<number | undefined> {
    return this.lookupContextWindow(
      model,
      async () =>
        // The installed SDK types do not know Mistral's `max_context_length`.
        (
          (await this.client.models.retrieve(model, {
            timeout: BaseLLMProvider.MODEL_LIMIT_LOOKUP_TIMEOUT_MS,
            maxRetries: 0,
          })) as { max_context_length?: number }
        ).max_context_length,
    )
  }
}
