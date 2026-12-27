import { RequestUrlResponse, requestUrl } from 'obsidian'

import { RequestUrlError } from '../../utils/request-url'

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

  it('aborts inline OCR immediately without calling requestUrl when signal is already aborted', async () => {
    const controller = new AbortController()
    controller.abort()
    const client = new MistralOcrClient({ apiKey: 'good-key' })

    await expect(
      client.process(
        new ArrayBuffer(16),
        'doc.pdf',
        undefined,
        controller.signal,
      ),
    ).rejects.toMatchObject({ name: 'AbortError' })

    expect(mockRequestUrl).not.toHaveBeenCalled()
  })

  it('cleans up uploaded remote file without aborted signal when cancelled after uploadFile succeeds', async () => {
    const controller = new AbortController()
    mockRequestUrl
      .mockResolvedValueOnce(
        makeResponse(200, JSON.stringify({ id: 'uploaded-file-42' })),
      )
      .mockImplementationOnce(
        () =>
          new Promise<RequestUrlResponse>(() => {
            // Hang signed URL request until aborted
            controller.abort()
          }) as unknown as ReturnType<typeof requestUrl>,
      )
      .mockResolvedValueOnce(makeResponse(200, '{}')) // DELETE cleanup

    const client = new MistralOcrClient({ apiKey: 'good-key' })
    const largePdf = new ArrayBuffer(MAX_INLINE_PDF_BYTES + 1)

    await expect(
      client.process(largePdf, 'large.pdf', undefined, controller.signal),
    ).rejects.toMatchObject({ name: 'AbortError' })

    expect(mockRequestUrl).toHaveBeenCalledTimes(3)
    expect(mockRequestUrl.mock.calls[2][0]).toMatchObject({
      url: 'https://api.mistral.ai/v1/files/uploaded-file-42',
      method: 'DELETE',
    })
  })
})
