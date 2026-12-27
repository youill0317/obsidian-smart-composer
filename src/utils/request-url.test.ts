import { RequestUrlResponse, requestUrl } from 'obsidian'

import {
  isOkResponse,
  requestJsonWithTimeout,
  requestUrlWithTimeout,
} from './request-url'

const mockRequestUrl = requestUrl as jest.Mock

function createMockResponse(
  overrides: Partial<RequestUrlResponse>,
): RequestUrlResponse {
  return {
    status: 200,
    headers: {},
    arrayBuffer: new ArrayBuffer(0),
    json: undefined,
    text: '',
    ...overrides,
  }
}

describe('request-url helpers', () => {
  beforeEach(() => {
    jest.clearAllMocks()
  })

  describe('isOkResponse', () => {
    it.each([200, 201, 204, 299])('returns true for %i status', (status) => {
      expect(isOkResponse(createMockResponse({ status }))).toBe(true)
    })

    it.each([199, 300, 400, 401, 404, 500])(
      'returns false for %i status',
      (status) => {
        expect(isOkResponse(createMockResponse({ status }))).toBe(false)
      },
    )
  })

  describe('requestUrlWithTimeout', () => {
    it('enforces throw: false and clears the timer on success', async () => {
      jest.useFakeTimers()
      try {
        const expected = createMockResponse({ status: 200, text: 'ok' })
        mockRequestUrl.mockResolvedValueOnce(expected)

        const response = await requestUrlWithTimeout(
          'Test request',
          {
            url: 'https://example.com/api',
            method: 'GET',
            headers: { Accept: 'application/json' },
          },
          5000,
        )

        expect(response).toBe(expected)
        expect(mockRequestUrl).toHaveBeenCalledWith({
          url: 'https://example.com/api',
          method: 'GET',
          headers: { Accept: 'application/json' },
          throw: false,
        })
        expect(jest.getTimerCount()).toBe(0)
      } finally {
        jest.useRealTimers()
      }
    })

    it('rejects with formatted timeout error and clears the timer', async () => {
      jest.useFakeTimers()
      try {
        mockRequestUrl.mockReturnValueOnce(new Promise(() => {}))

        const pending = requestUrlWithTimeout(
          'Mistral OCR request',
          { url: 'https://api.mistral.ai/v1/ocr', method: 'POST' },
          5400,
        )

        jest.advanceTimersByTime(5400)

        await expect(pending).rejects.toThrow(
          'Mistral OCR request timed out after 5 seconds.',
        )
        expect(jest.getTimerCount()).toBe(0)
      } finally {
        jest.useRealTimers()
      }
    })

    it('suppresses late rejection from requestUrl after timeout wins', async () => {
      jest.useFakeTimers()
      const unhandledRejections: unknown[] = []
      const onUnhandledRejection = (reason: unknown) => {
        unhandledRejections.push(reason)
      }
      process.on('unhandledRejection', onUnhandledRejection)

      try {
        let rejectRequest: ((error: Error) => void) | undefined
        mockRequestUrl.mockReturnValueOnce(
          new Promise<RequestUrlResponse>((_, reject) => {
            rejectRequest = reject
          }),
        )

        const pending = requestUrlWithTimeout(
          'Slow request',
          { url: 'https://example.com/slow', method: 'GET' },
          3000,
        )

        jest.advanceTimersByTime(3000)

        await expect(pending).rejects.toThrow(
          'Slow request timed out after 3 seconds.',
        )

        rejectRequest?.(new Error('network reset after timeout'))
        await Promise.resolve()
        await Promise.resolve()

        expect(unhandledRejections).toEqual([])
      } finally {
        process.off('unhandledRejection', onUnhandledRejection)
        jest.useRealTimers()
      }
    })

    it('propagates requestUrl rejection before timeout and clears the timer', async () => {
      jest.useFakeTimers()
      try {
        mockRequestUrl.mockRejectedValueOnce(new Error('ECONNREFUSED'))

        await expect(
          requestUrlWithTimeout(
            'Failing request',
            { url: 'https://example.com/fail', method: 'GET' },
            5000,
          ),
        ).rejects.toThrow('ECONNREFUSED')
        expect(jest.getTimerCount()).toBe(0)
      } finally {
        jest.useRealTimers()
      }
    })

    it('rejects immediately with AbortError when signal is already aborted', async () => {
      const controller = new AbortController()
      controller.abort()

      await expect(
        requestUrlWithTimeout(
          'Mistral OCR request',
          { url: 'https://api.mistral.ai/v1/ocr', method: 'POST' },
          5000,
          controller.signal,
        ),
      ).rejects.toMatchObject({ name: 'AbortError' })

      expect(mockRequestUrl).not.toHaveBeenCalled()
    })

    it('rejects immediately on mid-flight abort, detaches listener, clears timer, and suppresses late rejections', async () => {
      jest.useFakeTimers()
      const unhandledRejections: unknown[] = []
      const onUnhandledRejection = (reason: unknown) => {
        unhandledRejections.push(reason)
      }
      process.on('unhandledRejection', onUnhandledRejection)

      try {
        let rejectRequest: ((error: Error) => void) | undefined
        mockRequestUrl.mockReturnValueOnce(
          new Promise<RequestUrlResponse>((_, reject) => {
            rejectRequest = reject
          }),
        )

        const controller = new AbortController()
        const removeListenerSpy = jest.spyOn(
          controller.signal,
          'removeEventListener',
        )

        const pending = requestUrlWithTimeout(
          'Mistral OCR request',
          { url: 'https://api.mistral.ai/v1/ocr', method: 'POST' },
          10000,
          controller.signal,
        )

        controller.abort()

        await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
        expect(jest.getTimerCount()).toBe(0)
        expect(removeListenerSpy).toHaveBeenCalledWith(
          'abort',
          expect.any(Function),
        )

        rejectRequest?.(new Error('late network failure after abort'))
        await Promise.resolve()
        await Promise.resolve()

        expect(unhandledRejections).toEqual([])
      } finally {
        process.off('unhandledRejection', onUnhandledRejection)
        jest.useRealTimers()
      }
    })

    it('detaches the abort listener after a successful response', async () => {
      const expected = createMockResponse({ status: 200, text: 'ok' })
      mockRequestUrl.mockResolvedValueOnce(expected)
      const controller = new AbortController()
      const removeListenerSpy = jest.spyOn(
        controller.signal,
        'removeEventListener',
      )

      const response = await requestUrlWithTimeout(
        'Test request',
        { url: 'https://example.com/api', method: 'GET' },
        5000,
        controller.signal,
      )

      expect(response).toBe(expected)
      expect(removeListenerSpy).toHaveBeenCalledWith(
        'abort',
        expect.any(Function),
      )
    })
  })

  describe('requestJsonWithTimeout', () => {
    it('parses non-empty response.text as JSON', async () => {
      mockRequestUrl.mockResolvedValueOnce(
        createMockResponse({
          status: 200,
          text: JSON.stringify({ id: 'file-123', pages: [1, 2] }),
        }),
      )

      const result = await requestJsonWithTimeout<{
        id: string
        pages: number[]
      }>(
        'Mistral file upload',
        { url: 'https://api.mistral.ai/v1/files', method: 'POST' },
        10000,
      )

      expect(result).toEqual({ id: 'file-123', pages: [1, 2] })
    })

    it('falls back to response.json when response.text is empty', async () => {
      mockRequestUrl.mockResolvedValueOnce(
        createMockResponse({
          status: 200,
          text: '',
          json: { models: [{ name: 'llama3.2' }] },
        }),
      )

      const result = await requestJsonWithTimeout<{
        models: { name: string }[]
      }>(
        'Ollama model discovery',
        { url: 'http://127.0.0.1:11434/api/tags', method: 'GET' },
        5000,
      )

      expect(result).toEqual({ models: [{ name: 'llama3.2' }] })
    })

    it('throws createRequestError on non-2xx responses', async () => {
      mockRequestUrl.mockResolvedValueOnce(
        createMockResponse({
          status: 401,
          text: 'Invalid API key',
        }),
      )

      await expect(
        requestJsonWithTimeout(
          'Mistral OCR request',
          { url: 'https://api.mistral.ai/v1/ocr', method: 'POST' },
          5000,
        ),
      ).rejects.toThrow(
        'Mistral OCR request failed (HTTP 401): Invalid API key',
      )
    })

    it('throws an invalid JSON error when response.text is malformed JSON', async () => {
      mockRequestUrl.mockResolvedValueOnce(
        createMockResponse({
          status: 200,
          text: 'not-json{',
        }),
      )

      await expect(
        requestJsonWithTimeout(
          'Mistral OCR request',
          { url: 'https://api.mistral.ai/v1/ocr', method: 'POST' },
          5000,
        ),
      ).rejects.toThrow(
        'Mistral OCR request returned an invalid JSON response.',
      )
    })

    it('throws an invalid JSON error when response.json getter throws', async () => {
      const response = createMockResponse({ status: 200, text: '' })
      Object.defineProperty(response, 'json', {
        get() {
          throw new SyntaxError('Unexpected end of JSON input')
        },
      })
      mockRequestUrl.mockResolvedValueOnce(response)

      await expect(
        requestJsonWithTimeout(
          'Test JSON request',
          { url: 'https://example.com/json', method: 'GET' },
          5000,
        ),
      ).rejects.toThrow('Test JSON request returned an invalid JSON response.')
    })

    it('rejects with formatted timeout error when request exceeds timeout', async () => {
      jest.useFakeTimers()
      try {
        mockRequestUrl.mockReturnValueOnce(new Promise(() => {}))

        const pending = requestJsonWithTimeout(
          'Test discovery',
          { url: 'http://127.0.0.1:11434/api/tags', method: 'GET' },
          5000,
        )

        jest.advanceTimersByTime(5000)

        await expect(pending).rejects.toThrow(
          'Test discovery timed out after 5 seconds.',
        )
        expect(jest.getTimerCount()).toBe(0)
      } finally {
        jest.useRealTimers()
      }
    })
  })
})
