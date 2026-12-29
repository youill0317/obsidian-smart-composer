import { ChatModel } from '../../types/chat-model.types'
import {
  LLMRequestNonStreaming,
  LLMRequestStreaming,
} from '../../types/llm/request'

import {
  LLMAPIKeyInvalidException,
  LLMAPIKeyNotSetException,
  LLMRateLimitExceededException,
} from './exception'
import { GeminiProvider } from './gemini'

function createSseStream(events: unknown[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder()
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const event of events) {
        controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`))
      }
      controller.close()
    },
  })
}

describe('GeminiProvider direct REST and SSE client', () => {
  const originalFetch = global.fetch

  afterEach(() => {
    global.fetch = originalFetch
    jest.restoreAllMocks()
  })

  const baseModel: ChatModel = {
    providerType: 'gemini',
    providerId: 'gemini-unit',
    id: 'gemini-2.5-flash',
    model: 'gemini-2.5-flash',
    thinking: {
      thinking_level: 'high',
    },
  }

  it('normalizes custom baseUrl trailing slashes and model paths, and sends x-goog-api-key', async () => {
    const fetchMock = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        candidates: [
          {
            content: { parts: [{ text: 'Hello from proxy' }] },
            finishReason: 'STOP',
          },
        ],
        usageMetadata: {
          promptTokenCount: 10,
          candidatesTokenCount: 5,
          totalTokenCount: 15,
          cachedContentTokenCount: 2,
        },
      }),
    })
    global.fetch = fetchMock

    const provider = new GeminiProvider({
      id: 'gemini-unit',
      type: 'gemini',
      apiKey: 'secret-key',
      baseUrl: 'https://proxy.example.com/gemini///',
    })

    const request: LLMRequestNonStreaming = {
      model: 'models/gemini-2.5-flash',
      messages: [
        { role: 'system', content: 'System rule 1' },
        { role: 'system', content: 'System rule 2' },
        { role: 'user', content: 'Ping' },
      ],
      max_tokens: 512,
      temperature: 0.3,
      top_p: 0.9,
      presence_penalty: 0.1,
      frequency_penalty: 0.2,
      stream: false,
    }

    const response = await provider.generateResponse(baseModel, request)

    expect(fetchMock).toHaveBeenCalledWith(
      'https://proxy.example.com/gemini/v1beta/models/gemini-2.5-flash:generateContent',
      expect.objectContaining({
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': 'secret-key',
        },
      }),
    )

    const body = JSON.parse(
      (fetchMock.mock.calls[0][1] as RequestInit).body as string,
    )
    expect(body).toEqual({
      contents: [{ role: 'user', parts: [{ text: 'Ping' }] }],
      systemInstruction: { parts: [{ text: 'System rule 1\nSystem rule 2' }] },
      generationConfig: {
        maxOutputTokens: 512,
        temperature: 0.3,
        topP: 0.9,
        presencePenalty: 0.1,
        frequencyPenalty: 0.2,
        thinkingConfig: {
          includeThoughts: true,
          thinkingLevel: 'HIGH',
        },
      },
    })

    expect(response.choices[0].message.content).toBe('Hello from proxy')
    expect(response.choices[0].finish_reason).toBe('STOP')
    expect(response.usage).toEqual({
      prompt_tokens: 10,
      completion_tokens: 5,
      total_tokens: 15,
      cache_read_tokens: 2,
    })
  })

  it('strips additionalProperties from tool schemas and parses tool calls, thoughts, thoughtSignature, and groundingMetadata', async () => {
    const fetchMock = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        candidates: [
          {
            content: {
              role: 'model',
              parts: [
                { text: 'Let me check the weather.', thought: true },
                { text: 'Checking now.' },
                {
                  functionCall: {
                    id: 'call-1',
                    name: 'get_weather',
                    args: { city: 'Seoul' },
                  },
                  thoughtSignature: 'sig-fc-1',
                },
                {
                  functionCall: {
                    id: 'call-2',
                    name: 'get_time',
                    args: { tz: 'Asia/Seoul' },
                  },
                },
              ],
            },
            finishReason: 'STOP',
            groundingMetadata: {
              webSearchQueries: ['Seoul weather'],
              groundingChunks: [{ web: { uri: 'https://example.com' } }],
            },
          },
        ],
      }),
    })
    global.fetch = fetchMock

    const provider = new GeminiProvider({
      id: 'gemini-unit',
      type: 'gemini',
      apiKey: 'gem-key',
    })

    const request: LLMRequestNonStreaming = {
      model: 'gemini-2.5-flash',
      messages: [{ role: 'user', content: 'Weather in Seoul?' }],
      tools: [
        {
          type: 'function',
          function: {
            name: 'get_weather',
            description: 'Fetch weather',
            parameters: {
              type: 'object',
              additionalProperties: false,
              properties: {
                city: {
                  type: 'string',
                  additionalProperties: false,
                },
              },
            } as NonNullable<
              LLMRequestNonStreaming['tools']
            >[number]['function']['parameters'],
          },
        },
      ],
      stream: false,
    }

    const response = await provider.generateResponse(baseModel, request)

    const body = JSON.parse(
      (fetchMock.mock.calls[0][1] as RequestInit).body as string,
    )
    expect(body.tools).toEqual([
      {
        functionDeclarations: [
          {
            name: 'get_weather',
            description: 'Fetch weather',
            parameters: {
              type: 'OBJECT',
              properties: {
                city: {
                  type: 'string',
                },
              },
            },
          },
        ],
      },
    ])

    const message = response.choices[0].message
    expect(message.content).toBe('Checking now.')
    expect(message.reasoning).toBe('Let me check the weather.')
    expect(message.providerMetadata).toEqual({
      gemini: { thoughtSignature: 'sig-fc-1' },
    })
    expect(message.tool_calls).toEqual([
      {
        id: 'call-1',
        type: 'function',
        function: {
          name: 'get_weather',
          arguments: JSON.stringify({ city: 'Seoul' }),
        },
      },
      {
        id: 'call-2',
        type: 'function',
        function: {
          name: 'get_time',
          arguments: JSON.stringify({ tz: 'Asia/Seoul' }),
        },
      },
    ])
  })

  it('preserves top-level required, parameter description, and nested required fields while stripping additionalProperties', () => {
    const cliTool = GeminiProvider.parseRequestTool({
      type: 'function',
      function: {
        name: 'sc_cli_execute',
        description: 'Execute registered CLI',
        parameters: {
          type: 'object',
          properties: {
            cliId: { type: 'string', enum: ['rg'] },
            description: { type: 'string' },
            args: { type: 'array', items: { type: 'string' } },
            stdin: { type: 'string' },
          },
          required: ['cliId', 'description', 'args'],
          additionalProperties: false,
        } as NonNullable<
          LLMRequestNonStreaming['tools']
        >[number]['function']['parameters'],
      },
    })

    expect(cliTool).toEqual({
      functionDeclarations: [
        {
          name: 'sc_cli_execute',
          description: 'Execute registered CLI',
          parameters: {
            type: 'OBJECT',
            properties: {
              cliId: { type: 'string', enum: ['rg'] },
              description: { type: 'string' },
              args: { type: 'array', items: { type: 'string' } },
              stdin: { type: 'string' },
            },
            required: ['cliId', 'description', 'args'],
          },
        },
      ],
    })

    const mcpTool = GeminiProvider.parseRequestTool({
      type: 'function',
      function: {
        name: 'search_notes',
        description: 'Search vault notes',
        parameters: {
          type: 'object',
          description: 'Parameters for searching vault notes',
          additionalProperties: false,
          properties: {
            query: { type: 'string' },
            filter: {
              type: 'object',
              description: 'Optional filter criteria',
              additionalProperties: false,
              properties: {
                folder: { type: 'string' },
                tag: { type: 'string' },
              },
              required: ['folder'],
            },
          },
          required: ['query'],
        } as NonNullable<
          LLMRequestNonStreaming['tools']
        >[number]['function']['parameters'],
      },
    })

    expect(mcpTool).toEqual({
      functionDeclarations: [
        {
          name: 'search_notes',
          description: 'Search vault notes',
          parameters: {
            type: 'OBJECT',
            description: 'Parameters for searching vault notes',
            properties: {
              query: { type: 'string' },
              filter: {
                type: 'object',
                description: 'Optional filter criteria',
                properties: {
                  folder: { type: 'string' },
                  tag: { type: 'string' },
                },
                required: ['folder'],
              },
            },
            required: ['query'],
          },
        },
      ],
    })
  })

  it('omits required when undefined, empty, or non-array and omits non-string parameter descriptions', () => {
    const emptyRequiredTool = GeminiProvider.parseRequestTool({
      type: 'function',
      function: {
        name: 'list_items',
        description: 'List items',
        parameters: {
          type: 'object',
          properties: {
            limit: { type: 'number' },
          },
          required: [],
        },
      },
    })

    expect(emptyRequiredTool).toEqual({
      functionDeclarations: [
        {
          name: 'list_items',
          description: 'List items',
          parameters: {
            type: 'OBJECT',
            properties: {
              limit: { type: 'number' },
            },
          },
        },
      ],
    })
    expect(
      emptyRequiredTool.functionDeclarations?.[0].parameters,
    ).not.toHaveProperty('required')

    const invalidFieldsTool = GeminiProvider.parseRequestTool({
      type: 'function',
      function: {
        name: 'ping',
        parameters: {
          type: 'object',
          properties: {},
          required: 'not-an-array' as unknown as string[],
          description: 123 as unknown as string,
        },
      },
    })

    expect(invalidFieldsTool).toEqual({
      functionDeclarations: [
        {
          name: 'ping',
          description: undefined,
          parameters: {
            type: 'OBJECT',
            properties: {},
          },
        },
      ],
    })
  })

  it('extracts thoughtSignature from the last part when no function calls exist and round-trips it in subsequent assistant turns', () => {
    const parsed = GeminiProvider.parseNonStreamingResponse(
      {
        candidates: [
          {
            content: {
              parts: [
                { text: 'Thinking...', thought: true },
                { text: 'Final answer.', thoughtSignature: 'sig-text-last' },
              ],
            },
            finishReason: 'STOP',
          },
        ],
      },
      'gemini-2.5-flash',
      'msg-1',
    )

    expect(parsed.choices[0].message.content).toBe('Final answer.')
    expect(parsed.choices[0].message.reasoning).toBe('Thinking...')
    expect(parsed.choices[0].message.providerMetadata).toEqual({
      gemini: { thoughtSignature: 'sig-text-last' },
    })

    const roundTrippedText = GeminiProvider.parseRequestMessage({
      role: 'assistant',
      content: 'Final answer.',
      providerMetadata: parsed.choices[0].message.providerMetadata,
    })
    expect(roundTrippedText).toEqual({
      role: 'model',
      parts: [{ text: 'Final answer.', thoughtSignature: 'sig-text-last' }],
    })

    const roundTrippedTool = GeminiProvider.parseRequestMessage({
      role: 'assistant',
      content: 'Calling tool',
      tool_calls: [
        { id: 'c1', name: 'search', arguments: '{"q":"obsidian"}' },
        { id: 'c2', name: 'open', arguments: '{"path":"a.md"}' },
      ],
      providerMetadata: { gemini: { thoughtSignature: 'sig-fc-roundtrip' } },
    })
    expect(roundTrippedTool).toEqual({
      role: 'model',
      parts: [
        { text: 'Calling tool' },
        {
          functionCall: { name: 'search', args: { q: 'obsidian' } },
          thoughtSignature: 'sig-fc-roundtrip',
        },
        {
          functionCall: { name: 'open', args: { path: 'a.md' } },
        },
      ],
    })
  })

  it('streams SSE chunks with thoughts, main text, tool calls, thoughtSignature, and groundingMetadata', async () => {
    const sseBody = createSseStream([
      {
        candidates: [
          {
            content: {
              parts: [{ text: 'Step 1 reasoning.', thought: true }],
            },
          },
        ],
      },
      {
        candidates: [
          {
            content: {
              parts: [{ text: 'Hello ' }],
            },
            groundingMetadata: {
              webSearchQueries: ['hello'],
            },
          },
        ],
      },
      {
        candidates: [
          {
            content: {
              parts: [
                {
                  functionCall: {
                    id: 'stream-fc-1',
                    name: 'lookup',
                    args: { id: 42 },
                  },
                  thoughtSignature: 'sig-stream-1',
                },
              ],
            },
            finishReason: 'STOP',
          },
        ],
        usageMetadata: {
          promptTokenCount: 20,
          candidatesTokenCount: 10,
          totalTokenCount: 30,
        },
      },
    ])

    const fetchMock = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      body: sseBody,
    })
    global.fetch = fetchMock

    const provider = new GeminiProvider({
      id: 'gemini-unit',
      type: 'gemini',
      apiKey: 'stream-key',
    })

    const request: LLMRequestStreaming = {
      model: 'gemini-2.5-flash',
      messages: [{ role: 'user', content: 'Stream test' }],
      stream: true,
    }

    const controller = new AbortController()
    const stream = await provider.streamResponse(baseModel, request, {
      signal: controller.signal,
    })

    expect(fetchMock).toHaveBeenCalledWith(
      'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:streamGenerateContent?alt=sse',
      expect.objectContaining({
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': 'stream-key',
        },
        signal: controller.signal,
      }),
    )

    const chunks = []
    for await (const chunk of stream) {
      chunks.push(chunk)
    }

    expect(chunks).toHaveLength(3)
    expect(chunks[0].choices[0].delta).toMatchObject({
      content: null,
      reasoning: 'Step 1 reasoning.',
    })
    expect(chunks[1].choices[0].delta).toMatchObject({
      content: 'Hello ',
      reasoning: undefined,
    })
    expect(chunks[2].choices[0].finish_reason).toBe('STOP')
    expect(chunks[2].choices[0].delta).toMatchObject({
      content: null,
      providerMetadata: { gemini: { thoughtSignature: 'sig-stream-1' } },
      tool_calls: [
        {
          index: 0,
          id: 'stream-fc-1',
          type: 'function',
          function: {
            name: 'lookup',
            arguments: JSON.stringify({ id: 42 }),
          },
        },
      ],
    })
    expect(chunks[2].usage).toEqual({
      prompt_tokens: 20,
      completion_tokens: 10,
      total_tokens: 30,
    })
  })

  it('propagates AbortSignal cancellation on generateResponse and streamResponse', async () => {
    const abortError = new DOMException('Aborted', 'AbortError')
    const fetchMock = jest
      .fn()
      .mockImplementation((_url, init: RequestInit) => {
        if (init.signal?.aborted) {
          return Promise.reject(abortError)
        }
        return new Promise((_resolve, reject) => {
          init.signal?.addEventListener('abort', () => reject(abortError), {
            once: true,
          })
        })
      })
    global.fetch = fetchMock

    const provider = new GeminiProvider({
      id: 'gemini-unit',
      type: 'gemini',
      apiKey: 'gem-key',
    })

    const controller = new AbortController()
    controller.abort()

    await expect(
      provider.generateResponse(
        baseModel,
        {
          model: 'gemini-2.5-flash',
          messages: [{ role: 'user', content: 'Hi' }],
          stream: false,
        },
        { signal: controller.signal },
      ),
    ).rejects.toThrow('Aborted')

    await expect(
      provider.streamResponse(
        baseModel,
        {
          model: 'gemini-2.5-flash',
          messages: [{ role: 'user', content: 'Hi' }],
          stream: true,
        },
        { signal: controller.signal },
      ),
    ).rejects.toThrow('Aborted')
  })

  it('fetches context window via GET /v1beta/models/{id} with 3000 ms timeout', async () => {
    const timeoutController = new AbortController()
    const timeoutSpy = jest
      .spyOn(AbortSignal, 'timeout')
      .mockReturnValue(timeoutController.signal)

    const fetchMock = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        name: 'models/gemini-context-test',
        inputTokenLimit: 1_048_576,
      }),
    })
    global.fetch = fetchMock

    const provider = new GeminiProvider({
      id: 'gemini-ctx-unit',
      type: 'gemini',
      apiKey: 'ctx-key',
      baseUrl: 'https://custom.gemini.local/',
    })

    const limit = await provider.getContextWindow('gemini-context-test')

    expect(timeoutSpy).toHaveBeenCalledWith(3000)
    expect(fetchMock).toHaveBeenCalledWith(
      'https://custom.gemini.local/v1beta/models/gemini-context-test',
      expect.objectContaining({
        method: 'GET',
        headers: {
          'x-goog-api-key': 'ctx-key',
        },
        signal: timeoutController.signal,
      }),
    )
    expect(limit).toBe(1_048_576)
  })

  it('supports single getEmbedding with outputDimensionality via :batchEmbedContents', async () => {
    const fetchMock = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        embeddings: [{ values: [0.5, 0.6, 0.7] }],
      }),
    })
    global.fetch = fetchMock

    const provider = new GeminiProvider({
      id: 'gemini-unit',
      type: 'gemini',
      apiKey: 'embed-key',
    })

    const vector = await provider.getEmbedding(
      'models/gemini-embedding-001',
      'hello world',
      { dimensions: 3 },
    )

    expect(fetchMock).toHaveBeenCalledWith(
      'https://generativelanguage.googleapis.com/v1beta/models/gemini-embedding-001:batchEmbedContents',
      expect.objectContaining({
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': 'embed-key',
        },
        body: JSON.stringify({
          requests: [
            {
              model: 'models/gemini-embedding-001',
              content: { parts: [{ text: 'hello world' }] },
              outputDimensionality: 3,
            },
          ],
        }),
      }),
    )
    expect(vector).toEqual([0.5, 0.6, 0.7])
  })

  it('maps missing API key, API_KEY_INVALID, and HTTP 429 on embeddings', async () => {
    const noKeyProvider = new GeminiProvider({
      id: 'gemini-unit',
      type: 'gemini',
      apiKey: '',
    })
    await expect(
      noKeyProvider.getEmbedding('gemini-embedding-001', 'hi'),
    ).rejects.toBeInstanceOf(LLMAPIKeyNotSetException)

    const provider = new GeminiProvider({
      id: 'gemini-unit',
      type: 'gemini',
      apiKey: 'bad-key',
    })

    global.fetch = jest.fn().mockResolvedValue({
      ok: false,
      status: 400,
      text: async () =>
        JSON.stringify({
          error: {
            code: 400,
            message: 'API key not valid. Please pass a valid API key.',
            status: 'INVALID_ARGUMENT',
            details: [{ reason: 'API_KEY_INVALID' }],
          },
        }),
    })

    await expect(
      provider.generateResponse(baseModel, {
        model: 'gemini-2.5-flash',
        messages: [{ role: 'user', content: 'Hi' }],
        stream: false,
      }),
    ).rejects.toBeInstanceOf(LLMAPIKeyInvalidException)

    global.fetch = jest.fn().mockResolvedValue({
      ok: false,
      status: 429,
      text: async () => '{"error":{"message":"Resource exhausted"}}',
    })

    await expect(
      provider.getEmbedding('gemini-embedding-001', 'hi'),
    ).rejects.toBeInstanceOf(LLMRateLimitExceededException)
  })

  it('validates supported image MIME types in parseRequestMessage', () => {
    expect(() =>
      GeminiProvider.parseRequestMessage({
        role: 'user',
        content: [
          {
            type: 'image_url',
            image_url: { url: 'data:image/gif;base64,R0lGODlhAQABAAAAACw=' },
          },
        ],
      }),
    ).toThrow('Gemini does not support image type image/gif')
  })
})
