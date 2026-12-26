import OpenAI, { AzureOpenAI } from 'openai'

import { LLMProvider } from '../../types/provider.types'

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

  override async testConnection(options?: {
    signal?: AbortSignal
  }): Promise<void> {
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
    const { signal, cleanup } = this.withConnectionTestTimeout(options?.signal)
    try {
      const endpoint = this.provider.baseUrl.replace(/\/+$/, '')
      const apiVersion = encodeURIComponent(
        this.provider.additionalSettings.apiVersion,
      )
      const response = await fetch(
        `${endpoint}/openai/models?api-version=${apiVersion}`,
        {
          headers: {
            'api-key': this.provider.apiKey,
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
        throw new Error(
          `Azure OpenAI connection test failed with status ${response.status}.`,
        )
      }
    } finally {
      cleanup()
    }
  }
}
