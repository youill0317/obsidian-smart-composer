import { isAbortError } from '../../utils/chat/apply'

import {
  APIConnectionTimeoutError,
  APIError,
  APIUserAbortError,
  AuthenticationError,
  AzureOpenAIClient,
  OpenAIClient,
  RateLimitError,
} from './openaiClient'

function createSseStream(chunks: string[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder()
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(encoder.encode(chunk))
      }
      controller.close()
    },
  })
}

function getHeaderKeys(headers: Headers): string[] {
  const keys: string[] = []
  headers.forEach((_value, key) => {
    keys.push(key)
  })
  return keys
}

describe('OpenAIClient', () => {
  it('handles non-streaming chat.completions.create and never injects x-stainless-* headers', async () => {
    const mockFetch = jest.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          id: 'chatcmpl-1',
          object: 'chat.completion',
          created: 123,
          model: 'gpt-4o',
          choices: [
            {
              index: 0,
              finish_reason: 'stop',
              message: { role: 'assistant', content: 'Hello!' },
            },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ),
    )

    const client = new OpenAIClient({
      apiKey: 'sk-test',
      baseURL: 'https://api.example.com/v1/',
      fetch: mockFetch as unknown as typeof fetch,
    })

    const result = await client.chat.completions.create({
      model: 'gpt-4o',
      messages: [{ role: 'user', content: 'Hi' }],
      stream: false,
    })

    expect(result.id).toBe('chatcmpl-1')
    expect(result.choices[0].message.content).toBe('Hello!')
    expect(mockFetch).toHaveBeenCalledTimes(1)

    const [url, init] = mockFetch.mock.calls[0] as [string, RequestInit]
    expect(url).toBe('https://api.example.com/v1/chat/completions')
    expect(init.method).toBe('POST')
    const headers = init.headers as Headers
    expect(headers.get('authorization')).toBe('Bearer sk-test')
    expect(headers.get('content-type')).toBe('application/json')
    expect(
      getHeaderKeys(headers).filter((key) => key.startsWith('x-stainless')),
    ).toEqual([])
  })

  it('streams SSE chunks in chat.completions.create and stops at [DONE]', async () => {
    const sseBody = createSseStream([
      'data: {"id":"chunk-1","object":"chat.completion.chunk","created":1,"model":"gpt-4o","choices":[{"index":0,"delta":{"content":"Hel"},"finish_reason":null}]}\n\n',
      'data: {"id":"chunk-2","object":"chat.completion.chunk","created":1,"model":"gpt-4o","choices":[{"index":0,"delta":{"content":"lo"},"finish_reason":"stop"}]}\n\n',
      'data: [DONE]\n\n',
    ])

    const mockFetch = jest.fn().mockResolvedValue(
      new Response(sseBody, {
        status: 200,
        headers: { 'content-type': 'text/event-stream' },
      }),
    )

    const client = new OpenAIClient({
      apiKey: 'sk-test',
      fetch: mockFetch as unknown as typeof fetch,
    })

    const stream = await client.chat.completions.create({
      model: 'gpt-4o',
      messages: [{ role: 'user', content: 'Hi' }],
      stream: true,
    })

    const received: string[] = []
    for await (const chunk of stream) {
      if (chunk.choices[0]?.delta?.content) {
        received.push(chunk.choices[0].delta.content)
      }
    }

    expect(received).toEqual(['Hel', 'lo'])
  })

  it('supports responses.create for both JSON and SSE streams', async () => {
    const jsonFetch = jest.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          id: 'resp-1',
          created_at: 100,
          model: 'sonar',
          status: 'completed',
          output: [],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ),
    )

    const jsonClient = new OpenAIClient({
      apiKey: 'sk-pplx',
      baseURL: 'https://api.perplexity.ai/v1',
      fetch: jsonFetch as unknown as typeof fetch,
    })

    const jsonRes = await jsonClient.responses.create({
      model: 'sonar',
      input: 'hello',
      stream: false,
    })
    expect(jsonRes.id).toBe('resp-1')
    expect(jsonFetch.mock.calls[0][0]).toBe(
      'https://api.perplexity.ai/v1/responses',
    )

    const sseFetch = jest
      .fn()
      .mockResolvedValue(
        new Response(
          createSseStream([
            'data: {"type":"response.output_text.delta","delta":"world"}\n\n',
            'data: [DONE]\n\n',
          ]),
          { status: 200, headers: { 'content-type': 'text/event-stream' } },
        ),
      )

    const sseClient = new OpenAIClient({
      apiKey: 'sk-pplx',
      baseURL: 'https://api.perplexity.ai/v1',
      fetch: sseFetch as unknown as typeof fetch,
    })

    const stream = await sseClient.responses.create({
      model: 'sonar',
      input: 'hello',
      stream: true,
    })
    const events: unknown[] = []
    for await (const event of stream) {
      events.push(event)
    }
    expect(events).toEqual([
      { type: 'response.output_text.delta', delta: 'world' },
    ])
  })

  it('supports embeddings.create, models.list, and models.retrieve', async () => {
    const mockFetch = jest
      .fn()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            data: [{ index: 0, embedding: [0.1, 0.2] }],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            data: [{ id: 'deepseek-chat', context_window: 131072 }],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            id: 'mistral/large',
            max_context_length: 128000,
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        ),
      )

    const client = new OpenAIClient({
      apiKey: 'sk-test',
      baseURL: 'https://api.example.com/v1',
      fetch: mockFetch as unknown as typeof fetch,
    })

    const emb = await client.embeddings.create({
      model: 'text-embedding-3-small',
      input: 'hello',
    })
    expect(emb.data[0].embedding).toEqual([0.1, 0.2])
    expect(mockFetch.mock.calls[0][0]).toBe(
      'https://api.example.com/v1/embeddings',
    )

    const list = await client.models.list({ timeout: 2000, maxRetries: 0 })
    expect(list.data[0].id).toBe('deepseek-chat')
    expect(mockFetch.mock.calls[1][0]).toBe('https://api.example.com/v1/models')
    expect((mockFetch.mock.calls[1][1] as RequestInit).method).toBe('GET')

    const retrieved = await client.models.retrieve('mistral/large', {
      timeout: 2000,
      maxRetries: 0,
    })
    expect(retrieved.id).toBe('mistral/large')
    expect(mockFetch.mock.calls[2][0]).toBe(
      'https://api.example.com/v1/models/mistral%2Flarge',
    )
  })

  it('maps HTTP 401 to AuthenticationError and HTTP 429 to RateLimitError with metadata', async () => {
    const mockFetch = jest
      .fn()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            error: {
              message: 'Incorrect API key',
              type: 'invalid_request_error',
              code: 'invalid_api_key',
            },
          }),
          {
            status: 401,
            headers: {
              'content-type': 'application/json',
              'x-request-id': 'req-401',
            },
          },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            error: { message: 'Rate limit exceeded' },
          }),
          {
            status: 429,
            headers: {
              'content-type': 'application/json',
              'x-request-id': 'req-429',
            },
          },
        ),
      )

    const client = new OpenAIClient({
      apiKey: 'sk-bad',
      maxRetries: 0,
      fetch: mockFetch as unknown as typeof fetch,
    })

    let caught401: unknown
    try {
      await client.embeddings.create({ model: 'm', input: 'x' })
    } catch (error) {
      caught401 = error
    }
    expect(caught401).toBeInstanceOf(APIError)
    expect(caught401).toBeInstanceOf(AuthenticationError)
    expect((caught401 as APIError).status).toBe(401)
    expect((caught401 as APIError).requestID).toBe('req-401')
    expect((caught401 as APIError).code).toBe('invalid_api_key')
    expect((caught401 as APIError).message).toContain('Incorrect API key')

    let caught429: unknown
    try {
      await client.embeddings.create({ model: 'm', input: 'x' })
    } catch (error) {
      caught429 = error
    }
    expect(caught429).toBeInstanceOf(APIError)
    expect(caught429).toBeInstanceOf(RateLimitError)
    expect((caught429 as APIError).status).toBe(429)
    expect((caught429 as APIError).requestID).toBe('req-429')
    expect((caught429 as APIError).message).toContain('Rate limit exceeded')
  })

  it('forwards AbortSignal cancellation and produces an abort error recognized by isAbortError', async () => {
    const abortController = new AbortController()
    let onFetchStarted: (() => void) | undefined
    const fetchStarted = new Promise<void>((resolve) => {
      onFetchStarted = resolve
    })
    const mockFetch = jest.fn(
      (_input: RequestInfo | URL, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          onFetchStarted?.()
          init?.signal?.addEventListener('abort', () => {
            const abortErr = new Error('The operation was aborted')
            abortErr.name = 'AbortError'
            reject(abortErr)
          })
        }),
    )

    const client = new OpenAIClient({
      apiKey: 'sk-test',
      maxRetries: 2,
      fetch: mockFetch as unknown as typeof fetch,
    })

    const promise = client.chat.completions.create(
      {
        model: 'gpt-4o',
        messages: [{ role: 'user', content: 'Hi' }],
        stream: false,
      },
      { signal: abortController.signal },
    )

    await fetchStarted
    abortController.abort()

    let caught: unknown
    try {
      await promise
    } catch (error) {
      caught = error
    }

    expect(caught).toBeInstanceOf(APIUserAbortError)
    expect(isAbortError(caught)).toBe(true)
    expect(mockFetch).toHaveBeenCalledTimes(1)
  })

  it('interrupts a stalled SSE stream when aborted after response headers arrive with no chunks', async () => {
    const abortController = new AbortController()
    let fetchSignal: AbortSignal | undefined
    let streamCancelled = false
    let onPullStarted: (() => void) | undefined
    const pullStarted = new Promise<void>((resolve) => {
      onPullStarted = resolve
    })

    const stalledBody = new ReadableStream<Uint8Array>({
      pull() {
        onPullStarted?.()
        // Never enqueue chunks or close — simulates a stalled SSE body read
        return new Promise<void>(() => {})
      },
      cancel() {
        streamCancelled = true
      },
    })

    const mockFetch = jest.fn(
      (_input: RequestInfo | URL, init?: RequestInit) => {
        fetchSignal = init?.signal ?? undefined
        return Promise.resolve(
          new Response(stalledBody, {
            status: 200,
            headers: { 'content-type': 'text/event-stream' },
          }),
        )
      },
    )

    const client = new OpenAIClient({
      apiKey: 'sk-test',
      fetch: mockFetch as unknown as typeof fetch,
    })

    const stream = await client.chat.completions.create(
      {
        model: 'gpt-4o',
        messages: [{ role: 'user', content: 'Hi' }],
        stream: true,
      },
      { signal: abortController.signal },
    )

    expect(fetchSignal?.aborted).toBe(false)

    const consumePromise = (async () => {
      const received: string[] = []
      for await (const chunk of stream) {
        if (chunk.choices[0]?.delta?.content) {
          received.push(chunk.choices[0].delta.content)
        }
      }
      return received
    })()

    await pullStarted
    abortController.abort()

    let caught: unknown
    try {
      await consumePromise
    } catch (error) {
      caught = error
    }

    expect(caught).toBeInstanceOf(APIUserAbortError)
    expect(isAbortError(caught)).toBe(true)
    expect(fetchSignal?.aborted).toBe(true)
    expect(streamCancelled).toBe(true)
  })

  it('interrupts a stalled non-streaming JSON body read when aborted after response headers arrive', async () => {
    const abortController = new AbortController()
    let fetchSignal: AbortSignal | undefined
    let onPullStarted: (() => void) | undefined
    const pullStarted = new Promise<void>((resolve) => {
      onPullStarted = resolve
    })

    const stalledBody = new ReadableStream<Uint8Array>({
      pull() {
        onPullStarted?.()
        // Never enqueue chunks or close — simulates a stalled JSON body read
        return new Promise<void>(() => {})
      },
    })

    const mockFetch = jest.fn(
      (_input: RequestInfo | URL, init?: RequestInit) => {
        fetchSignal = init?.signal ?? undefined
        return Promise.resolve(
          new Response(stalledBody, {
            status: 200,
            headers: { 'content-type': 'application/json' },
          }),
        )
      },
    )

    const client = new OpenAIClient({
      apiKey: 'sk-test',
      fetch: mockFetch as unknown as typeof fetch,
    })

    const requestPromise = client.chat.completions.create(
      {
        model: 'gpt-4o',
        messages: [{ role: 'user', content: 'Hi' }],
        stream: false,
      },
      { signal: abortController.signal },
    )

    await pullStarted
    expect(fetchSignal?.aborted).toBe(false)
    abortController.abort()

    let caught: unknown
    try {
      await requestPromise
    } catch (error) {
      caught = error
    }

    expect(caught).toBeInstanceOf(APIUserAbortError)
    expect(isAbortError(caught)).toBe(true)
    expect(fetchSignal?.aborted).toBe(true)
  })

  it('enforces per-request timeout and respects maxRetries: 0', async () => {
    const mockFetch = jest.fn(
      (_input: RequestInfo | URL, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            const abortErr = new Error('The operation was aborted')
            abortErr.name = 'AbortError'
            reject(abortErr)
          })
        }),
    )

    const client = new OpenAIClient({
      apiKey: 'sk-test',
      maxRetries: 2,
      fetch: mockFetch as unknown as typeof fetch,
    })

    await expect(
      client.models.list({ timeout: 25, maxRetries: 0 }),
    ).rejects.toBeInstanceOf(APIConnectionTimeoutError)
    expect(mockFetch).toHaveBeenCalledTimes(1)
  })

  it('retries transient 500 errors when maxRetries > 0', async () => {
    const mockFetch = jest
      .fn()
      .mockResolvedValueOnce(
        new Response('Server error', {
          status: 500,
          headers: { 'retry-after-ms': '1' },
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ data: [{ id: 'ok-model' }] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      )

    const client = new OpenAIClient({
      apiKey: 'sk-test',
      maxRetries: 1,
      fetch: mockFetch as unknown as typeof fetch,
    })

    const result = await client.models.list()
    expect(result.data[0].id).toBe('ok-model')
    expect(mockFetch).toHaveBeenCalledTimes(2)
  })
})

describe('AzureOpenAIClient', () => {
  it('rewrites deployment paths, attaches api-version query param, and authenticates with api-key', async () => {
    const mockFetch = jest
      .fn()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            id: 'chat-az-1',
            object: 'chat.completion',
            created: 1,
            model: 'gpt-4o',
            choices: [
              {
                index: 0,
                finish_reason: 'stop',
                message: { role: 'assistant', content: 'Azure reply' },
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            data: [{ index: 0, embedding: [0.5, 0.6] }],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        ),
      )

    const client = new AzureOpenAIClient({
      apiKey: 'azure-secret-key',
      endpoint: 'https://my-resource.openai.azure.com/',
      apiVersion: '2024-06-01',
      deployment: 'my-gpt4o-deploy',
      fetch: mockFetch as unknown as typeof fetch,
    })

    const chatRes = await client.chat.completions.create({
      model: 'gpt-4o',
      messages: [{ role: 'user', content: 'hello' }],
      stream: false,
    })
    expect(chatRes.choices[0].message.content).toBe('Azure reply')

    const [chatUrl, chatInit] = mockFetch.mock.calls[0] as [string, RequestInit]
    expect(chatUrl).toBe(
      'https://my-resource.openai.azure.com/openai/deployments/my-gpt4o-deploy/chat/completions?api-version=2024-06-01',
    )
    const chatHeaders = chatInit.headers as Headers
    expect(chatHeaders.get('api-key')).toBe('azure-secret-key')
    expect(chatHeaders.get('authorization')).toBeNull()
    expect(
      getHeaderKeys(chatHeaders).filter((key) => key.startsWith('x-stainless')),
    ).toEqual([])

    const embRes = await client.embeddings.create({
      model: 'text-embedding-3-small',
      input: 'hello',
    })
    expect(embRes.data[0].embedding).toEqual([0.5, 0.6])
    const [embUrl] = mockFetch.mock.calls[1] as [string, RequestInit]
    expect(embUrl).toBe(
      'https://my-resource.openai.azure.com/openai/deployments/my-gpt4o-deploy/embeddings?api-version=2024-06-01',
    )
  })

  it('does not double-prefix /deployments when baseURL already includes /deployments', async () => {
    const client = new AzureOpenAIClient({
      apiKey: 'azure-secret-key',
      baseURL:
        'https://my-resource.openai.azure.com/openai/deployments/existing-dep',
      apiVersion: '2024-06-01',
      deployment: 'other-dep',
    })

    const built = await client.buildRequest({
      method: 'POST',
      path: '/chat/completions',
      body: { model: 'gpt-4o', messages: [] },
    })

    expect(built.url).toBe(
      'https://my-resource.openai.azure.com/openai/deployments/existing-dep/chat/completions?api-version=2024-06-01',
    )
  })

  it('falls back to body.model when deployment is omitted', async () => {
    const client = new AzureOpenAIClient({
      apiKey: 'azure-secret-key',
      endpoint: 'https://my-resource.openai.azure.com',
      apiVersion: '2024-06-01',
    })

    const built = await client.buildRequest({
      method: 'POST',
      path: '/embeddings',
      body: { model: 'embed-deploy', input: 'hi' },
    })

    expect(built.url).toBe(
      'https://my-resource.openai.azure.com/openai/deployments/embed-deploy/embeddings?api-version=2024-06-01',
    )
  })
})
