import OpenAI from 'openai'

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

import { BaseLLMProvider, ProviderConnectionTestOptions } from './base'
import {
  LLMAPIKeyInvalidException,
  LLMAPIKeyNotSetException,
} from './exception'
import { NoStainlessOpenAI } from './NoStainlessOpenAI'
import { PerplexityMessageAdapter } from './perplexityMessageAdapter'

export class PerplexityProvider extends BaseLLMProvider<
  Extract<LLMProvider, { type: 'perplexity' }>
> {
  private adapter: PerplexityMessageAdapter
  private client: NoStainlessOpenAI

  constructor(provider: Extract<LLMProvider, { type: 'perplexity' }>) {
    super(provider)
    this.adapter = new PerplexityMessageAdapter()
    const baseURL = (
      provider.baseUrl ? provider.baseUrl : 'https://api.perplexity.ai/v1'
    ).replace(/\/+$/, '')
    this.client = new NoStainlessOpenAI({
      apiKey: provider.apiKey ?? '',
      // Upgrade the legacy official root; custom proxy base paths stay intact.
      baseURL:
        baseURL === 'https://api.perplexity.ai' ? `${baseURL}/v1` : baseURL,
      dangerouslyAllowBrowser: true,
    })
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

  override async testConnection(
    options?: ProviderConnectionTestOptions,
  ): Promise<void> {
    if (!this.client.apiKey) {
      throw new LLMAPIKeyNotSetException(
        `Provider ${this.provider.id} API key is missing. Please set it in settings menu.`,
      )
    }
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

  private prepareRequest<
    T extends LLMRequestNonStreaming | LLMRequestStreaming,
  >(model: ChatModel, request: T): T {
    if (model.providerType !== 'perplexity') {
      throw new Error('Model is not a Perplexity model')
    }
    if (!this.client.apiKey) {
      throw new LLMAPIKeyNotSetException(
        `Provider ${this.provider.id} API key is missing. Please set it in settings menu.`,
      )
    }

    return {
      ...request,
      web_search_options: model.web_search_options as T['web_search_options'],
    }
  }
}
