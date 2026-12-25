import OpenAI from 'openai'
import {
  ChatCompletionCreateParamsNonStreaming,
  ChatCompletionCreateParamsStreaming,
} from 'openai/resources/chat/completions'

import { ChatModel } from '../../types/chat-model.types'
import {
  LLMOptions,
  LLMRequest,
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
import { OpenAIMessageAdapter } from './openaiMessageAdapter'

// OpenRouter's context-compression plugin shortens prompts that exceed the
// model's context window instead of failing the request. Claude models only
// cache prompts that carry `cache_control`, and `session_id` keeps a
// conversation on the provider that holds its cache.
class OpenRouterMessageAdapter extends OpenAIMessageAdapter {
  protected buildChatCompletionCreateParams(params: {
    request: LLMRequest
    stream: false
  }): ChatCompletionCreateParamsNonStreaming
  protected buildChatCompletionCreateParams(params: {
    request: LLMRequest
    stream: true
  }): ChatCompletionCreateParamsStreaming
  protected buildChatCompletionCreateParams({
    request,
    stream,
  }: {
    request: LLMRequest
    stream: boolean
  }):
    | ChatCompletionCreateParamsStreaming
    | ChatCompletionCreateParamsNonStreaming {
    const params = stream
      ? super.buildChatCompletionCreateParams({ request, stream: true })
      : super.buildChatCompletionCreateParams({ request, stream: false })
    return Object.assign(params, {
      plugins: [{ id: 'context-compression' }],
      cache_control: { type: 'ephemeral' },
      session_id: request.prompt_cache_key,
    })
  }
}

export class OpenRouterProvider extends BaseLLMProvider<
  Extract<LLMProvider, { type: 'openrouter' }>
> {
  private adapter: OpenRouterMessageAdapter
  private client: OpenAI

  constructor(provider: Extract<LLMProvider, { type: 'openrouter' }>) {
    super(provider)
    this.adapter = new OpenRouterMessageAdapter()
    this.client = new OpenAI({
      apiKey: provider.apiKey ?? '',
      baseURL: provider.baseUrl
        ? provider.baseUrl?.replace(/\/+$/, '')
        : 'https://openrouter.ai/api/v1',
      dangerouslyAllowBrowser: true,
    })
  }

  async generateResponse(
    model: ChatModel,
    request: LLMRequestNonStreaming,
    options?: LLMOptions,
  ): Promise<LLMResponseNonStreaming> {
    if (model.providerType !== 'openrouter') {
      throw new Error('Model is not an OpenRouter model')
    }

    return this.adapter.generateResponse(this.client, request, options)
  }

  async streamResponse(
    model: ChatModel,
    request: LLMRequestStreaming,
    options?: LLMOptions,
  ): Promise<AsyncIterable<LLMResponseStreaming>> {
    if (model.providerType !== 'openrouter') {
      throw new Error('Model is not an OpenRouter model')
    }

    return this.adapter.streamResponse(this.client, request, options)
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
