import OpenAI from 'openai'

import { ChatModel } from '../../types/chat-model.types'
import {
  LLMRequestNonStreaming,
  LLMRequestStreaming,
} from '../../types/llm/request'
import {
  LLMResponseNonStreaming,
  LLMResponseStreaming,
} from '../../types/llm/response'

import { AnthropicProvider } from './anthropic'
import { DeepSeekStudioProvider } from './deepseekStudioProvider'
import {
  LLMAPIKeyInvalidException,
  LLMAPIKeyNotSetException,
  LLMBaseUrlNotSetException,
} from './exception'
import { GeminiProvider } from './gemini'
import { OpenAIAuthenticatedProvider } from './openai'
import { OpenAICompatibleProvider } from './openaiCompatibleProvider'
import { PerplexityProvider } from './perplexityProvider'

const nonStreamingRequest: LLMRequestNonStreaming = {
  model: 'test-model',
  messages: [
    { role: 'system', content: 'Be helpful.' },
    { role: 'user', content: 'Hello' },
  ],
  max_tokens: 256,
  temperature: 0.5,
}

const streamingRequest: LLMRequestStreaming = {
  ...nonStreamingRequest,
  stream: true,
}

const wrongModel: ChatModel = {
  providerType: 'ollama',
  providerId: 'ollama',
  id: 'ollama-model',
  model: 'llama3',
}

const mockNonStreamingResponse: LLMResponseNonStreaming = {
  id: 'resp-1',
  choices: [
    {
      finish_reason: 'stop',
      message: { role: 'assistant', content: 'Hi' },
    },
  ],
  created: 0,
  model: 'test-model',
  object: 'chat.completion',
}

async function* emptyStream(): AsyncIterable<LLMResponseStreaming> {
  // empty stream for adapter stubs
}

function createAnthropicSseStream(
  events: unknown[],
): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder()
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const event of events) {
        const type = (event as { type?: string }).type ?? 'message'
        controller.enqueue(
          encoder.encode(`event: ${type}\ndata: ${JSON.stringify(event)}\n\n`),
        )
      }
      controller.close()
    },
  })
}

describe('AnthropicProvider', () => {
  const originalFetch = global.fetch

  afterEach(() => {
    global.fetch = originalFetch
    jest.restoreAllMocks()
    jest.useRealTimers()
  })

  const model: ChatModel = {
    providerType: 'anthropic',
    providerId: 'anthropic-test',
    id: 'claude-test',
    model: 'claude-sonnet-4-5',
  }

  const createProvider = (apiKey?: string, baseUrl?: string, id?: string) =>
    new AnthropicProvider({
      type: 'anthropic',
      id: id ?? 'anthropic-test',
      apiKey,
      baseUrl,
    })

  it('rejects non-anthropic models on both paths', async () => {
    const provider = createProvider('sk-ant-test')

    await expect(
      provider.generateResponse(wrongModel, nonStreamingRequest),
    ).rejects.toThrow('Model is not a Anthropic model')
    await expect(
      provider.streamResponse(wrongModel, streamingRequest),
    ).rejects.toThrow('Model is not a Anthropic model')
  })

  it('throws LLMAPIKeyNotSetException when API key is missing on both paths', async () => {
    const provider = createProvider('')

    await expect(
      provider.generateResponse(model, nonStreamingRequest),
    ).rejects.toThrow(LLMAPIKeyNotSetException)
    await expect(
      provider.generateResponse(model, nonStreamingRequest),
    ).rejects.toThrow(
      'Provider anthropic-test API key is missing. Please set it in settings menu.',
    )

    await expect(
      provider.streamResponse(model, streamingRequest),
    ).rejects.toThrow(LLMAPIKeyNotSetException)
    await expect(
      provider.streamResponse(model, streamingRequest),
    ).rejects.toThrow(
      'Provider anthropic-test API key is missing. Please set it in settings menu.',
    )
  })

  it('maps HTTP 401 authentication errors on both generateResponse and streamResponse', async () => {
    const provider = createProvider('sk-ant-bad')
    global.fetch = jest.fn().mockResolvedValue({
      ok: false,
      status: 401,
      text: async () =>
        JSON.stringify({
          type: 'error',
          error: {
            type: 'authentication_error',
            message: 'invalid x-api-key',
          },
        }),
    }) as unknown as typeof fetch

    for (const run of [
      () => provider.generateResponse(model, nonStreamingRequest),
      () => provider.streamResponse(model, streamingRequest),
    ]) {
      await expect(run()).rejects.toThrow(LLMAPIKeyInvalidException)
      await expect(run()).rejects.toThrow(
        'Provider anthropic-test API key is invalid. Please update it in settings menu.',
      )
    }
  })

  it('preserves CORS organization guidance on both generateResponse and streamResponse', async () => {
    const provider = createProvider('sk-ant-cors')
    global.fetch = jest.fn().mockResolvedValue({
      ok: false,
      status: 401,
      text: async () =>
        JSON.stringify({
          type: 'error',
          error: {
            type: 'authentication_error',
            message: 'CORS requests are not allowed for this Organization',
          },
        }),
    }) as unknown as typeof fetch

    for (const run of [
      () => provider.generateResponse(model, nonStreamingRequest),
      () => provider.streamResponse(model, streamingRequest),
    ]) {
      await expect(run()).rejects.toThrow(LLMAPIKeyInvalidException)
      await expect(run()).rejects.toThrow(
        'Provider anthropic-test is experiencing a CORS issue.',
      )
      await expect(run()).rejects.toThrow(
        'https://console.anthropic.com/settings/organization',
      )
    }
  })

  it('passes compaction=false for generateResponse and compaction=true for streamResponse with required headers', async () => {
    const provider = createProvider('sk-ant-valid')
    const buildRequestSpy = jest.spyOn(AnthropicProvider, 'buildRequest')
    const fetchMock = jest
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        body: createAnthropicSseStream([
          {
            type: 'message_start',
            message: {
              id: 'msg-1',
              role: 'assistant',
              model: 'claude-sonnet-4-5',
              content: [],
              stop_reason: null,
              usage: { input_tokens: 10, output_tokens: 0 },
            },
          },
          {
            type: 'content_block_start',
            index: 0,
            content_block: { type: 'text', text: '' },
          },
          {
            type: 'content_block_delta',
            index: 0,
            delta: { type: 'text_delta', text: 'Hello!' },
          },
          { type: 'content_block_stop', index: 0 },
          {
            type: 'message_delta',
            delta: { stop_reason: 'end_turn' },
            usage: { output_tokens: 5 },
          },
          { type: 'message_stop' },
        ]),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        body: createAnthropicSseStream([]),
      })
    global.fetch = fetchMock as unknown as typeof fetch

    await provider.generateResponse(model, nonStreamingRequest)
    await provider.streamResponse(model, streamingRequest)

    expect(buildRequestSpy).toHaveBeenNthCalledWith(
      1,
      model,
      nonStreamingRequest,
      expect.any(Number),
      false,
    )
    expect(buildRequestSpy).toHaveBeenNthCalledWith(
      2,
      model,
      streamingRequest,
      expect.any(Number),
      true,
    )

    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(fetchMock.mock.calls[0][0]).toBe(
      'https://api.anthropic.com/v1/messages',
    )
    expect(fetchMock.mock.calls[1][0]).toBe(
      'https://api.anthropic.com/v1/messages',
    )

    const nonStreamInit = fetchMock.mock.calls[0][1] as RequestInit
    const streamInit = fetchMock.mock.calls[1][1] as RequestInit
    expect(nonStreamInit.headers).toEqual({
      'Content-Type': 'application/json',
      'anthropic-version': '2023-06-01',
      'x-api-key': 'sk-ant-valid',
      'anthropic-dangerous-direct-browser-access': 'true',
    })
    expect(streamInit.headers).toEqual({
      'Content-Type': 'application/json',
      'anthropic-version': '2023-06-01',
      'x-api-key': 'sk-ant-valid',
      'anthropic-dangerous-direct-browser-access': 'true',
      'anthropic-beta': 'compact-2026-01-12',
    })
    expect(JSON.parse(nonStreamInit.body as string)).toMatchObject({
      stream: true,
    })
    expect(JSON.parse(streamInit.body as string)).toMatchObject({
      stream: true,
      context_management: {
        edits: [{ type: 'compact_20260112' }],
      },
    })
  })

  it('normalizes custom baseUrl trailing slashes and forwards AbortSignal', async () => {
    const provider = createProvider(
      'sk-ant-custom',
      'https://proxy.example.com/anthropic///',
    )
    const controller = new AbortController()
    const fetchMock = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      body: createAnthropicSseStream([]),
    })
    global.fetch = fetchMock as unknown as typeof fetch

    await provider.streamResponse(model, streamingRequest, {
      signal: controller.signal,
    })

    expect(fetchMock).toHaveBeenCalledWith(
      'https://proxy.example.com/anthropic/v1/messages',
      expect.objectContaining({
        method: 'POST',
        signal: controller.signal,
      }),
    )
  })

  it('accumulates streamed SSE events into a non-streaming response with text, thinking, tool calls, and usage', async () => {
    const provider = createProvider('sk-ant-valid')
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      body: createAnthropicSseStream([
        {
          type: 'message_start',
          message: {
            id: 'msg-acc-1',
            role: 'assistant',
            model: 'claude-sonnet-4-5',
            content: [],
            stop_reason: null,
            usage: {
              input_tokens: 100,
              cache_read_input_tokens: 20,
              cache_creation_input_tokens: 10,
              output_tokens: 1,
            },
          },
        },
        {
          type: 'content_block_start',
          index: 0,
          content_block: { type: 'thinking', thinking: '' },
        },
        {
          type: 'content_block_delta',
          index: 0,
          delta: { type: 'thinking_delta', thinking: 'Let me think. ' },
        },
        {
          type: 'content_block_delta',
          index: 0,
          delta: { type: 'thinking_delta', thinking: 'Done.' },
        },
        { type: 'content_block_stop', index: 0 },
        {
          type: 'content_block_start',
          index: 1,
          content_block: { type: 'text', text: '' },
        },
        {
          type: 'content_block_delta',
          index: 1,
          delta: { type: 'text_delta', text: 'Calling ' },
        },
        {
          type: 'content_block_delta',
          index: 1,
          delta: { type: 'text_delta', text: 'tool.' },
        },
        { type: 'content_block_stop', index: 1 },
        {
          type: 'content_block_start',
          index: 2,
          content_block: {
            type: 'tool_use',
            id: 'toolu_1',
            name: 'read_note',
            input: {},
          },
        },
        {
          type: 'content_block_delta',
          index: 2,
          delta: { type: 'input_json_delta', partial_json: '{"path":' },
        },
        {
          type: 'content_block_delta',
          index: 2,
          delta: { type: 'input_json_delta', partial_json: '"daily.md"}' },
        },
        { type: 'content_block_stop', index: 2 },
        {
          type: 'message_delta',
          delta: { stop_reason: 'tool_use' },
          usage: { output_tokens: 45 },
        },
        { type: 'message_stop' },
      ]),
    }) as unknown as typeof fetch

    const result = await provider.generateResponse(model, nonStreamingRequest)

    expect(result).toEqual({
      id: 'msg-acc-1',
      model: 'claude-sonnet-4-5',
      object: 'chat.completion',
      choices: [
        {
          finish_reason: 'tool_use',
          message: {
            role: 'assistant',
            content: 'Calling tool.',
            reasoning: 'Let me think. Done.',
            tool_calls: [
              {
                id: 'toolu_1',
                type: 'function',
                function: {
                  name: 'read_note',
                  arguments: '{"path":"daily.md"}',
                },
              },
            ],
          },
        },
      ],
      usage: {
        prompt_tokens: 130,
        completion_tokens: 45,
        total_tokens: 175,
        cache_read_tokens: 20,
        cache_write_tokens: 10,
      },
    })
  })

  it('streams text, thinking, tool calls, compaction blocks, and final usage from SSE', async () => {
    const provider = createProvider('sk-ant-valid')
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      body: createAnthropicSseStream([
        {
          type: 'message_start',
          message: {
            id: 'msg-stream-1',
            role: 'assistant',
            model: 'claude-sonnet-4-5',
            content: [],
            stop_reason: null,
            usage: { input_tokens: 50, output_tokens: 0 },
          },
        },
        {
          type: 'content_block_start',
          index: 0,
          content_block: { type: 'compaction', content: null },
        },
        {
          type: 'content_block_delta',
          index: 0,
          delta: {
            type: 'compaction_delta',
            content: '<summary>Prior context</summary>',
          },
        },
        { type: 'content_block_stop', index: 0 },
        {
          type: 'content_block_start',
          index: 1,
          content_block: { type: 'thinking', thinking: '' },
        },
        {
          type: 'content_block_delta',
          index: 1,
          delta: { type: 'thinking_delta', thinking: 'Reasoning...' },
        },
        { type: 'content_block_stop', index: 1 },
        {
          type: 'content_block_start',
          index: 2,
          content_block: { type: 'text', text: '' },
        },
        {
          type: 'content_block_delta',
          index: 2,
          delta: { type: 'text_delta', text: 'Answer' },
        },
        { type: 'content_block_stop', index: 2 },
        {
          type: 'content_block_start',
          index: 3,
          content_block: {
            type: 'tool_use',
            id: 'toolu_2',
            name: 'search',
            input: {},
          },
        },
        {
          type: 'content_block_delta',
          index: 3,
          delta: { type: 'input_json_delta', partial_json: '{"q":"notes"}' },
        },
        { type: 'content_block_stop', index: 3 },
        {
          type: 'message_delta',
          delta: { stop_reason: 'tool_use' },
          usage: {
            output_tokens: 25,
            iterations: [
              { type: 'compaction', input_tokens: 15, output_tokens: 5 },
            ],
          },
        },
        { type: 'message_stop' },
      ]),
    }) as unknown as typeof fetch

    const stream = await provider.streamResponse(model, streamingRequest)
    const chunks: LLMResponseStreaming[] = []
    for await (const chunk of stream) {
      chunks.push(chunk)
    }

    expect(chunks).toEqual([
      {
        id: 'msg-stream-1',
        model: 'claude-sonnet-4-5',
        object: 'chat.completion.chunk',
        choices: [
          {
            finish_reason: null,
            delta: {
              providerMetadata: {
                anthropic: {
                  compaction: {
                    type: 'compaction',
                    content: '<summary>Prior context</summary>',
                  },
                },
              },
            },
          },
        ],
      },
      {
        id: 'msg-stream-1',
        model: 'claude-sonnet-4-5',
        object: 'chat.completion.chunk',
        choices: [
          {
            finish_reason: null,
            delta: { reasoning: 'Reasoning...' },
          },
        ],
      },
      {
        id: 'msg-stream-1',
        model: 'claude-sonnet-4-5',
        object: 'chat.completion.chunk',
        choices: [
          {
            finish_reason: null,
            delta: { content: 'Answer' },
          },
        ],
      },
      {
        id: 'msg-stream-1',
        model: 'claude-sonnet-4-5',
        object: 'chat.completion.chunk',
        choices: [
          {
            finish_reason: null,
            delta: {
              tool_calls: [
                {
                  index: 3,
                  id: 'toolu_2',
                  type: 'function',
                  function: { name: 'search' },
                },
              ],
            },
          },
        ],
      },
      {
        id: 'msg-stream-1',
        model: 'claude-sonnet-4-5',
        object: 'chat.completion.chunk',
        choices: [
          {
            finish_reason: null,
            delta: {
              tool_calls: [
                {
                  index: 3,
                  function: { arguments: '{"q":"notes"}' },
                },
              ],
            },
          },
        ],
      },
      {
        id: 'msg-stream-1',
        model: 'claude-sonnet-4-5',
        object: 'chat.completion.chunk',
        choices: [],
        usage: {
          prompt_tokens: 65,
          completion_tokens: 30,
          total_tokens: 95,
          cache_read_tokens: 0,
          cache_write_tokens: 0,
        },
      },
    ])
  })

  it('throws a descriptive error when an SSE stream emits an Anthropic error event', async () => {
    const provider = createProvider('sk-ant-valid')
    const errorEvents = [
      {
        type: 'message_start',
        message: {
          id: 'msg-err',
          role: 'assistant',
          model: 'claude-sonnet-4-5',
          content: [],
          stop_reason: null,
          usage: { input_tokens: 5, output_tokens: 0 },
        },
      },
      {
        type: 'error',
        error: {
          type: 'overloaded_error',
          message: 'Overloaded',
        },
      },
    ]

    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      body: createAnthropicSseStream(errorEvents),
    }) as unknown as typeof fetch

    await expect(
      provider.generateResponse(model, nonStreamingRequest),
    ).rejects.toThrow('Anthropic stream error (overloaded_error): Overloaded')

    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      body: createAnthropicSseStream(errorEvents),
    }) as unknown as typeof fetch

    const stream = await provider.streamResponse(model, streamingRequest)
    await expect(
      (async () => {
        for await (const _chunk of stream) {
          // consume stream
        }
      })(),
    ).rejects.toThrow('Anthropic stream error (overloaded_error): Overloaded')
  })

  it('looks up unknown model max_tokens via GET /v1/models and falls back to 8192 after 3s timeout', async () => {
    jest.useFakeTimers()

    const timeoutProvider = createProvider(
      'sk-ant-timeout',
      'https://proxy.example.com/',
      'anthropic-timeout-test',
    )
    const unknownModel: ChatModel = {
      providerType: 'anthropic',
      providerId: 'anthropic-timeout-test',
      id: 'claude-unknown-timeout',
      model: 'claude-custom/v1',
    }
    const requestWithoutMaxTokens: LLMRequestStreaming = {
      model: 'claude-custom/v1',
      messages: [{ role: 'user', content: 'Hello' }],
      stream: true,
    }

    const fetchMock = jest
      .fn()
      .mockImplementationOnce(
        (_url: string, init?: RequestInit) =>
          new Promise((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () => {
              reject(new Error('Aborted by timeout'))
            })
          }),
      )
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        body: createAnthropicSseStream([]),
      })
    global.fetch = fetchMock as unknown as typeof fetch

    const pending = timeoutProvider.streamResponse(
      unknownModel,
      requestWithoutMaxTokens,
    )
    await jest.advanceTimersByTimeAsync(3000)
    await pending

    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(fetchMock.mock.calls[0][0]).toBe(
      'https://proxy.example.com/v1/models/claude-custom%2Fv1',
    )
    expect(fetchMock.mock.calls[0][1]).toMatchObject({
      method: 'GET',
      headers: {
        'anthropic-version': '2023-06-01',
        'x-api-key': 'sk-ant-timeout',
        'anthropic-dangerous-direct-browser-access': 'true',
      },
    })
    expect(
      JSON.parse((fetchMock.mock.calls[1][1] as RequestInit).body as string),
    ).toMatchObject({
      max_tokens: 8192,
    })
  })

  it('caches max_tokens returned by GET /v1/models and does not cache when aborted by caller signal', async () => {
    const provider = createProvider(
      'sk-ant-lookup',
      undefined,
      'anthropic-lookup-test',
    )
    const lookupModel: ChatModel = {
      providerType: 'anthropic',
      providerId: 'anthropic-lookup-test',
      id: 'claude-lookup',
      model: 'claude-lookup-model',
    }
    const requestWithoutMaxTokens: LLMRequestStreaming = {
      model: 'claude-lookup-model',
      messages: [{ role: 'user', content: 'Hello' }],
      stream: true,
    }

    // First attempt: caller signal is already aborted -> lookup fails, should NOT cache null
    const abortedController = new AbortController()
    abortedController.abort(new Error('User cancelled'))
    const fetchMock = jest
      .fn()
      .mockRejectedValueOnce(new Error('Aborted'))
      .mockRejectedValueOnce(new Error('Aborted'))
      // Second attempt: model lookup succeeds with max_tokens=16384
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ max_tokens: 16384 }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        body: createAnthropicSseStream([]),
      })
      // Third attempt: uses cached value without another GET /v1/models call
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        body: createAnthropicSseStream([]),
      })
    global.fetch = fetchMock as unknown as typeof fetch

    await expect(
      provider.streamResponse(lookupModel, requestWithoutMaxTokens, {
        signal: abortedController.signal,
      }),
    ).rejects.toThrow('Aborted')

    await provider.streamResponse(lookupModel, requestWithoutMaxTokens)
    await provider.streamResponse(lookupModel, requestWithoutMaxTokens)

    expect(fetchMock).toHaveBeenCalledTimes(5)
    expect(fetchMock.mock.calls[2][0]).toBe(
      'https://api.anthropic.com/v1/models/claude-lookup-model',
    )
    expect(
      JSON.parse((fetchMock.mock.calls[3][1] as RequestInit).body as string),
    ).toMatchObject({
      max_tokens: 16384,
    })
    expect(
      JSON.parse((fetchMock.mock.calls[4][1] as RequestInit).body as string),
    ).toMatchObject({
      max_tokens: 16384,
    })
  })

  it('retries transient connection errors, 429 rate limits, and 5xx server errors on generateResponse and streamResponse', async () => {
    jest.useFakeTimers()
    const provider = createProvider('sk-ant-retry')

    const validMessageEvents = [
      {
        type: 'message_start',
        message: {
          id: 'msg-retry-1',
          role: 'assistant',
          model: 'claude-sonnet-4-5',
          content: [],
          stop_reason: null,
          usage: { input_tokens: 5, output_tokens: 0 },
        },
      },
      {
        type: 'content_block_start',
        index: 0,
        content_block: { type: 'text', text: '' },
      },
      {
        type: 'content_block_delta',
        index: 0,
        delta: { type: 'text_delta', text: 'Recovered' },
      },
      { type: 'content_block_stop', index: 0 },
      {
        type: 'message_delta',
        delta: { stop_reason: 'end_turn' },
        usage: { output_tokens: 2 },
      },
      { type: 'message_stop' },
    ]

    // generateResponse: connection error -> 429 rate limit -> 200 OK
    const generateFetchMock = jest
      .fn()
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValueOnce({
        ok: false,
        status: 429,
        headers: new Headers({ 'retry-after-ms': '200' }),
        text: async () => '{"error":{"type":"rate_limit_error"}}',
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        body: createAnthropicSseStream(validMessageEvents),
      })
    global.fetch = generateFetchMock as unknown as typeof fetch

    const generatePromise = provider.generateResponse(
      model,
      nonStreamingRequest,
    )
    await jest.advanceTimersByTimeAsync(1000)
    const generateResult = await generatePromise

    expect(generateFetchMock).toHaveBeenCalledTimes(3)
    expect(generateResult.choices[0].message.content).toBe('Recovered')

    // streamResponse: 503 server error -> 529 overloaded -> 200 OK
    const streamFetchMock = jest
      .fn()
      .mockResolvedValueOnce({
        ok: false,
        status: 503,
        headers: new Headers({ 'retry-after': '1' }),
        text: async () => '{"error":{"type":"api_error"}}',
      })
      .mockResolvedValueOnce({
        ok: false,
        status: 529,
        headers: new Headers(),
        text: async () => '{"error":{"type":"overloaded_error"}}',
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        body: createAnthropicSseStream(validMessageEvents),
      })
    global.fetch = streamFetchMock as unknown as typeof fetch

    const streamPromise = provider.streamResponse(model, streamingRequest)
    await jest.advanceTimersByTimeAsync(3000)
    const stream = await streamPromise
    const chunks: LLMResponseStreaming[] = []
    for await (const chunk of stream) {
      chunks.push(chunk)
    }

    expect(streamFetchMock).toHaveBeenCalledTimes(3)
    expect(chunks[0].choices[0].delta.content).toBe('Recovered')
  })

  it('bounds retries to 2 (3 total attempts) and does not retry 400 or 401 errors', async () => {
    jest.useFakeTimers()
    const provider = createProvider('sk-ant-retry-bound')

    const serverErrorFetchMock = jest.fn().mockResolvedValue({
      ok: false,
      status: 500,
      headers: new Headers({ 'retry-after-ms': '50' }),
      text: async () => '{"error":{"message":"Internal server error"}}',
    })
    global.fetch = serverErrorFetchMock as unknown as typeof fetch

    const serverErrorPromise = provider
      .streamResponse(model, streamingRequest)
      .catch((error: unknown) => error)
    await jest.advanceTimersByTimeAsync(500)
    const serverError = await serverErrorPromise

    expect(serverErrorFetchMock).toHaveBeenCalledTimes(3)
    expect(serverError).toBeInstanceOf(Error)
    expect((serverError as Error).message).toContain('Request failed: 500')

    const badRequestFetchMock = jest.fn().mockResolvedValue({
      ok: false,
      status: 400,
      headers: new Headers(),
      text: async () => '{"error":{"message":"invalid_request_error"}}',
    })
    global.fetch = badRequestFetchMock as unknown as typeof fetch

    await expect(
      provider.generateResponse(model, nonStreamingRequest),
    ).rejects.toThrow('Request failed: 400')
    expect(badRequestFetchMock).toHaveBeenCalledTimes(1)
  })

  it('aborts during retry backoff without issuing another Messages attempt', async () => {
    jest.useFakeTimers()
    const provider = createProvider('sk-ant-abort-backoff')
    const controller = new AbortController()

    const fetchMock = jest.fn().mockResolvedValue({
      ok: false,
      status: 429,
      headers: new Headers({ 'retry-after': '5' }),
      text: async () => '{"error":{"message":"rate limited"}}',
    })
    global.fetch = fetchMock as unknown as typeof fetch

    const pending = provider
      .streamResponse(model, streamingRequest, { signal: controller.signal })
      .catch((error: unknown) => error)

    await jest.advanceTimersByTimeAsync(100)
    controller.abort(new Error('Cancelled by user'))
    const error = await pending

    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(error).toBeInstanceOf(Error)
    expect((error as Error).message).toBe('Cancelled by user')
  })

  it('does not restart an already-started stream on mid-stream read errors or SSE errors', async () => {
    const provider = createProvider('sk-ant-midstream')
    const encoder = new TextEncoder()

    const createFailingMidStream = () => {
      let step = 0
      return new ReadableStream<Uint8Array>({
        pull(controller) {
          if (step === 0) {
            step += 1
            controller.enqueue(
              encoder.encode(
                `event: message_start\ndata: ${JSON.stringify({
                  type: 'message_start',
                  message: {
                    id: 'msg-mid-1',
                    role: 'assistant',
                    model: 'claude-sonnet-4-5',
                    content: [],
                    stop_reason: null,
                    usage: { input_tokens: 5, output_tokens: 0 },
                  },
                })}\n\n` +
                  `event: content_block_start\ndata: ${JSON.stringify({
                    type: 'content_block_start',
                    index: 0,
                    content_block: { type: 'text', text: '' },
                  })}\n\n` +
                  `event: content_block_delta\ndata: ${JSON.stringify({
                    type: 'content_block_delta',
                    index: 0,
                    delta: { type: 'text_delta', text: 'Partial' },
                  })}\n\n`,
              ),
            )
            return
          }
          controller.error(new TypeError('network connection lost mid-stream'))
        },
      })
    }

    // streamResponse: once stream starts, mid-stream failure must not trigger another fetch
    const streamFetchMock = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      body: createFailingMidStream(),
    })
    global.fetch = streamFetchMock as unknown as typeof fetch

    const stream = await provider.streamResponse(model, streamingRequest)
    const received: string[] = []
    await expect(
      (async () => {
        for await (const chunk of stream) {
          if (chunk.choices[0]?.delta.content) {
            received.push(chunk.choices[0].delta.content)
          }
        }
      })(),
    ).rejects.toThrow('network connection lost mid-stream')

    expect(received).toEqual(['Partial'])
    expect(streamFetchMock).toHaveBeenCalledTimes(1)

    // generateResponse: mid-stream read error must also not restart the stream
    const generateFetchMock = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      body: createFailingMidStream(),
    })
    global.fetch = generateFetchMock as unknown as typeof fetch

    await expect(
      provider.generateResponse(model, nonStreamingRequest),
    ).rejects.toThrow('network connection lost mid-stream')
    expect(generateFetchMock).toHaveBeenCalledTimes(1)
  })
})

describe('GeminiProvider', () => {
  const originalFetch = global.fetch

  afterEach(() => {
    global.fetch = originalFetch
  })

  const model: ChatModel = {
    providerType: 'gemini',
    providerId: 'gemini-test',
    id: 'gemini-model',
    model: 'gemini-2.5-flash',
  }

  const createProvider = (apiKey?: string) =>
    new GeminiProvider({
      type: 'gemini',
      id: 'gemini-test',
      apiKey,
    })

  it('rejects non-gemini models on both paths', async () => {
    const provider = createProvider('gem-key')

    await expect(
      provider.generateResponse(wrongModel, nonStreamingRequest),
    ).rejects.toThrow('Model is not a Gemini model')
    await expect(
      provider.streamResponse(wrongModel, streamingRequest),
    ).rejects.toThrow('Model is not a Gemini model')
  })

  it('throws LLMAPIKeyNotSetException when API key is missing on generateResponse, streamResponse, and getEmbedding', async () => {
    const provider = createProvider('')

    for (const run of [
      () => provider.generateResponse(model, nonStreamingRequest),
      () => provider.streamResponse(model, streamingRequest),
      () => provider.getEmbedding('text-embedding-004', 'hello'),
    ]) {
      await expect(run()).rejects.toThrow(LLMAPIKeyNotSetException)
      await expect(run()).rejects.toThrow(
        'Provider gemini-test API key is missing. Please set it in settings menu.',
      )
    }
  })

  it('assembles identical request bodies and forwards AbortSignal across generateResponse and streamResponse', async () => {
    const provider = createProvider('gem-key')
    const controller = new AbortController()
    const fetchMock = jest
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          candidates: [
            {
              content: { parts: [{ text: 'Hi' }] },
              finishReason: 'STOP',
            },
          ],
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        body: new ReadableStream({
          start(streamController) {
            streamController.close()
          },
        }),
      })
    global.fetch = fetchMock as unknown as typeof fetch

    await provider.generateResponse(model, nonStreamingRequest, {
      signal: controller.signal,
    })
    await provider.streamResponse(model, streamingRequest, {
      signal: controller.signal,
    })

    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(fetchMock.mock.calls[0][0]).toBe(
      'https://generativelanguage.googleapis.com/v1beta/models/test-model:generateContent',
    )
    expect(fetchMock.mock.calls[1][0]).toBe(
      'https://generativelanguage.googleapis.com/v1beta/models/test-model:streamGenerateContent?alt=sse',
    )
    const nonStreamInit = fetchMock.mock.calls[0][1] as RequestInit
    const streamInit = fetchMock.mock.calls[1][1] as RequestInit
    expect(streamInit.body).toEqual(nonStreamInit.body)
    expect(nonStreamInit.signal).toBe(controller.signal)
    expect(streamInit.signal).toBe(controller.signal)
    expect(JSON.parse(nonStreamInit.body as string)).toMatchObject({
      contents: [{ role: 'user', parts: [{ text: 'Hello' }] }],
      systemInstruction: { parts: [{ text: 'Be helpful.' }] },
      generationConfig: {
        maxOutputTokens: 256,
        temperature: 0.5,
      },
    })
  })

  it('throws unified LLMAPIKeyInvalidException message on both generateResponse and streamResponse', async () => {
    const provider = createProvider('gem-bad')

    for (const rawMessage of [
      'Request failed: API_KEY_INVALID',
      'API key not valid. Please pass a valid API key.',
    ]) {
      global.fetch = jest.fn().mockResolvedValue({
        ok: false,
        status: 400,
        text: async () => rawMessage,
      }) as unknown as typeof fetch

      for (const run of [
        () => provider.generateResponse(model, nonStreamingRequest),
        () => provider.streamResponse(model, streamingRequest),
      ]) {
        await expect(run()).rejects.toThrow(LLMAPIKeyInvalidException)
        await expect(run()).rejects.toThrow(
          'Provider gemini-test API key is invalid. Please update it in settings menu.',
        )
      }
    }
  })

  it('keeps parseRequestMessage inside the try/catch flow on both paths', async () => {
    const provider = createProvider('gem-key')
    const parseSpy = jest
      .spyOn(GeminiProvider, 'parseRequestMessage')
      .mockImplementation(() => {
        throw new Error('API_KEY_INVALID during parse')
      })

    await expect(
      provider.generateResponse(model, nonStreamingRequest),
    ).rejects.toThrow(LLMAPIKeyInvalidException)
    await expect(
      provider.streamResponse(model, streamingRequest),
    ).rejects.toThrow(LLMAPIKeyInvalidException)

    parseSpy.mockRestore()
  })
})

describe('OpenAIAuthenticatedProvider', () => {
  const model: ChatModel = {
    providerType: 'openai',
    providerId: 'openai-test',
    id: 'gpt-test',
    model: 'gpt-5',
    reasoning: { reasoning_effort: 'high' },
  }

  const createProvider = (apiKey?: string) =>
    new OpenAIAuthenticatedProvider({
      type: 'openai',
      id: 'openai-test',
      apiKey,
    })

  it('rejects non-openai models on both paths', async () => {
    const provider = createProvider('sk-openai')

    await expect(
      provider.generateResponse(wrongModel, nonStreamingRequest),
    ).rejects.toThrow('Model is not an OpenAI model')
    await expect(
      provider.streamResponse(wrongModel, streamingRequest),
    ).rejects.toThrow('Model is not an OpenAI model')
  })

  it('throws LLMAPIKeyNotSetException when API key is missing on generateResponse, streamResponse, and getEmbedding', async () => {
    const provider = createProvider('')

    for (const run of [
      () => provider.generateResponse(model, nonStreamingRequest),
      () => provider.streamResponse(model, streamingRequest),
      () => provider.getEmbedding('text-embedding-3-small', 'hello'),
    ]) {
      await expect(run()).rejects.toThrow(LLMAPIKeyNotSetException)
      await expect(run()).rejects.toThrow(
        'Provider openai-test API key is missing. Please set it in settings menu.',
      )
    }
  })

  it('forwards reasoning options and Authorization header on both paths', async () => {
    const provider = createProvider('sk-openai')
    const adapter = (
      provider as unknown as {
        responsesAdapter: {
          generateResponse: jest.Mock
          streamResponse: jest.Mock
        }
      }
    ).responsesAdapter

    adapter.generateResponse = jest
      .fn()
      .mockResolvedValue(mockNonStreamingResponse)
    adapter.streamResponse = jest.fn().mockResolvedValue(emptyStream())

    await provider.generateResponse(model, nonStreamingRequest)
    await provider.streamResponse(model, streamingRequest)

    expect(adapter.generateResponse).toHaveBeenCalledWith(
      {
        ...nonStreamingRequest,
        reasoning_effort: 'high',
        reasoning_summary: 'auto',
      },
      undefined,
      { Authorization: 'Bearer sk-openai' },
    )
    expect(adapter.streamResponse).toHaveBeenCalledWith(
      {
        ...streamingRequest,
        reasoning_effort: 'high',
        reasoning_summary: 'auto',
      },
      undefined,
      { Authorization: 'Bearer sk-openai' },
    )
  })

  it('logs distinct method labels before mapping OpenAI.AuthenticationError', async () => {
    const provider = createProvider('sk-bad')
    const authError = new OpenAI.AuthenticationError(
      401,
      { error: { message: 'Incorrect API key' } },
      'Incorrect API key',
      new Headers(),
    )
    const adapter = (
      provider as unknown as {
        responsesAdapter: {
          generateResponse: jest.Mock
          streamResponse: jest.Mock
        }
      }
    ).responsesAdapter

    adapter.generateResponse = jest.fn().mockRejectedValue(authError)
    adapter.streamResponse = jest.fn().mockRejectedValue(authError)

    const consoleErrorSpy = jest
      .spyOn(console, 'error')
      .mockImplementation(() => {})

    await expect(
      provider.generateResponse(model, nonStreamingRequest),
    ).rejects.toThrow(
      new LLMAPIKeyInvalidException(
        'OpenAI API key is invalid. Please update it in settings menu.',
        authError,
      ),
    )
    expect(consoleErrorSpy).toHaveBeenCalledWith(
      'Error in generateResponse:',
      authError,
    )

    consoleErrorSpy.mockClear()

    await expect(
      provider.streamResponse(model, streamingRequest),
    ).rejects.toThrow(
      new LLMAPIKeyInvalidException(
        'OpenAI API key is invalid. Please update it in settings menu.',
        authError,
      ),
    )
    expect(consoleErrorSpy).toHaveBeenCalledWith(
      'Error in streamResponse:',
      authError,
    )

    consoleErrorSpy.mockRestore()
  })
})

describe('DeepSeekStudioProvider', () => {
  const model: ChatModel = {
    providerType: 'deepseek',
    providerId: 'deepseek-test',
    id: 'deepseek-chat',
    model: 'deepseek-reasoner',
    reasoning: { reasoning_effort: 'high' },
  }

  const createProvider = (apiKey?: string) =>
    new DeepSeekStudioProvider({
      type: 'deepseek',
      id: 'deepseek-test',
      apiKey,
    })

  it('validates model type and API key on both paths', async () => {
    const provider = createProvider('')

    await expect(
      provider.generateResponse(wrongModel, nonStreamingRequest),
    ).rejects.toThrow('Model is not a DeepSeek model')
    await expect(
      provider.streamResponse(wrongModel, streamingRequest),
    ).rejects.toThrow('Model is not a DeepSeek model')

    await expect(
      provider.generateResponse(model, nonStreamingRequest),
    ).rejects.toThrow(
      new LLMAPIKeyNotSetException(
        'Provider deepseek-test API key is missing. Please set it in settings menu.',
      ),
    )
    await expect(
      provider.streamResponse(model, streamingRequest),
    ).rejects.toThrow(
      new LLMAPIKeyNotSetException(
        'Provider deepseek-test API key is missing. Please set it in settings menu.',
      ),
    )
  })

  it('passes formatted requests with reasoning_effort on both paths', async () => {
    const provider = createProvider('ds-key')
    const adapter = (
      provider as unknown as {
        adapter: {
          generateResponse: jest.Mock
          streamResponse: jest.Mock
        }
      }
    ).adapter

    adapter.generateResponse = jest
      .fn()
      .mockResolvedValue(mockNonStreamingResponse)
    adapter.streamResponse = jest.fn().mockResolvedValue(emptyStream())

    await provider.generateResponse(model, nonStreamingRequest)
    await provider.streamResponse(model, streamingRequest)

    expect(adapter.generateResponse).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        model: 'test-model',
        reasoning_effort: 'high',
      }),
      undefined,
    )
    expect(adapter.streamResponse).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        model: 'test-model',
        stream: true,
        reasoning_effort: 'high',
      }),
      undefined,
    )
  })
})

describe('OpenAICompatibleProvider', () => {
  const model: ChatModel = {
    providerType: 'openai-compatible',
    providerId: 'compat-test',
    id: 'compat-model',
    model: 'custom-model',
  }

  const createProvider = (baseUrl: string) =>
    new OpenAICompatibleProvider({
      type: 'openai-compatible',
      id: 'compat-test',
      baseUrl,
    })

  it('validates model type and baseUrl on both paths', async () => {
    const provider = createProvider('')

    await expect(
      provider.generateResponse(wrongModel, nonStreamingRequest),
    ).rejects.toThrow('Model is not an OpenAI Compatible model')
    await expect(
      provider.streamResponse(wrongModel, streamingRequest),
    ).rejects.toThrow('Model is not an OpenAI Compatible model')

    await expect(
      provider.generateResponse(model, nonStreamingRequest),
    ).rejects.toThrow(
      new LLMBaseUrlNotSetException(
        'Provider compat-test base URL is missing. Please set it in settings menu.',
      ),
    )
    await expect(
      provider.streamResponse(model, streamingRequest),
    ).rejects.toThrow(
      new LLMBaseUrlNotSetException(
        'Provider compat-test base URL is missing. Please set it in settings menu.',
      ),
    )
  })

  it('passes formatted requests on both paths', async () => {
    const provider = createProvider('https://compat.example/v1')
    const adapter = (
      provider as unknown as {
        adapter: {
          generateResponse: jest.Mock
          streamResponse: jest.Mock
        }
      }
    ).adapter

    adapter.generateResponse = jest
      .fn()
      .mockResolvedValue(mockNonStreamingResponse)
    adapter.streamResponse = jest.fn().mockResolvedValue(emptyStream())

    await provider.generateResponse(model, nonStreamingRequest)
    await provider.streamResponse(model, streamingRequest)

    expect(adapter.generateResponse).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        model: 'test-model',
        messages: nonStreamingRequest.messages,
      }),
      undefined,
    )
    expect(adapter.streamResponse).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        model: 'test-model',
        stream: true,
        messages: streamingRequest.messages,
      }),
      undefined,
    )
  })
})

describe('PerplexityProvider', () => {
  const model: ChatModel = {
    providerType: 'perplexity',
    providerId: 'perplexity-test',
    id: 'sonar-test',
    model: 'sonar-pro',
    web_search_options: { search_context_size: 'medium' },
  }

  const createProvider = (apiKey?: string) =>
    new PerplexityProvider({
      type: 'perplexity',
      id: 'perplexity-test',
      apiKey,
    })

  it('validates model type and API key on both paths', async () => {
    const provider = createProvider('')

    await expect(
      provider.generateResponse(wrongModel, nonStreamingRequest),
    ).rejects.toThrow('Model is not a Perplexity model')
    await expect(
      provider.streamResponse(wrongModel, streamingRequest),
    ).rejects.toThrow('Model is not a Perplexity model')

    await expect(
      provider.generateResponse(model, nonStreamingRequest),
    ).rejects.toThrow(
      new LLMAPIKeyNotSetException(
        'Provider perplexity-test API key is missing. Please set it in settings menu.',
      ),
    )
    await expect(
      provider.streamResponse(model, streamingRequest),
    ).rejects.toThrow(
      new LLMAPIKeyNotSetException(
        'Provider perplexity-test API key is missing. Please set it in settings menu.',
      ),
    )
  })

  it('passes web_search_options on both paths', async () => {
    const provider = createProvider('pplx-key')
    const adapter = (
      provider as unknown as {
        adapter: {
          generateResponse: jest.Mock
          streamResponse: jest.Mock
        }
      }
    ).adapter

    adapter.generateResponse = jest
      .fn()
      .mockResolvedValue(mockNonStreamingResponse)
    adapter.streamResponse = jest.fn().mockResolvedValue(emptyStream())

    await provider.generateResponse(model, nonStreamingRequest)
    await provider.streamResponse(model, streamingRequest)

    expect(adapter.generateResponse).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        model: 'test-model',
        web_search_options: { search_context_size: 'medium' },
      }),
      undefined,
    )
    expect(adapter.streamResponse).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        model: 'test-model',
        stream: true,
        web_search_options: { search_context_size: 'medium' },
      }),
      undefined,
    )
  })
})
