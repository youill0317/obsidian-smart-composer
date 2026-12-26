import OpenAI from 'openai'

import { ChatModel } from '../../types/chat-model.types'
import {
  LLMRequestNonStreaming,
  LLMRequestStreaming,
} from '../../types/llm/request'
import { LLMProvider } from '../../types/provider.types'
import { formatMessages } from '../../utils/llm/request'

import { ProviderConnectionTestOptions } from './base'
import {
  LLMAPIKeyInvalidException,
  LLMBaseUrlNotSetException,
} from './exception'
import { NoStainlessOpenAI } from './NoStainlessOpenAI'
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
        : OpenAI)({
        apiKey: provider.apiKey ?? '',
        baseURL: provider.baseUrl ? provider.baseUrl?.replace(/\/+$/, '') : '',
        dangerouslyAllowBrowser: true,
      }),
      new OpenAIMessageAdapter(),
    )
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
