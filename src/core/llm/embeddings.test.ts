import { ChatModel } from '../../types/chat-model.types'
import {
  LLMOptions,
  LLMRequestNonStreaming,
  LLMRequestStreaming,
} from '../../types/llm/request'
import {
  LLMResponseNonStreaming,
  LLMResponseStreaming,
} from '../../types/llm/response'
import { LLMProvider } from '../../types/provider.types'

import { BaseLLMProvider, ProviderEmbeddingOptions } from './base'
import {
  LLMAPIKeyInvalidException,
  LLMAPIKeyNotSetException,
  LLMRateLimitExceededException,
} from './exception'
import { GeminiProvider } from './gemini'
import { LmStudioProvider } from './lmStudioProvider'
import { OllamaProvider } from './ollama'
import { OpenAIAuthenticatedProvider } from './openai'
import { OpenAICompatibleProvider } from './openaiCompatibleProvider'
import { VoyageProvider } from './voyageProvider'

class StubSingleEmbeddingProvider extends BaseLLMProvider<
  Extract<LLMProvider, { type: 'openai' }>
> {
  public inFlight = 0
  public maxInFlight = 0
  public calls: string[] = []

  constructor(
    private readonly handler: (
      text: string,
      options?: ProviderEmbeddingOptions,
    ) => Promise<number[]>,
  ) {
    super({ id: 'stub', type: 'openai', apiKey: 'test-key' })
  }

  async generateResponse(
    _model: ChatModel,
    _request: LLMRequestNonStreaming,
    _options?: LLMOptions,
  ): Promise<LLMResponseNonStreaming> {
    throw new Error('not implemented')
  }

  async streamResponse(
    _model: ChatModel,
    _request: LLMRequestStreaming,
    _options?: LLMOptions,
  ): Promise<AsyncIterable<LLMResponseStreaming>> {
    throw new Error('not implemented')
  }

  async getEmbedding(
    _model: string,
    text: string,
    options?: ProviderEmbeddingOptions,
  ): Promise<number[]> {
    this.calls.push(text)
    this.inFlight += 1
    this.maxInFlight = Math.max(this.maxInFlight, this.inFlight)
    try {
      return await this.handler(text, options)
    } finally {
      this.inFlight -= 1
    }
  }
}

describe('BaseLLMProvider.getEmbeddings default fallback', () => {
  it('returns empty array without calling getEmbedding for empty input', async () => {
    const provider = new StubSingleEmbeddingProvider(async () => [1, 2])
    await expect(provider.getEmbeddings('m', [])).resolves.toEqual([])
    expect(provider.calls).toEqual([])
  })

  it('preserves input order and bounds concurrency to 4', async () => {
    const texts = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h']
    const provider = new StubSingleEmbeddingProvider(async (text) => {
      const idx = texts.indexOf(text)
      // Reverse delay so later items resolve before earlier items
      await new Promise((resolve) => setTimeout(resolve, (8 - idx) * 2))
      return [idx, idx * 10]
    })

    const result = await provider.getEmbeddings('m', texts, { dimensions: 2 })
    expect(result).toEqual(texts.map((_, idx) => [idx, idx * 10]))
    expect(provider.maxInFlight).toBeLessThanOrEqual(4)
    expect(provider.maxInFlight).toBeGreaterThan(1)
  })

  it('stops dispatching after the first rejection, waits for active workers to settle, and rethrows the first error', async () => {
    const texts = ['t0', 't1', 't2', 't3', 't4', 't5', 't6', 't7']
    const firstErr = new Error('first embedding failure')
    const secondErr = new Error('second embedding failure')
    let settledSiblings = 0

    const provider = new StubSingleEmbeddingProvider(async (text) => {
      if (text === 't0') {
        await new Promise((resolve) => setTimeout(resolve, 5))
        throw firstErr
      }
      if (text === 't1') {
        await new Promise((resolve) => setTimeout(resolve, 25))
        settledSiblings += 1
        throw secondErr
      }
      await new Promise((resolve) => setTimeout(resolve, 20))
      settledSiblings += 1
      return [1, 2]
    })

    await expect(provider.getEmbeddings('m', texts)).rejects.toThrow(firstErr)

    expect(provider.calls).toEqual(['t0', 't1', 't2', 't3'])
    expect(settledSiblings).toBe(3)
    expect(provider.inFlight).toBe(0)
  })
})

describe('OpenAIAuthenticatedProvider.getEmbeddings', () => {
  it('returns vectors sorted by index and forwards dimensions', async () => {
    const provider = new OpenAIAuthenticatedProvider({
      id: 'openai',
      type: 'openai',
      apiKey: 'sk-test',
    })
    const createMock = jest.fn().mockResolvedValue({
      data: [
        { index: 2, embedding: [3, 3] },
        { index: 0, embedding: [1, 1] },
        { index: 1, embedding: [2, 2] },
      ],
    })
    ;(
      provider as unknown as {
        client: { embeddings: { create: jest.Mock } }
      }
    ).client.embeddings.create = createMock

    const result = await provider.getEmbeddings(
      'text-embedding-3-small',
      ['first', 'second', 'third'],
      { dimensions: 2 },
    )

    expect(createMock).toHaveBeenCalledWith({
      model: 'text-embedding-3-small',
      input: ['first', 'second', 'third'],
      dimensions: 2,
    })
    expect(result).toEqual([
      [1, 1],
      [2, 2],
      [3, 3],
    ])
  })

  it('handles empty input cleanly without making a request', async () => {
    const provider = new OpenAIAuthenticatedProvider({
      id: 'openai',
      type: 'openai',
      apiKey: 'sk-test',
    })
    const createMock = jest.fn()
    ;(
      provider as unknown as {
        client: { embeddings: { create: jest.Mock } }
      }
    ).client.embeddings.create = createMock

    await expect(
      provider.getEmbeddings('text-embedding-3-small', []),
    ).resolves.toEqual([])
    expect(createMock).not.toHaveBeenCalled()
  })

  it('throws LLMAPIKeyNotSetException when api key is missing', async () => {
    const provider = new OpenAIAuthenticatedProvider({
      id: 'openai',
      type: 'openai',
      apiKey: '',
    })
    await expect(
      provider.getEmbeddings('text-embedding-3-small', ['hello']),
    ).rejects.toBeInstanceOf(LLMAPIKeyNotSetException)
  })

  it('maps HTTP 429 to LLMRateLimitExceededException', async () => {
    const provider = new OpenAIAuthenticatedProvider({
      id: 'openai',
      type: 'openai',
      apiKey: 'sk-test',
    })
    ;(
      provider as unknown as {
        client: { embeddings: { create: jest.Mock } }
      }
    ).client.embeddings.create = jest.fn().mockRejectedValue({ status: 429 })

    await expect(
      provider.getEmbeddings('text-embedding-3-small', ['hello']),
    ).rejects.toBeInstanceOf(LLMRateLimitExceededException)
  })
})

describe('GeminiProvider.getEmbeddings', () => {
  const originalFetch = global.fetch

  afterEach(() => {
    global.fetch = originalFetch
  })

  it('returns vectors in input order and forwards outputDimensionality', async () => {
    const fetchMock = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        embeddings: [{ values: [0.1, 0.2] }, { values: [0.3, 0.4] }],
      }),
    })
    global.fetch = fetchMock

    const provider = new GeminiProvider({
      id: 'gemini',
      type: 'gemini',
      apiKey: 'gem-test',
    })

    const result = await provider.getEmbeddings(
      'gemini-embedding-001',
      ['alpha', 'beta'],
      { dimensions: 2 },
    )

    expect(fetchMock).toHaveBeenCalledWith(
      'https://generativelanguage.googleapis.com/v1beta/models/gemini-embedding-001:batchEmbedContents',
      expect.objectContaining({
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': 'gem-test',
        },
        body: JSON.stringify({
          requests: [
            {
              model: 'models/gemini-embedding-001',
              content: { parts: [{ text: 'alpha' }] },
              outputDimensionality: 2,
            },
            {
              model: 'models/gemini-embedding-001',
              content: { parts: [{ text: 'beta' }] },
              outputDimensionality: 2,
            },
          ],
        }),
      }),
    )
    expect(result).toEqual([
      [0.1, 0.2],
      [0.3, 0.4],
    ])
  })

  it('handles empty input cleanly without making a request', async () => {
    const fetchMock = jest.fn()
    global.fetch = fetchMock

    const provider = new GeminiProvider({
      id: 'gemini',
      type: 'gemini',
      apiKey: 'gem-test',
    })

    await expect(
      provider.getEmbeddings('gemini-embedding-001', []),
    ).resolves.toEqual([])
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('maps HTTP 429 to LLMRateLimitExceededException', async () => {
    global.fetch = jest.fn().mockResolvedValue({
      ok: false,
      status: 429,
      text: async () =>
        JSON.stringify({ error: { message: 'Quota exceeded' } }),
    })

    const provider = new GeminiProvider({
      id: 'gemini',
      type: 'gemini',
      apiKey: 'gem-test',
    })

    await expect(
      provider.getEmbeddings('gemini-embedding-001', ['alpha']),
    ).rejects.toBeInstanceOf(LLMRateLimitExceededException)
  })
})

describe('VoyageProvider.getEmbeddings', () => {
  const originalFetch = global.fetch

  afterEach(() => {
    global.fetch = originalFetch
  })

  it('posts array input, sorts by index, and validates dimensions', async () => {
    const fetchMock = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        data: [
          { index: 1, embedding: [2, 2] },
          { index: 0, embedding: [1, 1] },
        ],
      }),
    })
    global.fetch = fetchMock

    const provider = new VoyageProvider({
      id: 'voyage',
      type: 'voyage',
      apiKey: 'voyage-key',
      baseUrl: 'https://api.voyageai.com/v1/',
    })

    const result = await provider.getEmbeddings('voyage-3', ['one', 'two'], {
      purpose: 'document',
      dimensions: 2,
    })

    expect(fetchMock).toHaveBeenCalledWith(
      'https://api.voyageai.com/v1/embeddings',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({
          input: ['one', 'two'],
          model: 'voyage-3',
          input_type: 'document',
          output_dimension: 2,
        }),
      }),
    )
    expect(result).toEqual([
      [1, 1],
      [2, 2],
    ])
  })

  it('handles empty input cleanly without calling fetch', async () => {
    const fetchMock = jest.fn()
    global.fetch = fetchMock

    const provider = new VoyageProvider({
      id: 'voyage',
      type: 'voyage',
      apiKey: 'voyage-key',
    })

    await expect(provider.getEmbeddings('voyage-3', [])).resolves.toEqual([])
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('maps HTTP 429 to LLMRateLimitExceededException and 401 to LLMAPIKeyInvalidException', async () => {
    const provider = new VoyageProvider({
      id: 'voyage',
      type: 'voyage',
      apiKey: 'voyage-key',
    })

    global.fetch = jest.fn().mockResolvedValue({
      ok: false,
      status: 429,
    })
    await expect(
      provider.getEmbeddings('voyage-3', ['one']),
    ).rejects.toBeInstanceOf(LLMRateLimitExceededException)

    global.fetch = jest.fn().mockResolvedValue({
      ok: false,
      status: 401,
    })
    await expect(
      provider.getEmbeddings('voyage-3', ['one']),
    ).rejects.toBeInstanceOf(LLMAPIKeyInvalidException)
  })

  it('handles valid single and batch responses with missing index fields', async () => {
    const provider = new VoyageProvider({
      id: 'voyage',
      type: 'voyage',
      apiKey: 'voyage-key',
    })

    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        data: [{ embedding: [0.25, -0.5] }],
      }),
    })
    await expect(provider.getEmbedding('voyage-4', 'single')).resolves.toEqual([
      0.25, -0.5,
    ])

    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        data: [{ embedding: [1, 2] }, { embedding: [3, 4] }],
      }),
    })
    await expect(
      provider.getEmbeddings('voyage-4', ['first', 'second']),
    ).resolves.toEqual([
      [1, 2],
      [3, 4],
    ])
  })

  it.each([
    { name: 'null root', payload: null },
    { name: 'missing data', payload: {} },
    { name: 'non-array data', payload: { data: 'invalid' } },
    { name: 'null item', payload: { data: [null] } },
    {
      name: 'string index',
      payload: { data: [{ index: '0', embedding: [1, 2] }] },
    },
    {
      name: 'NaN index',
      payload: { data: [{ index: Number.NaN, embedding: [1, 2] }] },
    },
    {
      name: 'non-array embedding',
      payload: { data: [{ index: 0, embedding: 'invalid' }] },
    },
    {
      name: 'string in embedding',
      payload: { data: [{ index: 0, embedding: [1, '2'] }] },
    },
    {
      name: 'NaN in embedding',
      payload: { data: [{ index: 0, embedding: [1, Number.NaN] }] },
    },
    {
      name: 'Infinity in embedding',
      payload: {
        data: [{ index: 0, embedding: [1, Number.POSITIVE_INFINITY] }],
      },
    },
  ])('rejects malformed payload: $name', async ({ payload }) => {
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => payload,
    })

    const provider = new VoyageProvider({
      id: 'voyage',
      type: 'voyage',
      apiKey: 'voyage-key',
    })

    await expect(provider.getEmbeddings('voyage-4', ['one'])).rejects.toThrow(
      /Invalid Voyage AI embedding response/,
    )
  })
})

describe.each([
  {
    name: 'OllamaProvider',
    create: () =>
      new OllamaProvider({
        id: 'ollama',
        type: 'ollama',
        baseUrl: 'http://127.0.0.1:11434',
      }),
  },
  {
    name: 'LmStudioProvider',
    create: () =>
      new LmStudioProvider({
        id: 'lm-studio',
        type: 'lm-studio',
        baseUrl: 'http://127.0.0.1:1234',
      }),
  },
  {
    name: 'OpenAICompatibleProvider',
    create: () =>
      new OpenAICompatibleProvider({
        id: 'custom',
        type: 'openai-compatible',
        baseUrl: 'http://127.0.0.1:8080/v1',
        apiKey: 'custom-key',
      }),
  },
])('$name.getEmbeddings', ({ create }) => {
  it('sends array input with encoding_format float and sorts by index', async () => {
    const provider = create()
    const createMock = jest.fn().mockResolvedValue({
      data: [
        { index: 1, embedding: [9, 8] },
        { index: 0, embedding: [7, 6] },
      ],
    })
    ;(
      provider as unknown as {
        client: { embeddings: { create: jest.Mock } }
      }
    ).client.embeddings.create = createMock

    const result = await provider.getEmbeddings('embed-model', ['a', 'b'], {
      dimensions: 2,
    })

    expect(createMock).toHaveBeenCalledWith({
      model: 'embed-model',
      input: ['a', 'b'],
      encoding_format: 'float',
      dimensions: 2,
    })
    expect(result).toEqual([
      [7, 6],
      [9, 8],
    ])
  })

  it('handles empty input cleanly without calling client', async () => {
    const provider = create()
    const createMock = jest.fn()
    ;(
      provider as unknown as {
        client: { embeddings: { create: jest.Mock } }
      }
    ).client.embeddings.create = createMock

    await expect(provider.getEmbeddings('embed-model', [])).resolves.toEqual([])
    expect(createMock).not.toHaveBeenCalled()
  })

  it('maps HTTP 429 to LLMRateLimitExceededException', async () => {
    const provider = create()
    ;(
      provider as unknown as {
        client: { embeddings: { create: jest.Mock } }
      }
    ).client.embeddings.create = jest.fn().mockRejectedValue({ status: 429 })

    await expect(
      provider.getEmbeddings('embed-model', ['a']),
    ).rejects.toBeInstanceOf(LLMRateLimitExceededException)
  })
})
