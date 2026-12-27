import { RequestUrlParam, RequestUrlResponse, requestUrl } from 'obsidian'

const MAX_ERROR_BODY_LENGTH = 500

export class RequestUrlError extends Error {
  readonly status: number

  constructor(message: string, status: number) {
    super(message)
    this.name = 'RequestUrlError'
    this.status = status
  }
}

export class RequestCancelledError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'RequestCancelledError'
  }
}

export type RequestUrlTimeoutOptions = {
  signal?: AbortSignal
}

export function isOkResponse(response: RequestUrlResponse): boolean {
  return response.status >= 200 && response.status < 300
}

/** The error of a failed requestUrl call, with the start of the response. */
export function createRequestError(
  action: string,
  response: RequestUrlResponse,
): RequestUrlError {
  let body = ''
  try {
    body = response.text
  } catch {
    // The body is not text.
  }
  const detail = body.trim().slice(0, MAX_ERROR_BODY_LENGTH)
  return new RequestUrlError(
    `${action} failed (HTTP ${response.status})${detail ? `: ${detail}` : ''}`,
    response.status,
  )
}

/**
 * Wraps Obsidian's requestUrl with a timeout, optional AbortSignal, and
 * `throw: false`. requestUrl cannot abort underlying sockets, so this only
 * stops waiting and suppresses late rejections if the underlying request
 * settles after timing out or being cancelled.
 */
export async function requestUrlWithTimeout(
  action: string,
  params: Omit<RequestUrlParam, 'throw'>,
  timeoutMs: number,
  options?: RequestUrlTimeoutOptions,
): Promise<RequestUrlResponse> {
  const signal = options?.signal
  if (signal?.aborted) {
    throw new RequestCancelledError(`${action} was cancelled.`)
  }

  let timer: ReturnType<typeof setTimeout> | undefined
  let onAbort: (() => void) | undefined
  const requestPromise = requestUrl({ ...params, throw: false })
  // Prevent unhandled rejection if requestUrl rejects after timeout or cancel wins.
  void requestPromise.catch(() => undefined)

  const timeoutPromise = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(
        new Error(
          `${action} timed out after ${Math.round(timeoutMs / 1000)} seconds.`,
        ),
      )
    }, timeoutMs)
  })

  const racers: Promise<RequestUrlResponse>[] = [requestPromise, timeoutPromise]
  if (signal) {
    racers.push(
      new Promise<never>((_, reject) => {
        onAbort = () => {
          reject(new RequestCancelledError(`${action} was cancelled.`))
        }
        signal.addEventListener('abort', onAbort, { once: true })
      }),
    )
  }

  try {
    return await Promise.race(racers)
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer)
    }
    if (signal && onAbort) {
      signal.removeEventListener('abort', onAbort)
    }
  }
}

export async function requestJsonWithTimeout<T>(
  action: string,
  params: Omit<RequestUrlParam, 'throw'>,
  timeoutMs: number,
  options?: RequestUrlTimeoutOptions,
): Promise<T> {
  const response = await requestUrlWithTimeout(
    action,
    params,
    timeoutMs,
    options,
  )

  if (!isOkResponse(response)) {
    throw createRequestError(action, response)
  }

  try {
    if (typeof response.text === 'string' && response.text.length > 0) {
      return JSON.parse(response.text) as T
    }
    return response.json as T
  } catch {
    throw new Error(`${action} returned an invalid JSON response.`)
  }
}

export type MultipartField = { name: string; value: string }
export type MultipartFile = {
  name: string
  fileName: string
  contentType: string
  data: ArrayBuffer
}

function sanitizeHeaderValue(value: string): string {
  return value.replace(/[\r\n]/g, ' ').replace(/"/g, '%22')
}

/**
 * Builds a multipart/form-data body as an ArrayBuffer, so it can be sent with
 * Obsidian's requestUrl (which does not accept FormData).
 */
export function buildMultipartBody(
  boundary: string,
  fields: MultipartField[],
  file: MultipartFile,
): ArrayBuffer {
  const encoder = new TextEncoder()
  const parts: Uint8Array[] = []
  for (const field of fields) {
    parts.push(
      encoder.encode(
        `--${boundary}\r\n` +
          `Content-Disposition: form-data; name="${sanitizeHeaderValue(field.name)}"\r\n\r\n` +
          `${field.value}\r\n`,
      ),
    )
  }
  parts.push(
    encoder.encode(
      `--${boundary}\r\n` +
        `Content-Disposition: form-data; name="${sanitizeHeaderValue(file.name)}"; filename="${sanitizeHeaderValue(file.fileName)}"\r\n` +
        `Content-Type: ${file.contentType}\r\n\r\n`,
    ),
  )
  parts.push(new Uint8Array(file.data))
  parts.push(encoder.encode(`\r\n--${boundary}--\r\n`))

  const total = parts.reduce((sum, part) => sum + part.byteLength, 0)
  const body = new Uint8Array(total)
  let offset = 0
  for (const part of parts) {
    body.set(part, offset)
    offset += part.byteLength
  }
  return body.buffer
}
