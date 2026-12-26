/**
 * This provider is nearly identical to OpenAICompatibleProvider, but uses a custom OpenAI client
 * (NoStainlessOpenAI) to work around CORS issues specific to Ollama.
 */

import { LLMProvider } from '../../types/provider.types'
import { requestJsonWithTimeout } from '../../utils/request-url'

import { BaseLLMProvider, ProviderModelInfo } from './base'
import { buildAuthHeaders, toPositiveInteger } from './modelDiscovery'
import { NoStainlessOpenAI } from './NoStainlessOpenAI'
import { OpenAIMessageAdapter } from './openaiMessageAdapter'
import { OpenAISdkEmbeddingProvider } from './openaiSdkProvider'

type OllamaTagsResponse = {
  models?: {
    name?: unknown
    model?: unknown
  }[]
}

type OllamaShowResponse = {
  parameters?: unknown
  model_info?: Record<string, unknown>
}

const DEFAULT_OLLAMA_BASE_URL = 'http://127.0.0.1:11434'

function parseOllamaContextWindow(
  payload: OllamaShowResponse | null | undefined,
): number | undefined {
  if (!payload || typeof payload !== 'object') {
    return undefined
  }

  if (typeof payload.parameters === 'string') {
    const match = /^\s*num_ctx\s+(\d+)\s*$/im.exec(payload.parameters)
    if (match) {
      const numCtx = toPositiveInteger(Number.parseInt(match[1], 10))
      if (numCtx !== undefined) {
        return numCtx
      }
    }
  }

  if (payload.model_info && typeof payload.model_info === 'object') {
    const architecture = payload.model_info['general.architecture']
    if (typeof architecture === 'string' && architecture.length > 0) {
      const archContextLength = toPositiveInteger(
        payload.model_info[`${architecture}.context_length`],
      )
      if (archContextLength !== undefined) {
        return archContextLength
      }
    }

    for (const [key, value] of Object.entries(payload.model_info)) {
      if (key.endsWith('.context_length')) {
        const contextLength = toPositiveInteger(value)
        if (contextLength !== undefined) {
          return contextLength
        }
      }
    }
  }

  return undefined
}

export class OllamaProvider extends OpenAISdkEmbeddingProvider<
  Extract<LLMProvider, { type: 'ollama' }>,
  NoStainlessOpenAI
> {
  protected readonly modelLabel = 'an Ollama model'
  protected readonly embeddingRateLimitMessage =
    'Ollama API rate limit exceeded. Please try again later.'

  constructor(provider: Extract<LLMProvider, { type: 'ollama' }>) {
    super(
      provider,
      new NoStainlessOpenAI({
        baseURL: `${provider.baseUrl ? provider.baseUrl.replace(/\/+$/, '') : DEFAULT_OLLAMA_BASE_URL}/v1`,
        apiKey: provider.apiKey ?? '',
        dangerouslyAllowBrowser: true,
      }),
      new OpenAIMessageAdapter(),
    )
  }

  private getNativeBaseUrl(): string {
    const configured = this.provider.baseUrl
      ? this.provider.baseUrl.replace(/\/+$/, '')
      : DEFAULT_OLLAMA_BASE_URL
    return configured.replace(/\/v1$/i, '')
  }

  async listModels(): Promise<ProviderModelInfo[]> {
    const payload = await requestJsonWithTimeout<OllamaTagsResponse>(
      'Ollama model discovery',
      {
        url: `${this.getNativeBaseUrl()}/api/tags`,
        method: 'GET',
        headers: buildAuthHeaders(this.provider.apiKey),
      },
      BaseLLMProvider.MODEL_DISCOVERY_TIMEOUT_MS,
    )

    const rawModels = Array.isArray(payload?.models) ? payload.models : []
    const seen = new Set<string>()
    const models: ProviderModelInfo[] = []

    for (const entry of rawModels) {
      if (!entry || typeof entry !== 'object') continue
      const id =
        typeof entry.name === 'string' && entry.name.trim().length > 0
          ? entry.name.trim()
          : typeof entry.model === 'string' && entry.model.trim().length > 0
            ? entry.model.trim()
            : ''
      if (!id || seen.has(id)) continue
      seen.add(id)
      models.push({ id })
    }

    return models
  }

  override getContextWindow(model: string): Promise<number | undefined> {
    return this.lookupContextWindow(model, async () => {
      const payload = await requestJsonWithTimeout<OllamaShowResponse>(
        'Ollama model info lookup',
        {
          url: `${this.getNativeBaseUrl()}/api/show`,
          method: 'POST',
          headers: {
            ...buildAuthHeaders(this.provider.apiKey),
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ model, name: model }),
        },
        BaseLLMProvider.MODEL_DISCOVERY_TIMEOUT_MS,
      )
      return parseOllamaContextWindow(payload)
    })
  }
}
