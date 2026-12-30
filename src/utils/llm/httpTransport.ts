/*
 * Codex endpoints block direct fetch with CORS, so we use Node's http/https on
 * desktop. Obsidian's requestUrl can bypass CORS but does not support streaming
 * today; Codex requires stream: true, so a non-streaming fallback needs more
 * work and is not worth it for now. Mobile has no Node APIs, so Node modules are
 * loaded at runtime only when running on desktop.
 */
import type { IncomingMessage } from 'http'

import { Platform } from 'obsidian'

import { createAbortError } from '../common/abort'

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
}

export async function getJson<T>(
  endpoint: string,
  options: RequestOptions = {},
): Promise<T> {
  return requestJson<T>('GET', endpoint, options)
}

export async function postJson<T>(
  endpoint: string,
  body: unknown,
  options: RequestOptions = {},
): Promise<T> {
  return requestJson<T>('POST', endpoint, options, JSON.stringify(body))
}

export async function postStream(
  endpoint: string,
  body: unknown,
  options: RequestOptions = {},
): Promise<StreamSource> {
  const { headers, signal, fetchFn } = options
  const payload = JSON.stringify(body)

  if (fetchFn) {
    const response = await fetchFn(endpoint, {
      method: 'POST',
      headers: buildJsonPostHeaders(headers),
      body: payload,
      signal,
    })

    if (!response.ok || !response.body) {
      throw await createFetchHttpError(response)
    }

    return response.body
  }

  const response = await nodeRequest('POST', endpoint, payload, headers, signal)
  if (!isOkStatus(response.statusCode ?? 0)) {
    const responseBody = await readStreamToString(response)
    throw createNodeHttpError(response, responseBody)
  }

  return response
}

async function requestJson<T>(
  method: 'GET' | 'POST',
  endpoint: string,
  options: RequestOptions = {},
  payload?: string,
): Promise<T> {
  const { headers, signal, fetchFn } = options

  if (fetchFn) {
    const init: RequestInit =
      method === 'POST'
        ? {
            method,
            headers: buildJsonPostHeaders(headers),
            body: payload,
            signal,
          }
        : {
            method,
            headers,
            signal,
          }
    const response = await fetchFn(endpoint, init)

    if (!response.ok) {
      throw await createFetchHttpError(response)
    }

    return (await response.json()) as T
  }

  const response = await nodeRequest(method, endpoint, payload, headers, signal)
  const responseBody = await readStreamToString(response)
  if (!isOkStatus(response.statusCode ?? 0)) {
    throw createNodeHttpError(response, responseBody)
  }

  return JSON.parse(responseBody) as T
}

function buildJsonPostHeaders(
  headers?: Record<string, string>,
): Record<string, string> {
  return {
    'Content-Type': 'application/json',
    ...(headers ?? {}),
  }
}

function isOkStatus(status: number): boolean {
  return status >= 200 && status < 300
}

async function createFetchHttpError(
  response: Response,
): Promise<HttpRequestError> {
  return new HttpRequestError(
    response.status,
    await response.text().catch(() => ''),
    response.headers?.get?.('x-request-id') ?? undefined,
  )
}

function createNodeHttpError(
  response: IncomingMessage,
  responseBody: string,
): HttpRequestError {
  const status = response.statusCode ?? 0
  const requestId = response.headers['x-request-id']
  return new HttpRequestError(
    status,
    responseBody,
    typeof requestId === 'string' ? requestId : undefined,
  )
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

  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const http = require('http') as typeof import('http')
  // eslint-disable-next-line @typescript-eslint/no-require-imports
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
      const abortError = createAbortError('Request aborted')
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
      chunks.push(chunk)
    }
  }
  return Buffer.concat(chunks).toString('utf8')
}
