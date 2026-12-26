import { HttpRequestError, getJson, postJson } from './httpTransport'

describe('httpTransport', () => {
  it('getJson returns parsed JSON and forwards headers and signal', async () => {
    const controller = new AbortController()
    const fetchFn = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ inputTokenLimit: 128000 }),
    })

    const result = await getJson<{ inputTokenLimit: number }>(
      'https://example.com/v1/models/test',
      {
        headers: { 'x-goog-api-key': 'k' },
        signal: controller.signal,
        fetchFn: fetchFn as unknown as typeof fetch,
      },
    )

    expect(fetchFn).toHaveBeenCalledWith('https://example.com/v1/models/test', {
      method: 'GET',
      headers: { 'x-goog-api-key': 'k' },
      signal: controller.signal,
    })
    expect(result).toEqual({ inputTokenLimit: 128000 })
  })

  it('getJson throws HttpRequestError with status and body on non-2xx response', async () => {
    const fetchFn = jest.fn().mockResolvedValue({
      ok: false,
      status: 404,
      text: async () => '{"error":{"message":"Not found"}}',
      headers: new Headers({ 'x-request-id': 'req-404' }),
    })

    await expect(
      getJson('https://example.com/v1/models/missing', {
        fetchFn: fetchFn as unknown as typeof fetch,
      }),
    ).rejects.toMatchObject({
      name: 'HttpRequestError',
      status: 404,
      body: '{"error":{"message":"Not found"}}',
      requestId: 'req-404',
      message: 'Request failed: 404 {"error":{"message":"Not found"}}',
    })
  })

  it('postJson throws HttpRequestError with status and body on non-2xx response', async () => {
    const fetchFn = jest.fn().mockResolvedValue({
      ok: false,
      status: 429,
      text: async () => '{"error":{"message":"Rate limited"}}',
      headers: new Headers({ 'x-request-id': 'req-429' }),
    })

    const promise = postJson(
      'https://example.com/v1/embed',
      { input: 'hello' },
      { fetchFn: fetchFn as unknown as typeof fetch },
    )

    await expect(promise).rejects.toBeInstanceOf(HttpRequestError)
    await expect(promise).rejects.toMatchObject({
      status: 429,
      body: '{"error":{"message":"Rate limited"}}',
      requestId: 'req-429',
      message: 'Request failed: 429 {"error":{"message":"Rate limited"}}',
    })
  })
})
