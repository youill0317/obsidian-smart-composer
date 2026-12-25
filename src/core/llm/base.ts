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

import {
  LLMAPIKeyInvalidException,
  LLMAPIKeyNotSetException,
  LLMBaseUrlNotSetException,
  LLMRateLimitExceededException,
} from './exception'

export type ProviderEmbeddingOptions = {
  dimensions?: number
  purpose?: 'query' | 'document'
}

export type ProviderConnectionTestOptions = {
  signal?: AbortSignal
  timeoutMs?: number
}

export type ConnectionTestSignal = {
  signal: AbortSignal
  timeoutMs: number
  didTimeout: () => boolean
  cleanup: () => void
}

export function createConnectionTestSignal(
  options?: ProviderConnectionTestOptions,
): ConnectionTestSignal {
  const timeoutMs =
    options?.timeoutMs ?? BaseLLMProvider.CONNECTION_TEST_TIMEOUT_MS
  const controller = new AbortController()
  let timedOut = false

  const onExternalAbort = () => {
    controller.abort(options?.signal?.reason)
  }

  if (options?.signal) {
    if (options.signal.aborted) {
      controller.abort(options.signal.reason)
    } else {
      options.signal.addEventListener('abort', onExternalAbort, { once: true })
    }
  }

  const timer = setTimeout(() => {
    timedOut = true
    controller.abort(new Error('Connection test timed out'))
  }, timeoutMs)

  const cleanup = () => {
    clearTimeout(timer)
    if (options?.signal) {
      options.signal.removeEventListener('abort', onExternalAbort)
    }
  }

  return {
    signal: controller.signal,
    timeoutMs,
    didTimeout: () => timedOut,
    cleanup,
  }
}

export function redactSecretFromMessage(
  message: string,
  secret?: string,
): string {
  let sanitized = message
  if (secret && secret.trim().length > 0) {
    const trimmed = secret.trim()
    sanitized = sanitized.split(trimmed).join('[redacted]')
    const encoded = encodeURIComponent(trimmed)
    if (encoded !== trimmed) {
      sanitized = sanitized.split(encoded).join('[redacted]')
    }
  }
  // Redact common credential patterns in URLs or echoed headers.
  sanitized = sanitized
    .replace(/([?&](?:api_?key|key|token)=)[^&\s]+/gi, '$1[redacted]')
    .replace(/(Bearer\s+)[A-Za-z0-9._~+/-]+=*/gi, '$1[redacted]')
  return sanitized
}

function extractHttpStatus(error: unknown): number | undefined {
  if (!error || typeof error !== 'object') return undefined
  const record = error as {
    status?: unknown
    statusCode?: unknown
    rawError?: unknown
    cause?: unknown
  }
  if (typeof record.status === 'number') return record.status
  if (typeof record.statusCode === 'number') return record.statusCode
  if (record.rawError) {
    const nested = extractHttpStatus(record.rawError)
    if (nested !== undefined) return nested
  }
  if (record.cause) {
    const nested = extractHttpStatus(record.cause)
    if (nested !== undefined) return nested
  }
  return undefined
}

export function formatConnectionTestError(
  error: unknown,
  context: {
    providerLabel: string
    apiKey?: string
    baseUrl?: string
    isLocal?: boolean
    timedOut?: boolean
  },
): string {
  const { providerLabel, apiKey, baseUrl, isLocal, timedOut } = context

  if (timedOut) {
    return `Connection timed out after ${Math.round(BaseLLMProvider.CONNECTION_TEST_TIMEOUT_MS / 1000)} seconds.`
  }

  if (error instanceof LLMAPIKeyNotSetException) {
    return redactSecretFromMessage(error.message, apiKey)
  }

  if (error instanceof LLMBaseUrlNotSetException) {
    return redactSecretFromMessage(error.message, apiKey)
  }

  if (error instanceof LLMAPIKeyInvalidException) {
    return redactSecretFromMessage(error.message, apiKey)
  }

  if (error instanceof LLMRateLimitExceededException) {
    return 'Rate limit exceeded. Please try again later.'
  }

  const status = extractHttpStatus(error)
  if (status === 401) {
    return `Authentication failed (HTTP 401). Check your ${providerLabel} API key.`
  }
  if (status === 403) {
    return `Access denied (HTTP 403). Check your ${providerLabel} API key permissions.`
  }
  if (status === 404) {
    return 'Endpoint not found (HTTP 404). Check your Base URL.'
  }
  if (status === 429) {
    return 'Rate limit exceeded (HTTP 429). Please try again later.'
  }

  const rawMessage =
    error instanceof Error
      ? error.message
      : typeof error === 'string'
        ? error
        : 'Connection failed.'
  const causeMessage =
    error &&
    typeof error === 'object' &&
    'cause' in error &&
    (error as { cause?: unknown }).cause instanceof Error
      ? (error as { cause: Error }).cause.message
      : ''
  const combinedMessage = [rawMessage, causeMessage].filter(Boolean).join(' ')

  const isTimeoutError =
    (error instanceof Error && error.name === 'TimeoutError') ||
    /timed?\s*out/i.test(combinedMessage)
  if (isTimeoutError) {
    return `Connection timed out after ${Math.round(BaseLLMProvider.CONNECTION_TEST_TIMEOUT_MS / 1000)} seconds.`
  }

  const isNetworkError =
    /connection error|failed to fetch|fetch failed|network\s*error|econnrefused|enotfound|econnreset|err_connection/i.test(
      combinedMessage,
    )
  if (isNetworkError) {
    if (isLocal && baseUrl) {
      return `Could not reach ${providerLabel} at ${baseUrl}. Make sure the server is running.`
    }
    return `Could not connect to ${providerLabel}. Check the Base URL and network connection.`
  }

  const sanitized = redactSecretFromMessage(rawMessage, apiKey).trim()
  if (!sanitized) {
    return 'Connection failed.'
  }
  return sanitized.length > 240 ? `${sanitized.slice(0, 237)}...` : sanitized
}

const modelLimits = new Map<string, Promise<number | undefined>>()

// TODO: do these really have to be class? why not just function?
export abstract class BaseLLMProvider<P extends LLMProvider> {
  public static readonly CONNECTION_TEST_TIMEOUT_MS = 10_000
  protected static readonly MODEL_LIMIT_LOOKUP_TIMEOUT_MS = 3000
  protected static readonly DEFAULT_EMBEDDING_CONCURRENCY = 4

  protected readonly provider: P
  constructor(provider: P) {
    this.provider = provider
  }

  // Lightweight connectivity check using the provider's current configuration.
  async testConnection(
    _options?: ProviderConnectionTestOptions,
  ): Promise<void> {
    throw new Error(
      `Connection test is not supported for provider ${this.provider.id}.`,
    )
  }

  protected async runWithConnectionTimeout<T>(
    options: ProviderConnectionTestOptions | undefined,
    task: (context: { signal: AbortSignal; timeoutMs: number }) => Promise<T>,
  ): Promise<T> {
    const { signal, timeoutMs, didTimeout, cleanup } =
      createConnectionTestSignal(options)
    try {
      return await task({ signal, timeoutMs })
    } catch (error) {
      if (didTimeout()) {
        const timeoutError = new Error(
          `Connection timed out after ${Math.round(timeoutMs / 1000)} seconds.`,
        )
        timeoutError.name = 'TimeoutError'
        throw timeoutError
      }
      throw error
    } finally {
      cleanup()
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
