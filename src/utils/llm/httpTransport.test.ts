import {
  HttpRequestError,
  getJson,
  postJson,
  postStream,
} from './httpTransport'

function createStream(text = 'data: {}\n\n'): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder()
  return new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encoder.encode(text))
      controller.close()
    },
  })
}

describe('httpTransport', () => {
  afterEach(() => {
    jest.restoreAllMocks()
    jest.useRealTimers()
  })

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

  it('postStream defaults to zero retries when maxRetries is omitted', async () => {
    const fetchFn = jest.fn().mockResolvedValue({
      ok: false,
      status: 503,
      text: async () => 'Service unavailable',
      headers: new Headers(),
    })

    await expect(
      postStream(
        'https://example.com/v1/messages',
        { stream: true },
        { fetchFn: fetchFn as unknown as typeof fetch },
      ),
    ).rejects.toMatchObject({
      name: 'HttpRequestError',
      status: 503,
    })
    expect(fetchFn).toHaveBeenCalledTimes(1)
  })

  it('postStream retries transient connection errors, 429, and 5xx up to maxRetries', async () => {
    jest.useFakeTimers()
    const stream = createStream()
    const cancelSpy = jest.fn().mockResolvedValue(undefined)
    const fetchFn = jest
      .fn()
      .mockRejectedValueOnce(new TypeError('network reset'))
      .mockResolvedValueOnce({
        ok: false,
        status: 429,
        body: { cancel: cancelSpy },
        headers: new Headers({ 'retry-after-ms': '150' }),
        text: async () => 'rate limited',
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        body: stream,
      })

    const promise = postStream(
      'https://example.com/v1/messages',
      { stream: true },
      {
        fetchFn: fetchFn as unknown as typeof fetch,
        maxRetries: 2,
      },
    )

    await jest.advanceTimersByTimeAsync(1000)
    const result = await promise

    expect(result).toBe(stream)
    expect(fetchFn).toHaveBeenCalledTimes(3)
    expect(cancelSpy).toHaveBeenCalledTimes(1)
  })

  it('postStream honors x-should-retry header overrides and retry-after seconds', async () => {
    jest.useFakeTimers()
    const stream = createStream()

    // x-should-retry: false prevents retry even on 503
    const noRetryFetch = jest.fn().mockResolvedValue({
      ok: false,
      status: 503,
      headers: new Headers({ 'x-should-retry': 'false' }),
      text: async () => 'do not retry',
    })
    await expect(
      postStream(
        'https://example.com/v1/messages',
        { stream: true },
        {
          fetchFn: noRetryFetch as unknown as typeof fetch,
          maxRetries: 2,
        },
      ),
    ).rejects.toMatchObject({ status: 503 })
    expect(noRetryFetch).toHaveBeenCalledTimes(1)

    // x-should-retry: true forces retry even on 400 with retry-after seconds
    const forceRetryFetch = jest
      .fn()
      .mockResolvedValueOnce({
        ok: false,
        status: 400,
        headers: new Headers({
          'x-should-retry': 'true',
          'retry-after': '0.5',
        }),
        text: async () => 'transient',
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        body: stream,
      })

    const pending = postStream(
      'https://example.com/v1/messages',
      { stream: true },
      {
        fetchFn: forceRetryFetch as unknown as typeof fetch,
        maxRetries: 1,
      },
    )
    await jest.advanceTimersByTimeAsync(500)
    await expect(pending).resolves.toBe(stream)
    expect(forceRetryFetch).toHaveBeenCalledTimes(2)
  })

  it('postStream does not retry AbortError and aborts during backoff sleep', async () => {
    jest.useFakeTimers()
    const abortErr = new Error('The operation was aborted')
    abortErr.name = 'AbortError'

    const abortFetch = jest.fn().mockRejectedValue(abortErr)
    await expect(
      postStream(
        'https://example.com/v1/messages',
        { stream: true },
        {
          fetchFn: abortFetch as unknown as typeof fetch,
          maxRetries: 2,
        },
      ),
    ).rejects.toThrow('The operation was aborted')
    expect(abortFetch).toHaveBeenCalledTimes(1)

    const controller = new AbortController()
    const backoffFetch = jest.fn().mockResolvedValue({
      ok: false,
      status: 502,
      headers: new Headers({ 'retry-after': '10' }),
      text: async () => 'bad gateway',
    })
    const pending = postStream(
      'https://example.com/v1/messages',
      { stream: true },
      {
        fetchFn: backoffFetch as unknown as typeof fetch,
        signal: controller.signal,
        maxRetries: 2,
      },
    ).catch((error: unknown) => error)

    await jest.advanceTimersByTimeAsync(50)
    controller.abort()
    const err = await pending

    expect(backoffFetch).toHaveBeenCalledTimes(1)
    expect(err).toBeInstanceOf(Error)
  })
})
