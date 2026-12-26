import {
  Notice,
  RequestUrlParam,
  RequestUrlResponse,
  requestUrl,
} from 'obsidian'

import { MistralOcrClient } from './mistralOcrClient'
import { MAX_INLINE_PDF_BYTES } from './ocrRequest'

type Deferred<T> = {
  promise: Promise<T>
  resolve: (value: T) => void
  reject: (reason?: unknown) => void
}

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function jsonResponse(status: number, body: unknown): RequestUrlResponse {
  return {
    status,
    headers: {},
    arrayBuffer: new ArrayBuffer(0),
    json: body,
    text: JSON.stringify(body),
  }
}

function createLargePdfBuffer(): ArrayBuffer {
  return new ArrayBuffer(MAX_INLINE_PDF_BYTES + 1)
}

describe('MistralOcrClient', () => {
  beforeEach(() => {
    jest.clearAllMocks()
  })

  afterEach(() => {
    jest.restoreAllMocks()
  })

  it('awaits deleteFile before resolving process on the upload path', async () => {
    const deleteDeferred = createDeferred<RequestUrlResponse>()
    const ocrResult = { pages: [{ index: 0, markdown: 'Page 1', images: [] }] }

    ;(requestUrl as jest.Mock).mockImplementation((params: RequestUrlParam) => {
      if (params.method === 'POST' && params.url.endsWith('/files')) {
        return Promise.resolve(jsonResponse(200, { id: 'file-123' }))
      }
      if (
        params.method === 'GET' &&
        params.url.includes('/files/file-123/url')
      ) {
        return Promise.resolve(
          jsonResponse(200, { url: 'https://signed.example/file-123' }),
        )
      }
      if (params.method === 'POST' && params.url.endsWith('/ocr')) {
        return Promise.resolve(jsonResponse(200, ocrResult))
      }
      if (
        params.method === 'DELETE' &&
        params.url.endsWith('/files/file-123')
      ) {
        return deleteDeferred.promise
      }
      throw new Error(
        `Unexpected request: ${params.method ?? 'UNKNOWN'} ${params.url}`,
      )
    })

    const client = new MistralOcrClient({ apiKey: 'test-key' })
    let settled = false
    const processPromise = client
      .process(createLargePdfBuffer(), 'large.pdf')
      .then((res) => {
        settled = true
        return res
      })

    await new Promise((resolve) => setImmediate(resolve))

    // process must wait for DELETE confirmation before resolving
    expect(settled).toBe(false)
    expect(requestUrl).toHaveBeenCalledWith(
      expect.objectContaining({
        method: 'DELETE',
        url: 'https://api.mistral.ai/v1/files/file-123',
      }),
    )

    deleteDeferred.resolve(jsonResponse(200, { deleted: true }))
    const result = await processPromise

    expect(settled).toBe(true)
    expect(result).toEqual(ocrResult)
    expect(Notice).not.toHaveBeenCalled()
  })

  it('logs a warning and shows leftover notice before resolving when deleteFile fails', async () => {
    const deleteDeferred = createDeferred<RequestUrlResponse>()
    const ocrResult = { pages: [{ index: 0, markdown: 'Page 1', images: [] }] }
    const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {})

    ;(requestUrl as jest.Mock).mockImplementation((params: RequestUrlParam) => {
      if (params.method === 'POST' && params.url.endsWith('/files')) {
        return Promise.resolve(jsonResponse(200, { id: 'file-err' }))
      }
      if (
        params.method === 'GET' &&
        params.url.includes('/files/file-err/url')
      ) {
        return Promise.resolve(
          jsonResponse(200, { url: 'https://signed.example/file-err' }),
        )
      }
      if (params.method === 'POST' && params.url.endsWith('/ocr')) {
        return Promise.resolve(jsonResponse(200, ocrResult))
      }
      if (
        params.method === 'DELETE' &&
        params.url.endsWith('/files/file-err')
      ) {
        return deleteDeferred.promise
      }
      throw new Error(
        `Unexpected request: ${params.method ?? 'UNKNOWN'} ${params.url}`,
      )
    })

    const client = new MistralOcrClient({ apiKey: 'test-key' })
    const processPromise = client.process(createLargePdfBuffer(), 'large.pdf')

    await new Promise((resolve) => setImmediate(resolve))
    deleteDeferred.reject(new Error('network error'))

    const result = await processPromise
    expect(result).toEqual(ocrResult)
    expect(warnSpy).toHaveBeenCalledWith(
      'Failed to delete uploaded file from Mistral',
      expect.any(Error),
    )
    expect(Notice).toHaveBeenCalledWith(
      'Failed to delete the uploaded PDF (file-err) from Mistral.',
    )
  })

  it('preserves synchronous error-path cleanup and combined error message when runOcr fails', async () => {
    const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {})

    ;(requestUrl as jest.Mock).mockImplementation((params: RequestUrlParam) => {
      if (params.method === 'POST' && params.url.endsWith('/files')) {
        return Promise.resolve(jsonResponse(200, { id: 'file-fail' }))
      }
      if (
        params.method === 'GET' &&
        params.url.includes('/files/file-fail/url')
      ) {
        return Promise.resolve(
          jsonResponse(200, { url: 'https://signed.example/file-fail' }),
        )
      }
      if (params.method === 'POST' && params.url.endsWith('/ocr')) {
        return Promise.resolve(jsonResponse(500, { message: 'OCR boom' }))
      }
      if (
        params.method === 'DELETE' &&
        params.url.endsWith('/files/file-fail')
      ) {
        return Promise.resolve(jsonResponse(500, { message: 'Delete boom' }))
      }
      throw new Error(
        `Unexpected request: ${params.method ?? 'UNKNOWN'} ${params.url}`,
      )
    })

    const client = new MistralOcrClient({ apiKey: 'test-key' })
    await expect(
      client.process(createLargePdfBuffer(), 'large.pdf'),
    ).rejects.toThrow(
      /Failed to delete the uploaded PDF \(file-fail\) from Mistral\./,
    )

    expect(warnSpy).toHaveBeenCalled()
    expect(Notice).not.toHaveBeenCalled()
  })
})
