import Anthropic from '@anthropic-ai/sdk'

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
import { AuthenticationError } from './openaiClient'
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

describe('AnthropicProvider', () => {
  const model: ChatModel = {
    providerType: 'anthropic',
    providerId: 'anthropic-test',
    id: 'claude-test',
    model: 'claude-sonnet-4-5',
  }

  const createProvider = (apiKey?: string) =>
    new AnthropicProvider({
      type: 'anthropic',
      id: 'anthropic-test',
      apiKey,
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

  it('maps Anthropic.AuthenticationError on both generateResponse and streamResponse', async () => {
    const provider = createProvider('sk-ant-bad')
    const authError = new Anthropic.AuthenticationError(
      401,
      { error: { message: 'invalid x-api-key' } },
      'invalid x-api-key',
      {},
    )

    const client = (
      provider as unknown as {
        client: {
          messages: {
            stream: jest.Mock
            create: jest.Mock
          }
        }
      }
    ).client
    client.messages.stream = jest.fn(() => ({
      finalMessage: jest.fn().mockRejectedValue(authError),
    }))
    client.messages.create = jest.fn().mockRejectedValue(authError)

    await expect(
      provider.generateResponse(model, nonStreamingRequest),
    ).rejects.toThrow(
      new LLMAPIKeyInvalidException(
        'Provider anthropic-test API key is invalid. Please update it in settings menu.',
        authError,
      ),
    )

    await expect(
      provider.streamResponse(model, streamingRequest),
    ).rejects.toThrow(
      new LLMAPIKeyInvalidException(
        'Provider anthropic-test API key is invalid. Please update it in settings menu.',
        authError,
      ),
    )
  })

  it('preserves CORS organization guidance on both generateResponse and streamResponse', async () => {
    const provider = createProvider('sk-ant-cors')
    const corsError = new Anthropic.AuthenticationError(
      401,
      {
        error: {
          message: 'CORS requests are not allowed for this Organization',
        },
      },
      'CORS requests are not allowed for this Organization',
      {},
    )

    const client = (
      provider as unknown as {
        client: {
          messages: {
            stream: jest.Mock
            create: jest.Mock
          }
        }
      }
    ).client
    client.messages.stream = jest.fn(() => ({
      finalMessage: jest.fn().mockRejectedValue(corsError),
    }))
    client.messages.create = jest.fn().mockRejectedValue(corsError)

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

  it('passes compaction=false for generateResponse and compaction=true for streamResponse', async () => {
    const provider = createProvider('sk-ant-valid')
    const buildRequestSpy = jest.spyOn(AnthropicProvider, 'buildRequest')
    const client = (
      provider as unknown as {
        client: {
          messages: {
            stream: jest.Mock
            create: jest.Mock
          }
        }
      }
    ).client

    client.messages.stream = jest.fn(() => ({
      finalMessage: jest.fn().mockResolvedValue({
        id: 'msg-1',
        model: 'claude-sonnet-4-5',
        content: [{ type: 'text', text: 'Hello!' }],
        stop_reason: 'end_turn',
        usage: { input_tokens: 10, output_tokens: 5 },
      }),
    }))
    client.messages.create = jest.fn().mockResolvedValue(
      (async function* () {
        // empty SDK stream
      })(),
    )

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

    buildRequestSpy.mockRestore()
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

  it('logs distinct method labels before mapping AuthenticationError', async () => {
    const provider = createProvider('sk-bad')
    const authError = new AuthenticationError(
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
