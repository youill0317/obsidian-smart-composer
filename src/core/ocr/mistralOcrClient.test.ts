import {
  Notice,
  RequestUrlParam,
  RequestUrlResponse,
  RequestUrlResponsePromise,
  requestUrl,
} from 'obsidian'

import { RequestCancelledError, RequestUrlError } from '../../utils/request-url'

import { MistralOcrClient } from './mistralOcrClient'
import { OcrConfigurationError } from './ocrErrors'
import { MAX_INLINE_PDF_BYTES } from './ocrRequest'

jest.mock('obsidian', () => ({
  Notice: jest.fn(),
  arrayBufferToBase64: jest.fn(() => 'AQID'),
  requestUrl: jest.fn(),
}))

const mockRequestUrl = requestUrl as jest.MockedFunction<typeof requestUrl>

function makeResponse(status: number, text: string): RequestUrlResponse {
  return {
    status,
    headers: {},
    arrayBuffer: new ArrayBuffer(0),
    json: {},
    text,
  }
}

describe('MistralOcrClient', () => {
  beforeEach(() => {
    jest.clearAllMocks()
  })

  it.each([401, 403])(
    'throws OcrConfigurationError with status metadata when inline OCR returns HTTP %i',
    async (status) => {
      mockRequestUrl.mockResolvedValueOnce(
        makeResponse(status, 'Unauthorized API key'),
      )
      const client = new MistralOcrClient({ apiKey: 'bad-key' })

      let caught: unknown
      try {
        await client.process(new ArrayBuffer(16), 'doc.pdf')
      } catch (error) {
        caught = error
      }

      expect(caught).toBeInstanceOf(OcrConfigurationError)
      const configError = caught as OcrConfigurationError
      expect(configError.reason).toBe('authentication-failed')
      expect(configError.status).toBe(status)
      expect(configError.rawError).toBeInstanceOf(RequestUrlError)
      expect((configError.rawError as RequestUrlError).status).toBe(status)
      expect(configError.rawError?.message).toContain(`HTTP ${status}`)
    },
  )

  it('throws OcrConfigurationError when large PDF upload returns HTTP 401', async () => {
    mockRequestUrl.mockResolvedValueOnce(makeResponse(401, 'Invalid token'))
    const client = new MistralOcrClient({ apiKey: 'bad-key' })
    const largePdf = new ArrayBuffer(MAX_INLINE_PDF_BYTES + 1)

    let caught: unknown
    try {
      await client.process(largePdf, 'large.pdf')
    } catch (error) {
      caught = error
    }

    expect(caught).toBeInstanceOf(OcrConfigurationError)
    const configError = caught as OcrConfigurationError
    expect(configError.reason).toBe('authentication-failed')
    expect(configError.status).toBe(401)
    expect(configError.rawError?.message).toContain('Mistral file upload')
  })

  it('throws OcrConfigurationError when signed URL request returns HTTP 403', async () => {
    mockRequestUrl
      .mockResolvedValueOnce(
        makeResponse(200, JSON.stringify({ id: 'file-1' })),
      )
      .mockResolvedValueOnce(makeResponse(403, 'Forbidden'))
      .mockResolvedValueOnce(makeResponse(200, '{}')) // cleanup deleteFile
    const client = new MistralOcrClient({ apiKey: 'revoked-key' })
    const largePdf = new ArrayBuffer(MAX_INLINE_PDF_BYTES + 1)

    let caught: unknown
    try {
      await client.process(largePdf, 'large.pdf')
    } catch (error) {
      caught = error
    }

    expect(caught).toBeInstanceOf(OcrConfigurationError)
    const configError = caught as OcrConfigurationError
    expect(configError.reason).toBe('authentication-failed')
    expect(configError.status).toBe(403)
    expect(configError.rawError?.message).toContain(
      'Mistral signed URL request',
    )
  })

  it('throws RequestUrlError with status for non-auth HTTP failures', async () => {
    mockRequestUrl.mockResolvedValueOnce(
      makeResponse(422, 'Corrupt PDF payload'),
    )
    const client = new MistralOcrClient({ apiKey: 'good-key' })

    let caught: unknown
    try {
      await client.process(new ArrayBuffer(16), 'corrupt.pdf')
    } catch (error) {
      caught = error
    }

    expect(caught).toBeInstanceOf(RequestUrlError)
    expect(caught).not.toBeInstanceOf(OcrConfigurationError)
    expect((caught as RequestUrlError).status).toBe(422)
    expect((caught as RequestUrlError).message).toContain('HTTP 422')
  })

  it('rejects promptly with RequestCancelledError when inline OCR is cancelled mid-flight', async () => {
    mockRequestUrl.mockReturnValueOnce(
      new Promise(() => {}) as unknown as RequestUrlResponsePromise,
    )
    const controller = new AbortController()
    const client = new MistralOcrClient({ apiKey: 'good-key' })

    const pending = client.process(
      new ArrayBuffer(16),
      'slow.pdf',
      undefined,
      controller.signal,
    )
    controller.abort()

    await expect(pending).rejects.toBeInstanceOf(RequestCancelledError)
    expect(Notice).not.toHaveBeenCalled()
  })

  it('cleans up uploaded file on best effort without surfacing Notices when cancelled after upload', async () => {
    const consoleWarnSpy = jest
      .spyOn(console, 'warn')
      .mockImplementation(() => {})
    const controller = new AbortController()
    let resolveOcrCalled!: () => void
    const ocrStarted = new Promise<void>((resolve) => {
      resolveOcrCalled = resolve
    })

    mockRequestUrl
      .mockResolvedValueOnce(
        makeResponse(200, JSON.stringify({ id: 'file-to-clean' })),
      )
      .mockResolvedValueOnce(
        makeResponse(
          200,
          JSON.stringify({ url: 'https://signed.example/doc' }),
        ),
      )
      .mockImplementationOnce(() => {
        resolveOcrCalled()
        return new Promise(() => {}) as unknown as RequestUrlResponsePromise
      })
      .mockRejectedValueOnce(new Error('cleanup network error'))

    const client = new MistralOcrClient({ apiKey: 'good-key' })
    const largePdf = new ArrayBuffer(MAX_INLINE_PDF_BYTES + 1)

    const pending = client.process(
      largePdf,
      'large.pdf',
      undefined,
      controller.signal,
    )

    await ocrStarted
    controller.abort()

    await expect(pending).rejects.toBeInstanceOf(RequestCancelledError)
    // Flush microtasks so fire-and-forget deleteFile settles
    await Promise.resolve()
    await Promise.resolve()

    const deleteCalls = mockRequestUrl.mock.calls
      .map((call) => call[0])
      .filter(
        (req): req is RequestUrlParam =>
          typeof req === 'object' && req.method === 'DELETE',
      )
    expect(deleteCalls).toHaveLength(1)
    expect(deleteCalls[0].url).toContain('/files/file-to-clean')
    expect(Notice).not.toHaveBeenCalled()
    consoleWarnSpy.mockRestore()
  })
})
