import OpenAI, { AzureOpenAI } from 'openai'

import { LLMProvider } from '../../types/provider.types'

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
}
