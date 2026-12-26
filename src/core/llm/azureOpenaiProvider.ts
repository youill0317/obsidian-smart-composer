import { LLMProvider } from '../../types/provider.types'

import { AzureOpenAIClient } from './openaiClient'
import { OpenAIMessageAdapter } from './openaiMessageAdapter'
import { OpenAISdkProvider } from './openaiSdkProvider'

export class AzureOpenAIProvider extends OpenAISdkProvider<
  Extract<LLMProvider, { type: 'azure-openai' }>,
  AzureOpenAIClient,
  OpenAIMessageAdapter
> {
  protected readonly modelLabel = 'an Azure OpenAI model'

  constructor(provider: Extract<LLMProvider, { type: 'azure-openai' }>) {
    super(
      provider,
      new AzureOpenAIClient({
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
