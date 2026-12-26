import OpenAI from 'openai'

import { LLMProvider } from '../../types/provider.types'

import { TestConnectionOptions } from './base'
import { OpenAIMessageAdapter } from './openaiMessageAdapter'
import { OpenAISdkEmbeddingProvider } from './openaiSdkProvider'

export class LmStudioProvider extends OpenAISdkEmbeddingProvider<
  Extract<LLMProvider, { type: 'lm-studio' }>
> {
  protected readonly modelLabel = 'an LM Studio model'
  protected readonly embeddingRateLimitMessage =
    'LM Studio API rate limit exceeded. Please try again later.'

  constructor(provider: Extract<LLMProvider, { type: 'lm-studio' }>) {
    super(
      provider,
      new OpenAI({
        apiKey: provider.apiKey ?? '',
        baseURL: `${provider.baseUrl ? provider.baseUrl.replace(/\/+$/, '') : 'http://127.0.0.1:1234'}/v1`,
        dangerouslyAllowBrowser: true,
      }),
      new OpenAIMessageAdapter(),
    )
  }

  override async testConnection(
    options?: TestConnectionOptions,
  ): Promise<void> {
    await this.testOpenAIConnection(options)
  }
}
