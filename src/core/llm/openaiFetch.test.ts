import OpenAI from 'openai'

import { fetchWithOpenAIError } from './openaiFetch'

describe('fetchWithOpenAIError', () => {
  const originalFetch = global.fetch

  afterEach(() => {
    global.fetch = originalFetch
  })

  it('returns the response directly when response.ok is true', async () => {
    const okResponse = new Response('{"ok":true}', {
      status: 200,
      headers: { 'content-type': 'application/json' },
    })
    global.fetch = jest.fn().mockResolvedValue(okResponse) as typeof fetch

    const result = await fetchWithOpenAIError('https://api.example/v1/test', {
      method: 'POST',
    })

    expect(result).toBe(okResponse)
    expect(global.fetch).toHaveBeenCalledWith('https://api.example/v1/test', {
      method: 'POST',
    })
  })

  it('maps non-OK responses to OpenAI.APIError with status, text body, and headers', async () => {
    const headers = new Headers({
      'x-request-id': 'req-123',
      'content-type': 'text/plain',
    })
    const errorResponse = new Response('Invalid API key', {
      status: 401,
      headers,
    })
    global.fetch = jest.fn().mockResolvedValue(errorResponse) as typeof fetch

    let caught: unknown
    try {
      await fetchWithOpenAIError('https://api.example/v1/responses')
    } catch (error) {
      caught = error
    }

    expect(caught).toBeInstanceOf(OpenAI.APIError)
    expect(caught).toBeInstanceOf(OpenAI.AuthenticationError)
    const apiError = caught as InstanceType<typeof OpenAI.APIError>
    expect(apiError.status).toBe(401)
    expect(apiError.message).toContain('Invalid API key')
    expect(apiError.headers?.get('x-request-id')).toBe('req-123')
  })
})
