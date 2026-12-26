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

export type ProviderEmbeddingOptions = {
  dimensions?: number
  purpose?: 'query' | 'document'
}

export type TestConnectionOptions = {
  signal?: AbortSignal
  chatModel?: ChatModel
}

const modelLimits = new Map<string, Promise<number | undefined>>()

// TODO: do these really have to be class? why not just function?
export abstract class BaseLLMProvider<P extends LLMProvider> {
  protected static readonly MODEL_LIMIT_LOOKUP_TIMEOUT_MS = 3000
  protected static readonly CONNECTION_TEST_TIMEOUT_MS = 10_000
  protected static readonly DEFAULT_EMBEDDING_CONCURRENCY = 4

  protected readonly provider: P
  constructor(provider: P) {
    this.provider = provider
  }

  async testConnection(_options?: TestConnectionOptions): Promise<void> {
    throw new Error(
      `Provider ${this.provider.id} does not support connection testing.`,
    )
  }

  protected static getErrorStatus(error: unknown): number | undefined {
    if (typeof error !== 'object' || error === null) {
      return undefined
    }
    const candidate = error as { status?: unknown; statusCode?: unknown }
    if (typeof candidate.status === 'number') {
      return candidate.status
    }
    if (typeof candidate.statusCode === 'number') {
      return candidate.statusCode
    }
    return undefined
  }

  protected static shouldFallbackToChatTest(
    error: unknown,
    hasChatModel: boolean,
  ): boolean {
    const status = BaseLLMProvider.getErrorStatus(error)
    if (status === 404 || status === 405 || status === 501) {
      return true
    }
    return hasChatModel && status === 403
  }

  protected async testChatConnection(
    chatModel: ChatModel,
    signal?: AbortSignal,
  ): Promise<void> {
    const { signal: timeoutSignal, cleanup } =
      this.withConnectionTestTimeout(signal)
    try {
      await this.generateResponse(
        chatModel,
        {
          model: chatModel.model,
          messages: [{ role: 'user', content: 'ping' }],
          max_tokens: 16,
          stream: false,
        },
        { signal: timeoutSignal },
      )
    } finally {
      cleanup()
    }
  }

  protected async testConnectionWithModelListFallback({
    listModels,
    options,
    mapError,
    fallbackWithoutModel,
  }: {
    listModels: () => Promise<unknown>
    options?: TestConnectionOptions
    mapError?: (error: unknown) => never
    fallbackWithoutModel?: () => Promise<void>
  }): Promise<void> {
    try {
      await listModels()
    } catch (error) {
      if (options?.signal?.aborted) {
        throw error
      }
      const chatModel = options?.chatModel
      if (BaseLLMProvider.shouldFallbackToChatTest(error, !!chatModel)) {
        if (chatModel) {
          try {
            await this.testChatConnection(chatModel, options?.signal)
            return
          } catch (fallbackError) {
            if (mapError) {
              mapError(fallbackError)
            }
            throw fallbackError
          }
        }
        if (fallbackWithoutModel) {
          await fallbackWithoutModel()
          return
        }
      }
      if (mapError) {
        mapError(error)
      }
      throw error
    }
  }

  protected withConnectionTestTimeout(signal?: AbortSignal): {
    signal: AbortSignal
    cleanup: () => void
  } {
    const controller = new AbortController()
    const onAbort = () => controller.abort(signal?.reason)
    if (signal) {
      if (signal.aborted) {
        controller.abort(signal.reason)
      } else {
        signal.addEventListener('abort', onAbort, { once: true })
      }
    }
    const timer = setTimeout(
      () => controller.abort(new Error('Connection test timed out.')),
      BaseLLMProvider.CONNECTION_TEST_TIMEOUT_MS,
    )
    return {
      signal: controller.signal,
      cleanup: () => {
        clearTimeout(timer)
        signal?.removeEventListener('abort', onAbort)
      },
    }
  }

  // The model's context window from the provider's models API. Providers
  // without such an API report none.
  getContextWindow(_model: string): Promise<number | undefined> {
    return Promise.resolve(undefined)
  }

  // Looks a model up once per session; a failed lookup reports no window.
  protected lookupContextWindow(
    model: string,
    lookup: () => Promise<unknown>,
  ): Promise<number | undefined> {
    const key = `${this.provider.id}/${model}`
    let value = modelLimits.get(key)
    if (!value) {
      const pending: Promise<number | undefined> = lookup().then(
        (found) => (typeof found === 'number' && found > 0 ? found : undefined),
        () => undefined,
      )
      void pending.then((found) => {
        if (found === undefined && modelLimits.get(key) === pending) {
          modelLimits.delete(key)
        }
      })
      modelLimits.set(key, pending)
      value = pending
    }
    return value
  }

  abstract generateResponse(
    model: ChatModel,
    request: LLMRequestNonStreaming,
    options?: LLMOptions,
  ): Promise<LLMResponseNonStreaming>

  abstract streamResponse(
    model: ChatModel,
    request: LLMRequestStreaming,
    options?: LLMOptions,
  ): Promise<AsyncIterable<LLMResponseStreaming>>

  async getEmbedding(
    _model: string,
    _text: string,
    _options?: ProviderEmbeddingOptions,
  ): Promise<number[]> {
    throw new Error(
      `Provider ${this.provider.id} does not support embeddings. Please use a different provider.`,
    )
  }

  async getEmbeddings(
    model: string,
    texts: string[],
    options?: ProviderEmbeddingOptions,
  ): Promise<number[][]> {
    if (texts.length === 0) {
      return []
    }
    const results = new Array<number[]>(texts.length)
    let nextIndex = 0
    const workerCount = Math.min(
      BaseLLMProvider.DEFAULT_EMBEDDING_CONCURRENCY,
      texts.length,
    )
    await Promise.all(
      Array.from({ length: workerCount }, async () => {
        while (nextIndex < texts.length) {
          const currentIndex = nextIndex++
          results[currentIndex] = await this.getEmbedding(
            model,
            texts[currentIndex],
            options,
          )
        }
      }),
    )
    return results
  }
}
