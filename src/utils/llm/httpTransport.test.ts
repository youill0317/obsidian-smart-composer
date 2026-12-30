import * as http from 'http'
import type { AddressInfo } from 'net'

import {
  HttpRequestError,
  getJson,
  postJson,
  postStream,
} from './httpTransport'

async function readNodeStream(stream: NodeJS.ReadableStream): Promise<string> {
  const chunks: Buffer[] = []
  for await (const chunk of stream) {
    chunks.push(
      typeof chunk === 'string' ? Buffer.from(chunk) : Buffer.from(chunk),
    )
  }
  return Buffer.concat(chunks).toString('utf8')
}

async function withTestServer(
  handler: http.RequestListener,
  run: (baseUrl: string) => Promise<void>,
): Promise<void> {
  const server = http.createServer(handler)
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve())
  })
  const address = server.address() as AddressInfo
  const baseUrl = `http://127.0.0.1:${address.port}`
  try {
    await run(baseUrl)
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((err) => {
        if (err) {
          reject(err)
          return
        }
        resolve()
      })
    })
  }
}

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

  it('postJson merges Content-Type header, stringifies body, and returns parsed JSON', async () => {
    const controller = new AbortController()
    const fetchFn = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ ok: true }),
    })

    const result = await postJson<{ ok: boolean }>(
      'https://example.com/v1/embed',
      { input: 'hello' },
      {
        headers: { Authorization: 'Bearer token' },
        signal: controller.signal,
        fetchFn: fetchFn as unknown as typeof fetch,
      },
    )

    expect(fetchFn).toHaveBeenCalledWith('https://example.com/v1/embed', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer token',
      },
      body: '{"input":"hello"}',
      signal: controller.signal,
    })
    expect(result).toEqual({ ok: true })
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

  it('postStream returns response.body and forwards JSON headers and signal', async () => {
    const controller = new AbortController()
    const mockBody = new ReadableStream<Uint8Array>({
      start(streamController) {
        streamController.enqueue(new TextEncoder().encode('data: ok\n\n'))
        streamController.close()
      },
    })
    const fetchFn = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      body: mockBody,
    })

    const stream = await postStream(
      'https://example.com/v1/stream',
      { stream: true },
      {
        headers: { 'x-api-key': 'secret' },
        signal: controller.signal,
        fetchFn: fetchFn as unknown as typeof fetch,
      },
    )

    expect(fetchFn).toHaveBeenCalledWith('https://example.com/v1/stream', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': 'secret',
      },
      body: '{"stream":true}',
      signal: controller.signal,
    })
    expect(stream).toBe(mockBody)
  })

  it('postStream throws HttpRequestError on non-2xx response', async () => {
    const fetchFn = jest.fn().mockResolvedValue({
      ok: false,
      status: 500,
      body: null,
      text: async () =>
        '{"error":{"code":"server_error","param":"model","message":"Boom"}}',
      headers: new Headers({ 'x-request-id': 'req-500' }),
    })

    const promise = postStream(
      'https://example.com/v1/stream',
      { stream: true },
      { fetchFn: fetchFn as unknown as typeof fetch },
    )

    await expect(promise).rejects.toBeInstanceOf(HttpRequestError)
    await expect(promise).rejects.toMatchObject({
      status: 500,
      body: '{"error":{"code":"server_error","param":"model","message":"Boom"}}',
      requestId: 'req-500',
      code: 'server_error',
      param: 'model',
    })
  })

  it('postStream throws HttpRequestError when response.body is missing', async () => {
    const fetchFn = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      body: null,
      text: async () => 'empty stream body',
      headers: new Headers({ 'x-request-id': 'req-empty' }),
    })

    const promise = postStream(
      'https://example.com/v1/stream',
      { stream: true },
      { fetchFn: fetchFn as unknown as typeof fetch },
    )

    await expect(promise).rejects.toBeInstanceOf(HttpRequestError)
    await expect(promise).rejects.toMatchObject({
      status: 200,
      body: 'empty stream body',
      requestId: 'req-empty',
    })
  })

  it('postStream falls back to empty body when response.text() rejects', async () => {
    const fetchFn = jest.fn().mockResolvedValue({
      ok: false,
      status: 502,
      body: null,
      text: async () => {
        throw new Error('stream failed')
      },
      headers: new Headers({ 'x-request-id': 'req-502' }),
    })

    await expect(
      postStream(
        'https://example.com/v1/stream',
        { stream: true },
        { fetchFn: fetchFn as unknown as typeof fetch },
      ),
    ).rejects.toMatchObject({
      status: 502,
      body: '',
      requestId: 'req-502',
      message: 'Request failed: 502',
    })
  })

  describe('nodeRequest transport', () => {
    it('getJson succeeds on 2xx without injecting Content-Type', async () => {
      let receivedMethod: string | undefined
      let receivedContentType: string | undefined
      let receivedAuth: string | undefined

      await withTestServer(
        (req, res) => {
          receivedMethod = req.method
          receivedContentType = req.headers['content-type']
          receivedAuth = req.headers.authorization
          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ model: 'gemini-2.5' }))
        },
        async (baseUrl) => {
          const result = await getJson<{ model: string }>(`${baseUrl}/models`, {
            headers: { Authorization: 'Bearer node-token' },
          })
          expect(result).toEqual({ model: 'gemini-2.5' })
        },
      )

      expect(receivedMethod).toBe('GET')
      expect(receivedContentType).toBeUndefined()
      expect(receivedAuth).toBe('Bearer node-token')
    })

    it('getJson throws HttpRequestError on non-2xx response with x-request-id', async () => {
      await withTestServer(
        (_req, res) => {
          res.writeHead(403, {
            'Content-Type': 'application/json',
            'x-request-id': 'node-req-403',
          })
          res.end('{"error":{"code":"forbidden","message":"Denied"}}')
        },
        async (baseUrl) => {
          await expect(getJson(`${baseUrl}/models`)).rejects.toMatchObject({
            name: 'HttpRequestError',
            status: 403,
            body: '{"error":{"code":"forbidden","message":"Denied"}}',
            requestId: 'node-req-403',
            code: 'forbidden',
          })
        },
      )
    })

    it('postJson sends JSON body and parses 2xx response', async () => {
      let receivedBody = ''
      let receivedContentType: string | undefined

      await withTestServer(
        (req, res) => {
          receivedContentType = req.headers['content-type']
          const chunks: Buffer[] = []
          req.on('data', (chunk: Buffer) => chunks.push(chunk))
          req.on('end', () => {
            receivedBody = Buffer.concat(chunks).toString('utf8')
            res.writeHead(200, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ echoed: true }))
          })
        },
        async (baseUrl) => {
          const result = await postJson<{ echoed: boolean }>(
            `${baseUrl}/v1/json`,
            { hello: 'world' },
          )
          expect(result).toEqual({ echoed: true })
        },
      )

      expect(receivedContentType).toBe('application/json')
      expect(receivedBody).toBe('{"hello":"world"}')
    })

    it('postJson throws HttpRequestError on non-2xx response', async () => {
      await withTestServer(
        (_req, res) => {
          res.writeHead(400, {
            'Content-Type': 'application/json',
            'x-request-id': 'node-req-400',
          })
          res.end('{"error":{"param":"input","message":"Bad request"}}')
        },
        async (baseUrl) => {
          await expect(
            postJson(`${baseUrl}/v1/json`, { bad: true }),
          ).rejects.toMatchObject({
            name: 'HttpRequestError',
            status: 400,
            body: '{"error":{"param":"input","message":"Bad request"}}',
            requestId: 'node-req-400',
            param: 'input',
          })
        },
      )
    })

    it('postStream returns an unbuffered IncomingMessage stream on 2xx response', async () => {
      await withTestServer(
        (req, res) => {
          req.resume()
          res.writeHead(200, { 'Content-Type': 'text/event-stream' })
          res.write('data: chunk1\n\n')
          setTimeout(() => {
            res.write('data: chunk2\n\n')
            res.end()
          }, 10)
        },
        async (baseUrl) => {
          const stream = await postStream(`${baseUrl}/v1/stream`, {
            stream: true,
          })
          expect(stream).toBeInstanceOf(http.IncomingMessage)
          const incoming = stream as http.IncomingMessage
          expect(incoming.readableEnded).toBe(false)
          const text = await readNodeStream(incoming)
          expect(text).toBe('data: chunk1\n\ndata: chunk2\n\n')
        },
      )
    })

    it('postStream buffers body and throws HttpRequestError on non-2xx response', async () => {
      await withTestServer(
        (req, res) => {
          req.resume()
          res.writeHead(503, {
            'Content-Type': 'application/json',
            'x-request-id': 'node-req-503',
          })
          res.end('{"error":{"code":"unavailable","message":"Overloaded"}}')
        },
        async (baseUrl) => {
          const promise = postStream(`${baseUrl}/v1/stream`, { stream: true })
          await expect(promise).rejects.toBeInstanceOf(HttpRequestError)
          await expect(promise).rejects.toMatchObject({
            status: 503,
            body: '{"error":{"code":"unavailable","message":"Overloaded"}}',
            requestId: 'node-req-503',
            code: 'unavailable',
          })
        },
      )
    })

    it('rejects with AbortError when signal is aborted in-flight', async () => {
      let notifyRequestReceived: (() => void) | null = null
      const requestReceived = new Promise<void>((resolve) => {
        notifyRequestReceived = resolve
      })

      await withTestServer(
        (req, res) => {
          req.resume()
          req.on('close', () => {
            res.destroy()
          })
          notifyRequestReceived?.()
        },
        async (baseUrl) => {
          const controller = new AbortController()
          const promise = postStream(
            `${baseUrl}/v1/stream`,
            { stream: true },
            { signal: controller.signal },
          )

          await requestReceived
          controller.abort()

          await expect(promise).rejects.toBeInstanceOf(Error)
          await expect(promise).rejects.toMatchObject({
            name: 'AbortError',
            message: 'Request aborted',
          })
        },
      )
    })

    it('rejects with AbortError when signal is already aborted before request', async () => {
      await withTestServer(
        (_req, res) => {
          res.writeHead(200)
          res.end('{}')
        },
        async (baseUrl) => {
          const controller = new AbortController()
          controller.abort()

          const promise = postJson(
            `${baseUrl}/v1/json`,
            { hello: 'world' },
            { signal: controller.signal },
          )

          await expect(promise).rejects.toBeInstanceOf(Error)
          await expect(promise).rejects.toMatchObject({
            name: 'AbortError',
            message: 'Request aborted',
          })
        },
      )
    })
  })
})
