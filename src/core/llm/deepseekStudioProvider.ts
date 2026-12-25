import OpenAI from 'openai'
import { ReasoningEffort } from 'openai/resources/shared'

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
import { formatMessages } from '../../utils/llm/request'

import { BaseLLMProvider, ProviderConnectionTestOptions } from './base'
import { DeepSeekMessageAdapter } from './deepseekMessageAdapter'
import {
  LLMAPIKeyInvalidException,
  LLMAPIKeyNotSetException,
} from './exception'
import { DEEPSEEK_REASONING_EFFORTS } from './modelCompatibility'

// deepseek doesn't support image
export class DeepSeekStudioProvider extends BaseLLMProvider<
  Extract<LLMProvider, { type: 'deepseek' }>
> {
  private adapter: DeepSeekMessageAdapter
  private client: OpenAI

  constructor(provider: Extract<LLMProvider, { type: 'deepseek' }>) {
    super(provider)
    this.adapter = new DeepSeekMessageAdapter()
    this.client = new OpenAI({
      apiKey: provider.apiKey ?? '',
      baseURL: provider.baseUrl
        ? provider.baseUrl.replace(/\/+$/, '')
        : 'https://api.deepseek.com',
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

  private prepareRequest<
    T extends LLMRequestNonStreaming | LLMRequestStreaming,
  >(model: ChatModel, request: T): T {
    if (model.providerType !== 'deepseek') {
      throw new Error('Model is not a DeepSeek model')
    }
    if (!this.client.apiKey) {
      throw new LLMAPIKeyNotSetException(
        `Provider ${this.provider.id} API key is missing. Please set it in settings menu.`,
      )
    }

    return {
      ...request,
      messages: formatMessages(request.messages),
      reasoning_effort: getReasoningEffort(model),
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
