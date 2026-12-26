import OpenAI from 'openai'

import { ChatModel } from '../../types/chat-model.types'
import {
  LLMRequestNonStreaming,
  LLMRequestStreaming,
} from '../../types/llm/request'
import { LLMProvider } from '../../types/provider.types'

import { ProviderConnectionTestOptions } from './base'
import { LLMAPIKeyInvalidException } from './exception'
import { NoStainlessOpenAI } from './NoStainlessOpenAI'
import { OpenAISdkProvider } from './openaiSdkProvider'
import { PerplexityMessageAdapter } from './perplexityMessageAdapter'

export class PerplexityProvider extends OpenAISdkProvider<
  Extract<LLMProvider, { type: 'perplexity' }>,
  NoStainlessOpenAI,
  PerplexityMessageAdapter
> {
  protected readonly modelLabel = 'a Perplexity model'

  constructor(provider: Extract<LLMProvider, { type: 'perplexity' }>) {
    const baseURL = (
      provider.baseUrl ? provider.baseUrl : 'https://api.perplexity.ai/v1'
    ).replace(/\/+$/, '')
    super(
      provider,
      new NoStainlessOpenAI({
        apiKey: provider.apiKey ?? '',
        // Upgrade the legacy official root; custom proxy base paths stay intact.
        baseURL:
          baseURL === 'https://api.perplexity.ai' ? `${baseURL}/v1` : baseURL,
        dangerouslyAllowBrowser: true,
      }),
      new PerplexityMessageAdapter(),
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
          await this.client.chat.completions.create(
            {
              model: 'sonar',
              messages: [{ role: 'user', content: 'ping' }],
              max_tokens: 1,
            },
            {
              signal,
              timeout: timeoutMs,
              maxRetries: 0,
            },
          )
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

  protected override prepareRequest<
    T extends LLMRequestNonStreaming | LLMRequestStreaming,
  >(model: ChatModel, request: T): T {
    const perplexityModel = this.assertModelProviderType(model)
    this.assertApiKey()

    return {
      ...request,
      web_search_options:
        perplexityModel.web_search_options as T['web_search_options'],
    }
  }
}
