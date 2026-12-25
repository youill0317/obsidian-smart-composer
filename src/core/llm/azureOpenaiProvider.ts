import OpenAI, { AzureOpenAI } from 'openai'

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
  LLMBaseUrlNotSetException,
} from './exception'
import { OpenAIMessageAdapter } from './openaiMessageAdapter'

export class AzureOpenAIProvider extends BaseLLMProvider<
  Extract<LLMProvider, { type: 'azure-openai' }>
> {
  private adapter: OpenAIMessageAdapter
  private client: OpenAI

  constructor(provider: Extract<LLMProvider, { type: 'azure-openai' }>) {
    super(provider)
    this.adapter = new OpenAIMessageAdapter()
    this.client = new AzureOpenAI({
      apiKey: provider.apiKey ?? '',
      endpoint: provider.baseUrl ?? '',
      apiVersion: provider.additionalSettings.apiVersion,
      deployment: provider.additionalSettings.deployment,
      dangerouslyAllowBrowser: true,
    })
  }

  async generateResponse(
    model: ChatModel,
    request: LLMRequestNonStreaming,
    options?: LLMOptions,
  ): Promise<LLMResponseNonStreaming> {
    if (model.providerType !== 'azure-openai') {
      throw new Error('Model is not an Azure OpenAI model')
    }

    return this.adapter.generateResponse(this.client, request, options)
  }

  async streamResponse(
    model: ChatModel,
    request: LLMRequestStreaming,
    options?: LLMOptions,
  ): Promise<AsyncIterable<LLMResponseStreaming>> {
    if (model.providerType !== 'azure-openai') {
      throw new Error('Model is not an Azure OpenAI model')
    }

    return this.adapter.streamResponse(this.client, request, options)
  }

  override async testConnection(
    options?: ProviderConnectionTestOptions,
  ): Promise<void> {
    if (!this.provider.apiKey) {
      throw new LLMAPIKeyNotSetException(
        `Provider ${this.provider.id} API key is missing. Please set it in settings menu.`,
      )
    }
    if (!this.provider.baseUrl) {
      throw new LLMBaseUrlNotSetException(
        `Provider ${this.provider.id} base URL is missing. Please set it in settings menu.`,
      )
    }
    const endpoint = this.provider.baseUrl.replace(/\/+$/, '')
    const apiVersion = encodeURIComponent(
      this.provider.additionalSettings.apiVersion,
    )
    await this.runWithConnectionTimeout(options, async ({ signal }) => {
      const response = await fetch(
        `${endpoint}/openai/models?api-version=${apiVersion}`,
        {
          method: 'GET',
          headers: {
            'api-key': this.provider.apiKey ?? '',
          },
          signal,
        },
      )
      if (response.status === 401 || response.status === 403) {
        throw new LLMAPIKeyInvalidException(
          `Provider ${this.provider.id} API key is invalid. Please update it in settings menu.`,
        )
      }
      if (!response.ok) {
        throw OpenAI.APIError.generate(
          response.status,
          undefined,
          await response.text(),
          response.headers,
        )
      }
    })
  }
}
