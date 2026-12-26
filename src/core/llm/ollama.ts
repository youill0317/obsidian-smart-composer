/**
 * This provider is nearly identical to OpenAICompatibleProvider, but uses a custom OpenAI client
 * (NoStainlessOpenAI) to work around CORS issues specific to Ollama.
 */

import { LLMProvider } from '../../types/provider.types'

import { ProviderConnectionTestOptions } from './base'
import { NoStainlessOpenAI } from './NoStainlessOpenAI'
import { OpenAIMessageAdapter } from './openaiMessageAdapter'
import { OpenAISdkEmbeddingProvider } from './openaiSdkProvider'

export class OllamaProvider extends OpenAISdkEmbeddingProvider<
  Extract<LLMProvider, { type: 'ollama' }>,
  NoStainlessOpenAI
> {
  protected readonly modelLabel = 'an Ollama model'
  protected readonly embeddingRateLimitMessage =
    'Ollama API rate limit exceeded. Please try again later.'

  constructor(provider: Extract<LLMProvider, { type: 'ollama' }>) {
    super(
      provider,
      new NoStainlessOpenAI({
        baseURL: `${provider.baseUrl ? provider.baseUrl.replace(/\/+$/, '') : 'http://127.0.0.1:11434'}/v1`,
        apiKey: provider.apiKey ?? '',
        dangerouslyAllowBrowser: true,
      }),
      new OpenAIMessageAdapter(),
    )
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
}
