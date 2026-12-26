/*
 * Codex endpoints block direct fetch with CORS, so we use Node's http/https on
 * desktop. Obsidian's requestUrl can bypass CORS but does not support streaming
 * today; Codex requires stream: true, so a non-streaming fallback needs more
 * work and is not worth it for now. Mobile has no Node APIs, so Node modules are
 * loaded at runtime only when running on desktop.
 */
import type { IncomingMessage } from 'http'

import { Platform } from 'obsidian'

export type StreamSource = ReadableStream<Uint8Array> | NodeJS.ReadableStream

/**
 * Keeps the status, body and parsed error fields of a failed request. The
 * message format is unchanged for existing callers.
 */
export class HttpRequestError extends Error {
  code?: string
  param?: string

  constructor(
    public status: number,
    public body = '',
    public requestId?: string,
  ) {
    super(`Request failed: ${status}${body ? ` ${body}` : ''}`)
    this.name = 'HttpRequestError'
    try {
      const parsed = JSON.parse(body) as {
        error?: { code?: string; param?: string }
      }
      this.code = parsed.error?.code ?? undefined
      this.param = parsed.error?.param ?? undefined
    } catch {
      // Non-JSON body, such as {"detail": ...} text or HTML.
    }
  }
}

type RequestOptions = {
  headers?: Record<string, string>
  signal?: AbortSignal
  fetchFn?: typeof fetch
  maxRetries?: number
}

const INITIAL_RETRY_DELAY_MS = 500
const MAX_RETRY_DELAY_MS = 8000
const MAX_RETRY_AFTER_MS = 60_000

type HeaderLookup = (name: string) => string | null | undefined

function getFetchHeader(response: Response): HeaderLookup {
  return (name: string) => response.headers?.get?.(name)
}

function getNodeHeader(headers: IncomingMessage['headers']): HeaderLookup {
  return (name: string) => {
    const value = headers[name.toLowerCase()]
    return Array.isArray(value) ? value[0] : value
  }
}

function isAbortError(error: unknown, signal?: AbortSignal): boolean {
  if (signal?.aborted) {
    return true
  }
  if (error instanceof Error && error.name === 'AbortError') {
    return true
  }
  return (
    typeof error === 'object' &&
    error !== null &&
    'name' in error &&
    (error as { name?: unknown }).name === 'AbortError'
  )
}

function createAbortError(signal: AbortSignal): Error {
  if (signal.reason instanceof Error) {
    return signal.reason
  }
  const error = new Error(
    typeof signal.reason === 'string' && signal.reason.length > 0
      ? signal.reason
      : 'Request aborted',
  )
  error.name = 'AbortError'
  return error
}

function shouldRetryResponse(
  status: number,
  getHeader?: HeaderLookup,
): boolean {
  const shouldRetryHeader = getHeader?.('x-should-retry')
  if (shouldRetryHeader === 'true') {
    return true
  }
  if (shouldRetryHeader === 'false') {
    return false
  }
  return status === 408 || status === 409 || status === 429 || status >= 500
}

function parseRetryAfterMs(getHeader?: HeaderLookup): number | null {
  const retryAfterMsHeader = getHeader?.('retry-after-ms')?.trim()
  if (retryAfterMsHeader) {
    const ms = Number(retryAfterMsHeader)
    if (Number.isFinite(ms) && ms >= 0 && ms < MAX_RETRY_AFTER_MS) {
      return ms
    }
  }

  const retryAfterHeader = getHeader?.('retry-after')?.trim()
  if (retryAfterHeader) {
    const seconds = Number(retryAfterHeader)
    if (Number.isFinite(seconds)) {
      const ms = seconds * 1000
      return ms >= 0 && ms < MAX_RETRY_AFTER_MS ? ms : null
    }
    const dateMs = Date.parse(retryAfterHeader)
    if (Number.isFinite(dateMs)) {
      const ms = Math.max(0, dateMs - Date.now())
      return ms < MAX_RETRY_AFTER_MS ? ms : null
    }
  }

  return null
}

function calculateRetryDelayMs(
  retryAttempt: number,
  getHeader?: HeaderLookup,
): number {
  const headerDelay = parseRetryAfterMs(getHeader)
  if (headerDelay !== null) {
    return headerDelay
  }

  const baseDelay = Math.min(
    INITIAL_RETRY_DELAY_MS * Math.pow(2, retryAttempt),
    MAX_RETRY_DELAY_MS,
  )
  const jitter = 1 - Math.random() * 0.25
  return Math.round(baseDelay * jitter)
}

function sleepWithSignal(delayMs: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    return Promise.reject(createAbortError(signal))
  }
  if (delayMs <= 0) {
    return Promise.resolve()
  }

  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timerId)
      if (signal) {
        reject(createAbortError(signal))
      } else {
        const error = new Error('Request aborted')
        error.name = 'AbortError'
        reject(error)
      }
    }
    const timerId = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, delayMs)
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

export async function getJson<T>(
  endpoint: string,
  options: RequestOptions = {},
): Promise<T> {
  const { headers, signal, fetchFn } = options

  if (fetchFn) {
    const response = await fetchFn(endpoint, {
      method: 'GET',
      headers,
      signal,
    })

    if (!response.ok) {
      throw new HttpRequestError(
        response.status,
        await response.text().catch(() => ''),
        response.headers?.get?.('x-request-id') ?? undefined,
      )
    }

    return (await response.json()) as T
  }

  const response = await nodeRequest(
    'GET',
    endpoint,
    undefined,
    headers,
    signal,
  )
  const status = response.statusCode ?? 0
  const responseBody = await readStreamToString(response)
  if (status < 200 || status >= 300) {
    const requestId = response.headers['x-request-id']
    throw new HttpRequestError(
      status,
      responseBody,
      typeof requestId === 'string' ? requestId : undefined,
    )
  }

  return JSON.parse(responseBody) as T
}

export async function postJson<T>(
  endpoint: string,
  body: unknown,
  options: RequestOptions = {},
): Promise<T> {
  const { headers, signal, fetchFn } = options
  const payload = JSON.stringify(body)

  if (fetchFn) {
    const response = await fetchFn(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(headers ?? {}),
      },
      body: payload,
      signal,
    })

    if (!response.ok) {
      throw new HttpRequestError(
        response.status,
        await response.text().catch(() => ''),
        response.headers?.get?.('x-request-id') ?? undefined,
      )
    }

    return (await response.json()) as T
  }

  const response = await nodeRequest('POST', endpoint, payload, headers, signal)
  const status = response.statusCode ?? 0
  const responseBody = await readStreamToString(response)
  if (status < 200 || status >= 300) {
    const requestId = response.headers['x-request-id']
    throw new HttpRequestError(
      status,
      responseBody,
      typeof requestId === 'string' ? requestId : undefined,
    )
  }

  return JSON.parse(responseBody) as T
}

export async function postStream(
  endpoint: string,
  body: unknown,
  options: RequestOptions = {},
): Promise<StreamSource> {
  const { headers, signal, fetchFn, maxRetries } = options
  const retries = Math.max(0, Math.floor(maxRetries ?? 0))
  const payload = JSON.stringify(body)

  for (let attempt = 0; ; attempt++) {
    if (fetchFn) {
      let response: Response
      try {
        response = await fetchFn(endpoint, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...(headers ?? {}),
          },
          body: payload,
          signal,
        })
      } catch (error) {
        if (attempt < retries && !isAbortError(error, signal)) {
          await sleepWithSignal(calculateRetryDelayMs(attempt), signal)
          continue
        }
        throw error
      }

      if (!response.ok || !response.body) {
        const headerLookup = getFetchHeader(response)
        if (
          !response.ok &&
          attempt < retries &&
          shouldRetryResponse(response.status, headerLookup)
        ) {
          void response.body?.cancel?.().catch(() => {
            // Best-effort cleanup of retryable error body stream.
          })
          await sleepWithSignal(
            calculateRetryDelayMs(attempt, headerLookup),
            signal,
          )
          continue
        }

        throw new HttpRequestError(
          response.status,
          await response.text().catch(() => ''),
          headerLookup('x-request-id') ?? undefined,
        )
      }

      return response.body
    }

    let response: IncomingMessage
    try {
      response = await nodeRequest('POST', endpoint, payload, headers, signal)
    } catch (error) {
      if (attempt < retries && !isAbortError(error, signal)) {
        await sleepWithSignal(calculateRetryDelayMs(attempt), signal)
        continue
      }
      throw error
    }

    const status = response.statusCode ?? 0
    if (status < 200 || status >= 300) {
      const headerLookup = getNodeHeader(response.headers)
      if (attempt < retries && shouldRetryResponse(status, headerLookup)) {
        response.resume()
        await sleepWithSignal(
          calculateRetryDelayMs(attempt, headerLookup),
          signal,
        )
        continue
      }

      const responseBody = await readStreamToString(response)
      const requestId = headerLookup('x-request-id')
      throw new HttpRequestError(status, responseBody, requestId ?? undefined)
    }

    return response
  }
}

async function nodeRequest(
  method: 'GET' | 'POST',
  endpoint: string,
  body?: string,
  headers?: Record<string, string>,
  signal?: AbortSignal,
): Promise<IncomingMessage> {
  if (!Platform.isDesktop) {
    throw new Error('HTTP transport is not available on mobile')
  }

  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const http = require('http') as typeof import('http')
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const https = require('https') as typeof import('https')
  const url = new URL(endpoint)
  const client = url.protocol === 'https:' ? https : http
  const requestHeaders: Record<string, string> = {
    ...(body !== undefined
      ? {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(body).toString(),
        }
      : {}),
    ...(headers ?? {}),
  }

  return new Promise((resolve, reject) => {
    const request = client.request(
      {
        protocol: url.protocol,
        hostname: url.hostname,
        port: url.port ? Number(url.port) : undefined,
        path: `${url.pathname}${url.search}`,
        method,
        headers: requestHeaders,
      },
      (response) => {
        resolve(response)
      },
    )

    let settled = false
    const rejectOnce = (error: Error) => {
      if (settled) {
        return
      }
      settled = true
      reject(error)
    }

    request.on('error', (error) => {
      rejectOnce(error)
    })

    if (signal) {
      const abortError = new Error('Request aborted')
      if (signal.aborted) {
        rejectOnce(abortError)
        request.destroy(abortError)
        return
      }
      const abortHandler = () => {
        rejectOnce(abortError)
        request.destroy(abortError)
      }
      signal.addEventListener('abort', abortHandler, { once: true })
      request.on('close', () => {
        signal.removeEventListener('abort', abortHandler)
      })
    }

    if (body !== undefined) {
      request.write(body)
    }
    request.end()
  })
}

async function readStreamToString(
  stream: NodeJS.ReadableStream,
): Promise<string> {
  const chunks: Uint8Array[] = []
  for await (const chunk of stream) {
    if (typeof chunk === 'string') {
      chunks.push(Buffer.from(chunk))
    } else {
      chunks.push(chunk as Uint8Array)
    }
  }
  return Buffer.concat(chunks).toString('utf8')
}
