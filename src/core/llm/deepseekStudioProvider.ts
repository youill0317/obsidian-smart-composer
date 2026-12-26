import OpenAI from 'openai'
import { ReasoningEffort } from 'openai/resources/shared'

import { ChatModel } from '../../types/chat-model.types'
import {
  LLMRequestNonStreaming,
  LLMRequestStreaming,
} from '../../types/llm/request'
import { LLMProvider } from '../../types/provider.types'
import { formatMessages } from '../../utils/llm/request'

import { BaseLLMProvider, ProviderConnectionTestOptions } from './base'
import { DeepSeekMessageAdapter } from './deepseekMessageAdapter'
import { LLMAPIKeyInvalidException } from './exception'
import { DEEPSEEK_REASONING_EFFORTS } from './modelCompatibility'
import { OpenAISdkProvider } from './openaiSdkProvider'

// deepseek doesn't support image
export class DeepSeekStudioProvider extends OpenAISdkProvider<
  Extract<LLMProvider, { type: 'deepseek' }>,
  OpenAI,
  DeepSeekMessageAdapter
> {
  protected readonly modelLabel = 'a DeepSeek model'

  constructor(provider: Extract<LLMProvider, { type: 'deepseek' }>) {
    super(
      provider,
      new OpenAI({
        apiKey: provider.apiKey ?? '',
        baseURL: provider.baseUrl
          ? provider.baseUrl.replace(/\/+$/, '')
          : 'https://api.deepseek.com',
        dangerouslyAllowBrowser: true,
      }),
      new DeepSeekMessageAdapter(),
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
    const deepSeekModel = this.assertModelProviderType(model)
    this.assertApiKey()

    return {
      ...request,
      messages: formatMessages(request.messages),
      reasoning_effort: getReasoningEffort(deepSeekModel),
    }
  }

  override getContextWindow(model: string): Promise<number | undefined> {
    return this.lookupContextWindow(
      model,
      async () => (await this.getModelInfo(model))?.context_window,
    )
  }

  private async getModelInfo(model: string) {
    const { data } = await this.client.models.list({
      timeout: BaseLLMProvider.MODEL_LIMIT_LOOKUP_TIMEOUT_MS,
      maxRetries: 0,
    })
    // The installed SDK types do not know DeepSeek's `context_window`.
    return (data as { id: string; context_window?: number }[]).find(
      (info) => info.id === model,
    )
  }
}

function getReasoningEffort(
  model: ChatModel & { providerType: 'deepseek' },
): ReasoningEffort | undefined {
  const effort = model.reasoning?.reasoning_effort
  return effort &&
    (DEEPSEEK_REASONING_EFFORTS as readonly string[]).includes(effort)
    ? (effort as ReasoningEffort)
    : undefined
}
