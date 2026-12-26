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
})
