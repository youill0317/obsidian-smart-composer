import type {
  ChatCompletion,
  ChatCompletionChunk,
  ChatCompletionCreateParams,
  ChatCompletionCreateParamsNonStreaming,
  ChatCompletionCreateParamsStreaming,
} from 'openai/resources/chat/completions'
import type {
  CreateEmbeddingResponse,
  EmbeddingCreateParams,
} from 'openai/resources/embeddings'
import type { Model } from 'openai/resources/models'
import type {
  Response as OpenAIResponse,
  ResponseCreateParamsBase,
  ResponseCreateParamsNonStreaming,
  ResponseCreateParamsStreaming,
  ResponseStreamEvent,
} from 'openai/resources/responses/responses'

import { parseJsonSseStream } from '../../utils/llm/sse'

const DEFAULT_OPENAI_BASE_URL = 'https://api.openai.com/v1'
const DEFAULT_MAX_RETRIES = 2
const INITIAL_RETRY_DELAY_MS = 500
const MAX_RETRY_DELAY_MS = 8_000

const AZURE_DEPLOYMENT_ENDPOINTS = new Set([
  '/completions',
  '/chat/completions',
  '/embeddings',
  '/audio/transcriptions',
  '/audio/translations',
  '/audio/speech',
  '/images/generations',
  '/batches',
  '/images/edits',
])

const castToError = (err: unknown): Error => {
  if (err instanceof Error) return err
  if (typeof err === 'object' && err !== null) {
    try {
      return new Error(JSON.stringify(err))
    } catch {
      // Fall through to String conversion
    }
  }
  return new Error(String(err))
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

export class OpenAIError extends Error {
  constructor(message?: string) {
    super(message)
    this.name = new.target.name
  }
}

export class APIError extends OpenAIError {
  readonly status: number | undefined
  readonly headers: Headers | undefined
  readonly requestID: string | null | undefined
  readonly error: unknown
  readonly code: string | null | undefined
  readonly param: string | null | undefined
  readonly type: string | null | undefined

  constructor(
    status: number | undefined,
    error: unknown,
    message: string | undefined,
    headers: Headers | undefined,
  ) {
    super(APIError.makeMessage(status, error, message))
    this.status = status
    this.headers = headers
    this.requestID = headers?.get('x-request-id')
    this.error = error
    const data = isRecord(error) ? error : undefined
    this.code = typeof data?.code === 'string' ? data.code : undefined
    this.param = typeof data?.param === 'string' ? data.param : undefined
    this.type = typeof data?.type === 'string' ? data.type : undefined
  }

  static makeMessage(
    status: number | undefined,
    error: unknown,
    message: string | undefined,
  ): string {
    const errorObj = isRecord(error) ? error : undefined
    const msg = errorObj?.message
      ? typeof errorObj.message === 'string'
        ? errorObj.message
        : JSON.stringify(errorObj.message)
      : error
        ? JSON.stringify(error)
        : message

    if (status && msg) {
      return `${status} ${msg}`
    }
    if (status) {
      return `${status} status code (no body)`
    }
    if (msg) {
      return msg
    }
    return '(no status code or body)'
  }

  static generate(
    status: number | undefined,
    errorResponse: unknown,
    message: string | undefined,
    headers: Headers | undefined,
  ): APIError {
    if (!status || !headers) {
      return new APIConnectionError({
        message,
        cause:
          errorResponse !== undefined ? castToError(errorResponse) : undefined,
      })
    }

    const error = isRecord(errorResponse) ? errorResponse.error : undefined

    if (status === 400) {
      return new BadRequestError(status, error, message, headers)
    }
    if (status === 401) {
      return new AuthenticationError(status, error, message, headers)
    }
    if (status === 403) {
      return new PermissionDeniedError(status, error, message, headers)
    }
    if (status === 404) {
      return new NotFoundError(status, error, message, headers)
    }
    if (status === 409) {
      return new ConflictError(status, error, message, headers)
    }
    if (status === 422) {
      return new UnprocessableEntityError(status, error, message, headers)
    }
    if (status === 429) {
      return new RateLimitError(status, error, message, headers)
    }
    if (status >= 500) {
      return new InternalServerError(status, error, message, headers)
    }
    return new APIError(status, error, message, headers)
  }
}

export class APIUserAbortError extends APIError {
  constructor({ message }: { message?: string } = {}) {
    super(
      undefined,
      undefined,
      message && message.length > 0 ? message : 'Request was aborted.',
      undefined,
    )
  }
}

export class APIConnectionError extends APIError {
  readonly cause?: Error

  constructor({ message, cause }: { message?: string; cause?: Error } = {}) {
    super(
      undefined,
      undefined,
      message && message.length > 0 ? message : 'Connection error.',
      undefined,
    )
    if (cause) {
      this.cause = cause
    }
  }
}

export class APIConnectionTimeoutError extends APIConnectionError {
  constructor({ message }: { message?: string } = {}) {
    super({ message: message ?? 'Request timed out.' })
  }
}

export class BadRequestError extends APIError {}
export class AuthenticationError extends APIError {}
export class PermissionDeniedError extends APIError {}
export class NotFoundError extends APIError {}
export class ConflictError extends APIError {}
export class UnprocessableEntityError extends APIError {}
export class RateLimitError extends APIError {}
export class InternalServerError extends APIError {}

export type OpenAIClientOptions = {
  apiKey?: string
  baseURL?: string
  dangerouslyAllowBrowser?: boolean
  defaultHeaders?: Record<string, string>
  defaultQuery?: Record<string, string>
  timeout?: number
  maxRetries?: number
  fetch?: typeof fetch
  stripStainlessHeaders?: boolean
}

export type OpenAIRequestOptions = {
  signal?: AbortSignal
  timeout?: number
  maxRetries?: number
  headers?: Record<string, string>
  query?: Record<string, string>
}

export type BuiltRequestOptions = {
  method:
    | 'get'
    | 'post'
    | 'put'
    | 'patch'
    | 'delete'
    | 'GET'
    | 'POST'
    | 'PUT'
    | 'PATCH'
    | 'DELETE'
  path: string
  body?: unknown
  headers?: Record<string, string>
  query?: Record<string, string>
  stream?: boolean
}

export type BuiltRequest = {
  url: string
  req: {
    method: string
    headers: Headers
    body?: string
  }
}

export type OpenAIResponseCreateParamsNonStreaming =
  ResponseCreateParamsNonStreaming & Record<string, unknown>

export type OpenAIResponseCreateParamsStreaming =
  ResponseCreateParamsStreaming & Record<string, unknown>

export type OpenAIResponseCreateParams = ResponseCreateParamsBase &
  Record<string, unknown>

export function stripStainlessHeaders(headers: Headers): void {
  const keysToDelete: string[] = []
  headers.forEach((_value, key) => {
    if (key.toLowerCase().startsWith('x-stainless')) {
      keysToDelete.push(key)
    }
  })
  keysToDelete.forEach((key) => {
    headers.delete(key)
  })
}

const isAbortLikeError = (error: unknown): boolean =>
  error instanceof Error &&
  (error.name === 'AbortError' || error.name === 'APIUserAbortError')

const isRetryableStatus = (status: number): boolean =>
  status === 408 || status === 409 || status === 429 || status >= 500

const parseRetryAfterMs = (
  headers: Headers | undefined,
): number | undefined => {
  if (!headers) return undefined
  const retryAfterMs = headers.get('retry-after-ms')
  if (retryAfterMs) {
    const parsed = Number.parseFloat(retryAfterMs)
    if (Number.isFinite(parsed) && parsed >= 0) {
      return Math.min(parsed, MAX_RETRY_DELAY_MS)
    }
  }
  const retryAfter = headers.get('retry-after')
  if (retryAfter) {
    const seconds = Number.parseFloat(retryAfter)
    if (Number.isFinite(seconds) && seconds >= 0) {
      return Math.min(seconds * 1000, MAX_RETRY_DELAY_MS)
    }
  }
  return undefined
}

const sleepWithAbort = (ms: number, signal?: AbortSignal): Promise<void> =>
  new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new APIUserAbortError())
      return
    }
    const onAbort = () => {
      clearTimeout(timer)
      reject(new APIUserAbortError())
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    signal?.addEventListener('abort', onAbort, { once: true })
  })

const raceWithAbort = <T>(
  promise: Promise<T>,
  signal: AbortSignal | undefined,
  onAbort?: () => void,
): Promise<T> => {
  if (!signal) {
    return promise
  }
  if (signal.aborted) {
    onAbort?.()
    promise.catch(() => {})
    return Promise.reject(new APIUserAbortError())
  }
  return new Promise<T>((resolve, reject) => {
    const handleAbort = () => {
      onAbort?.()
      reject(new APIUserAbortError())
    }
    signal.addEventListener('abort', handleAbort, { once: true })
    promise.then(
      (value) => {
        signal.removeEventListener('abort', handleAbort)
        resolve(value)
      },
      (error) => {
        signal.removeEventListener('abort', handleAbort)
        reject(error)
      },
    )
  })
}

export class OpenAIClient {
  readonly apiKey: string
  readonly baseURL: string
  protected readonly defaultHeaders: Record<string, string>
  protected readonly defaultQuery: Record<string, string>
  protected readonly timeout: number | undefined
  protected readonly maxRetries: number
  protected readonly fetchFn: typeof fetch
  protected readonly shouldStripStainlessHeaders: boolean

  constructor(options: OpenAIClientOptions = {}) {
    this.apiKey = options.apiKey ?? ''
    this.baseURL =
      options.baseURL !== undefined
        ? options.baseURL.replace(/\/+$/, '')
        : DEFAULT_OPENAI_BASE_URL
    this.defaultHeaders = { ...(options.defaultHeaders ?? {}) }
    this.defaultQuery = { ...(options.defaultQuery ?? {}) }
    this.timeout = options.timeout
    this.maxRetries = options.maxRetries ?? DEFAULT_MAX_RETRIES
    this.fetchFn =
      options.fetch ??
      ((input: RequestInfo | URL, init?: RequestInit) =>
        globalThis.fetch(input, init))
    this.shouldStripStainlessHeaders = options.stripStainlessHeaders ?? false
  }

  protected authHeaders(): Record<string, string> {
    return this.apiKey ? { Authorization: `Bearer ${this.apiKey}` } : {}
  }

  async buildRequest(options: BuiltRequestOptions): Promise<BuiltRequest> {
    const method = options.method.toUpperCase()
    const normalizedPath = options.path.startsWith('/')
      ? options.path
      : `/${options.path}`

    const baseUrl = this.baseURL.replace(/\/+$/, '')
    let url = `${baseUrl}${normalizedPath}`

    const mergedQuery: Record<string, string> = {
      ...this.defaultQuery,
      ...(options.query ?? {}),
    }
    const queryEntries = Object.entries(mergedQuery).filter(
      ([, value]) => value !== undefined,
    )
    if (queryEntries.length > 0) {
      const searchParams = new URLSearchParams()
      for (const [key, value] of queryEntries) {
        searchParams.set(key, value)
      }
      const separator = url.includes('?') ? '&' : '?'
      url = `${url}${separator}${searchParams.toString()}`
    }

    const headers = new Headers()
    headers.set(
      'Accept',
      options.stream ? 'text/event-stream' : 'application/json',
    )
    if (options.body !== undefined) {
      headers.set('Content-Type', 'application/json')
    }

    for (const [key, value] of Object.entries(this.authHeaders())) {
      headers.set(key, value)
    }
    for (const [key, value] of Object.entries(this.defaultHeaders)) {
      headers.set(key, value)
    }
    if (options.headers) {
      for (const [key, value] of Object.entries(options.headers)) {
        headers.set(key, value)
      }
    }

    if (this.shouldStripStainlessHeaders) {
      stripStainlessHeaders(headers)
    }

    return {
      url,
      req: {
        method,
        headers,
        ...(options.body !== undefined && {
          body: JSON.stringify(options.body),
        }),
      },
    }
  }

  private async requestRaw(
    builtOptions: BuiltRequestOptions,
    requestOptions?: OpenAIRequestOptions,
  ): Promise<{
    response: Response
    controller: AbortController
    cleanup: () => void
  }> {
    const maxRetries = Math.max(
      0,
      requestOptions?.maxRetries ?? this.maxRetries,
    )
    const timeoutMs = requestOptions?.timeout ?? this.timeout
    const externalSignal = requestOptions?.signal

    for (let attempt = 0; ; attempt += 1) {
      if (externalSignal?.aborted) {
        throw new APIUserAbortError()
      }

      const built = await this.buildRequest({
        ...builtOptions,
        headers: {
          ...(builtOptions.headers ?? {}),
          ...(requestOptions?.headers ?? {}),
        },
        query: {
          ...(builtOptions.query ?? {}),
          ...(requestOptions?.query ?? {}),
        },
      })

      if (externalSignal?.aborted) {
        throw new APIUserAbortError()
      }

      const controller = new AbortController()
      let timedOut = false
      let timeoutId: ReturnType<typeof setTimeout> | undefined

      const onExternalAbort = () => {
        controller.abort()
      }
      const cleanup = () => {
        externalSignal?.removeEventListener('abort', onExternalAbort)
      }

      if (externalSignal) {
        externalSignal.addEventListener('abort', onExternalAbort, {
          once: true,
        })
      }

      if (timeoutMs !== undefined && timeoutMs > 0) {
        timeoutId = setTimeout(() => {
          timedOut = true
          controller.abort()
        }, timeoutMs)
      }

      let response: Response
      try {
        response = await this.fetchFn(built.url, {
          method: built.req.method,
          headers: built.req.headers,
          body: built.req.body,
          signal: controller.signal,
        })
      } catch (error) {
        if (timeoutId !== undefined) clearTimeout(timeoutId)
        cleanup()

        if (externalSignal?.aborted) {
          throw new APIUserAbortError()
        }

        const mappedError = timedOut
          ? new APIConnectionTimeoutError()
          : isAbortLikeError(error)
            ? new APIUserAbortError()
            : new APIConnectionError({ cause: castToError(error) })

        if (mappedError instanceof APIUserAbortError || attempt >= maxRetries) {
          throw mappedError
        }

        const delayMs = Math.min(
          INITIAL_RETRY_DELAY_MS * 2 ** attempt,
          MAX_RETRY_DELAY_MS,
        )
        await sleepWithAbort(delayMs, externalSignal)
        continue
      }

      if (timeoutId !== undefined) clearTimeout(timeoutId)

      if (response.ok) {
        if (externalSignal?.aborted) {
          controller.abort()
          cleanup()
          void response.body?.cancel().catch(() => {})
          throw new APIUserAbortError()
        }
        return { response, controller, cleanup }
      }

      let responseText = ''
      try {
        responseText = await raceWithAbort(
          response.text(),
          externalSignal,
          () => {
            controller.abort()
            void response.body?.cancel().catch(() => {})
          },
        )
      } catch (error) {
        if (externalSignal?.aborted || isAbortLikeError(error)) {
          throw new APIUserAbortError()
        }
        responseText = ''
      } finally {
        cleanup()
      }

      let parsedErrorBody: unknown
      if (responseText) {
        try {
          parsedErrorBody = JSON.parse(responseText)
        } catch {
          parsedErrorBody = undefined
        }
      }

      const apiError = APIError.generate(
        response.status,
        parsedErrorBody,
        responseText,
        response.headers,
      )

      if (!isRetryableStatus(response.status) || attempt >= maxRetries) {
        throw apiError
      }

      const delayMs =
        parseRetryAfterMs(response.headers) ??
        Math.min(INITIAL_RETRY_DELAY_MS * 2 ** attempt, MAX_RETRY_DELAY_MS)
      await sleepWithAbort(delayMs, externalSignal)
    }
  }

  private async requestJson<T>(
    builtOptions: BuiltRequestOptions,
    requestOptions?: OpenAIRequestOptions,
  ): Promise<T> {
    const externalSignal = requestOptions?.signal
    const { response, controller, cleanup } = await this.requestRaw(
      { ...builtOptions, stream: false },
      requestOptions,
    )
    try {
      return (await raceWithAbort(response.json(), externalSignal, () => {
        controller.abort()
        void response.body?.cancel().catch(() => {})
      })) as T
    } catch (error) {
      if (externalSignal?.aborted || isAbortLikeError(error)) {
        throw new APIUserAbortError()
      }
      throw error
    } finally {
      cleanup()
    }
  }

  private async requestStream<T>(
    builtOptions: BuiltRequestOptions,
    requestOptions?: OpenAIRequestOptions,
  ): Promise<AsyncIterable<T>> {
    const { response, controller, cleanup } = await this.requestRaw(
      { ...builtOptions, stream: true },
      requestOptions,
    )
    if (!response.body) {
      cleanup()
      throw new APIConnectionError({ message: 'Response body is empty.' })
    }
    return this.wrapSseStream<T>(
      response.body,
      controller,
      cleanup,
      requestOptions?.signal,
    )
  }

  private async *wrapSseStream<T>(
    body: ReadableStream<Uint8Array>,
    controller: AbortController,
    cleanup: () => void,
    signal?: AbortSignal,
  ): AsyncIterable<T> {
    try {
      if (signal?.aborted) {
        controller.abort()
        void body.cancel().catch(() => {})
        throw new APIUserAbortError()
      }
      for await (const event of parseJsonSseStream<T>(body, signal)) {
        if (signal?.aborted) {
          controller.abort()
          throw new APIUserAbortError()
        }
        yield event
      }
      if (signal?.aborted) {
        throw new APIUserAbortError()
      }
    } catch (error) {
      if (signal?.aborted || isAbortLikeError(error)) {
        controller.abort()
        throw new APIUserAbortError()
      }
      throw error
    } finally {
      cleanup()
    }
  }

  private createChatCompletion(
    body: ChatCompletionCreateParamsStreaming,
    options?: OpenAIRequestOptions,
  ): Promise<AsyncIterable<ChatCompletionChunk>>
  private createChatCompletion(
    body: ChatCompletionCreateParamsNonStreaming,
    options?: OpenAIRequestOptions,
  ): Promise<ChatCompletion>
  private createChatCompletion(
    body: ChatCompletionCreateParams,
    options?: OpenAIRequestOptions,
  ): Promise<ChatCompletion | AsyncIterable<ChatCompletionChunk>>
  private createChatCompletion(
    body: ChatCompletionCreateParams,
    options?: OpenAIRequestOptions,
  ): Promise<ChatCompletion | AsyncIterable<ChatCompletionChunk>> {
    if (body.stream) {
      return this.requestStream<ChatCompletionChunk>(
        { method: 'POST', path: '/chat/completions', body },
        options,
      )
    }
    return this.requestJson<ChatCompletion>(
      { method: 'POST', path: '/chat/completions', body },
      options,
    )
  }

  private createResponse(
    body: OpenAIResponseCreateParamsStreaming,
    options?: OpenAIRequestOptions,
  ): Promise<AsyncIterable<ResponseStreamEvent>>
  private createResponse(
    body: OpenAIResponseCreateParamsNonStreaming,
    options?: OpenAIRequestOptions,
  ): Promise<OpenAIResponse>
  private createResponse(
    body: OpenAIResponseCreateParams,
    options?: OpenAIRequestOptions,
  ): Promise<OpenAIResponse | AsyncIterable<ResponseStreamEvent>>
  private createResponse(
    body: OpenAIResponseCreateParams,
    options?: OpenAIRequestOptions,
  ): Promise<OpenAIResponse | AsyncIterable<ResponseStreamEvent>> {
    if (body.stream) {
      return this.requestStream<ResponseStreamEvent>(
        { method: 'POST', path: '/responses', body },
        options,
      )
    }
    return this.requestJson<OpenAIResponse>(
      { method: 'POST', path: '/responses', body },
      options,
    )
  }

  readonly chat = {
    completions: {
      create: this.createChatCompletion.bind(
        this,
      ) as OpenAIClient['createChatCompletion'],
    },
  }

  readonly embeddings = {
    create: (
      body: EmbeddingCreateParams,
      options?: OpenAIRequestOptions,
    ): Promise<CreateEmbeddingResponse> =>
      this.requestJson<CreateEmbeddingResponse>(
        { method: 'POST', path: '/embeddings', body },
        options,
      ),
  }

  readonly responses = {
    create: this.createResponse.bind(this) as OpenAIClient['createResponse'],
  }

  readonly models = {
    list: (options?: OpenAIRequestOptions): Promise<{ data: Model[] }> =>
      this.requestJson<{ data: Model[] }>(
        { method: 'GET', path: '/models' },
        options,
      ),
    retrieve: (model: string, options?: OpenAIRequestOptions): Promise<Model> =>
      this.requestJson<Model>(
        { method: 'GET', path: `/models/${encodeURIComponent(model)}` },
        options,
      ),
  }
}

export type AzureOpenAIClientOptions = OpenAIClientOptions & {
  endpoint?: string
  apiVersion?: string
  deployment?: string
}

export class AzureOpenAIClient extends OpenAIClient {
  readonly apiVersion: string
  readonly deploymentName: string | undefined

  constructor(options: AzureOpenAIClientOptions = {}) {
    const {
      endpoint,
      apiVersion = '',
      deployment,
      baseURL: providedBaseURL,
      defaultQuery,
      ...rest
    } = options

    const baseURL =
      providedBaseURL !== undefined
        ? providedBaseURL
        : endpoint
          ? `${endpoint.replace(/\/+$/, '')}/openai`
          : ''

    super({
      ...rest,
      baseURL,
      defaultQuery: {
        ...(defaultQuery ?? {}),
        ...(apiVersion ? { 'api-version': apiVersion } : {}),
      },
    })

    this.apiVersion = apiVersion
    this.deploymentName = deployment
  }

  protected override authHeaders(): Record<string, string> {
    return this.apiKey ? { 'api-key': this.apiKey } : {}
  }

  override async buildRequest(
    options: BuiltRequestOptions,
  ): Promise<BuiltRequest> {
    let path = options.path.startsWith('/') ? options.path : `/${options.path}`
    const method = options.method.toLowerCase()

    if (
      AZURE_DEPLOYMENT_ENDPOINTS.has(path) &&
      method === 'post' &&
      options.body !== undefined
    ) {
      if (!isRecord(options.body)) {
        throw new Error('Expected request body to be an object')
      }
      const model =
        this.deploymentName && this.deploymentName.length > 0
          ? this.deploymentName
          : typeof options.body.model === 'string'
            ? options.body.model
            : undefined
      if (model !== undefined && !this.baseURL.includes('/deployments')) {
        path = `/deployments/${model}${path}`
      }
    }

    return super.buildRequest({
      ...options,
      path,
    })
  }
}
