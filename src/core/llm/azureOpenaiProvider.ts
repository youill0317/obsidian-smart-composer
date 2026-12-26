import OpenAI, { AzureOpenAI } from 'openai'

import { ChatModel } from '../../types/chat-model.types'
import { LLMProvider } from '../../types/provider.types'

import { BaseLLMProvider, TestConnectionOptions } from './base'
import {
  LLMAPIKeyInvalidException,
  LLMAPIKeyNotSetException,
  LLMBaseUrlNotSetException,
} from './exception'
import { OpenAIMessageAdapter } from './openaiMessageAdapter'
import { OpenAISdkProvider } from './openaiSdkProvider'

export class AzureOpenAIProvider extends OpenAISdkProvider<
  Extract<LLMProvider, { type: 'azure-openai' }>,
  OpenAI,
  OpenAIMessageAdapter
> {
  protected readonly modelLabel = 'an Azure OpenAI model'

  constructor(provider: Extract<LLMProvider, { type: 'azure-openai' }>) {
    super(
      provider,
      new AzureOpenAI({
        apiKey: provider.apiKey ?? '',
        endpoint: provider.baseUrl ?? '',
        apiVersion: provider.additionalSettings.apiVersion,
        deployment: provider.additionalSettings.deployment,
        dangerouslyAllowBrowser: true,
      }),
      new OpenAIMessageAdapter(),
    )
  }

  override async testConnection(
    options?: TestConnectionOptions,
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
    const apiKey = this.provider.apiKey
    const endpoint = this.provider.baseUrl.replace(/\/+$/, '')
    const chatModel: ChatModel = options?.chatModel ?? {
      providerType: 'azure-openai',
      providerId: this.provider.id,
      id: this.provider.additionalSettings.deployment,
      model: this.provider.additionalSettings.deployment,
    }
    await this.testConnectionWithModelListFallback({
      listModels: async () => {
        const { signal, cleanup } = this.withConnectionTestTimeout(
          options?.signal,
        )
        try {
          const apiVersion = encodeURIComponent(
            this.provider.additionalSettings.apiVersion,
          )
          const response = await fetch(
            `${endpoint}/openai/models?api-version=${apiVersion}`,
            {
              headers: {
                'api-key': apiKey,
              },
              signal,
            },
          )
          if (!response.ok) {
            throw Object.assign(
              new Error(
                `Azure OpenAI connection test failed with status ${response.status}.`,
              ),
              { status: response.status },
            )
          }
        } finally {
          cleanup()
        }
      },
      options: {
        ...options,
        chatModel,
      },
      mapError: (error) => {
        const status = BaseLLMProvider.getErrorStatus(error)
        if (
          error instanceof OpenAI.AuthenticationError ||
          status === 401 ||
          status === 403
        ) {
          throw new LLMAPIKeyInvalidException(
            `Provider ${this.provider.id} API key is invalid. Please update it in settings menu.`,
            error instanceof Error ? error : undefined,
          )
        }
        throw error
      },
    })
  }
}
