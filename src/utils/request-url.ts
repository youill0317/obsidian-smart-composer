import { RequestUrlResponse } from 'obsidian'

const MAX_ERROR_BODY_LENGTH = 500

export class RequestUrlError extends Error {
  readonly status: number

  constructor(message: string, status: number) {
    super(message)
    this.name = 'RequestUrlError'
    this.status = status
  }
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
