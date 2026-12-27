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
import { mapWithConcurrency } from '../../utils/common/bounded-concurrency'

export type ProviderEmbeddingOptions = {
  dimensions?: number
  purpose?: 'query' | 'document'
}

export type ProviderModelInfo = {
  id: string
  contextWindow?: number
}

export const MODEL_LIMIT_NEGATIVE_CACHE_TTL_MS = 60_000

type ModelLimitKind = 'contextWindow' | 'maxOutputTokens'

type ModelLimitCacheEntry = {
  promise: Promise<number | undefined>
  expiresAt?: number
  inFlight: boolean
  activeWaiters: number
  controller?: AbortController
}

const modelLimits = new Map<string, ModelLimitCacheEntry>()

// TODO: do these really have to be class? why not just function?
export abstract class BaseLLMProvider<P extends LLMProvider> {
  protected static readonly MODEL_LIMIT_LOOKUP_TIMEOUT_MS = 3000
  protected static readonly MODEL_DISCOVERY_TIMEOUT_MS = 5000
  protected static readonly MODEL_LIMIT_NEGATIVE_CACHE_TTL_MS =
    MODEL_LIMIT_NEGATIVE_CACHE_TTL_MS
  protected static readonly DEFAULT_EMBEDDING_CONCURRENCY = 4

  protected readonly provider: P
  constructor(provider: P) {
    this.provider = provider
  }

  // Optional model discovery for providers that expose a models endpoint.
  listModels?(): Promise<ProviderModelInfo[]>

  // The model's context window from the provider's models API. Providers
  // without such an API report none.
  getContextWindow(_model: string): Promise<number | undefined> {
    return Promise.resolve(undefined)
  }

  private static waitForModelLimit(
    key: string,
    entry: ModelLimitCacheEntry,
    signal?: AbortSignal,
  ): Promise<number | undefined> {
    if (!entry.inFlight) {
      return entry.promise
    }

    entry.activeWaiters += 1

    if (!signal) {
      return entry.promise
    }

    return new Promise<number | undefined>((resolve) => {
      let done = false

      const onAbort = () => {
        if (done) return
        done = true
        signal.removeEventListener('abort', onAbort)
        entry.activeWaiters -= 1
        if (entry.inFlight && entry.activeWaiters <= 0) {
          entry.inFlight = false
          if (modelLimits.get(key) === entry) {
            modelLimits.delete(key)
          }
          entry.controller?.abort()
        }
        resolve(undefined)
      }

      signal.addEventListener('abort', onAbort, { once: true })

      void entry.promise.then((found) => {
        if (done) return
        done = true
        signal.removeEventListener('abort', onAbort)
        resolve(found)
      })
    })
  }

  // Looks a model limit up once per session for positive integer results;
  // failed or empty lookups are cached for a bounded cooldown TTL before
  // retrying. In-flight lookups use a shared internal AbortController so one
  // caller aborting does not cancel the lookup for other active callers; the
  // lookup is aborted and evicted only when all waiters abort.
  protected lookupModelLimit(
    limitKind: ModelLimitKind,
    model: string,
    lookup: (signal: AbortSignal) => Promise<unknown>,
    signal?: AbortSignal,
  ): Promise<number | undefined> {
    if (signal?.aborted) {
      return Promise.resolve(undefined)
    }

    const key = `${limitKind}/${this.provider.id}/${model}`
    const existing = modelLimits.get(key)
    if (
      existing &&
      (existing.expiresAt === undefined || existing.expiresAt > Date.now())
    ) {
      return BaseLLMProvider.waitForModelLimit(key, existing, signal)
    }

    const controller = new AbortController()
    const entry: ModelLimitCacheEntry = {
      promise: Promise.resolve(undefined),
      inFlight: true,
      activeWaiters: 0,
      controller,
    }

    let rawPromise: Promise<unknown>
    try {
      rawPromise = lookup(controller.signal)
    } catch {
      rawPromise = Promise.reject(new Error('Model limit lookup failed'))
    }

    entry.promise = rawPromise.then(
      (found) =>
        typeof found === 'number' && Number.isInteger(found) && found > 0
          ? found
          : undefined,
      () => undefined,
    )

    void entry.promise.then((found) => {
      entry.inFlight = false
      entry.controller = undefined
      if (found === undefined && modelLimits.get(key) === entry) {
        if (controller.signal.aborted) {
          modelLimits.delete(key)
        } else {
          entry.expiresAt =
            Date.now() + BaseLLMProvider.MODEL_LIMIT_NEGATIVE_CACHE_TTL_MS
        }
      }
    })
    modelLimits.set(key, entry)
    return BaseLLMProvider.waitForModelLimit(key, entry, signal)
  }

  protected lookupContextWindow(
    model: string,
    lookup: () => Promise<unknown>,
  ): Promise<number | undefined> {
    return this.lookupModelLimit('contextWindow', model, lookup)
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
    return mapWithConcurrency(
      texts,
      BaseLLMProvider.DEFAULT_EMBEDDING_CONCURRENCY,
      (text) => this.getEmbedding(model, text, options),
    )
  }
}

export function supportsListModels(
  provider: BaseLLMProvider<LLMProvider> | null | undefined,
): provider is BaseLLMProvider<LLMProvider> & {
  listModels(): Promise<ProviderModelInfo[]>
} {
  return (
    provider !== null &&
    provider !== undefined &&
    typeof (provider as { listModels?: unknown }).listModels === 'function'
  )
}
