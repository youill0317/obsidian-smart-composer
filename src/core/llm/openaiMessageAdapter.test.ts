import OpenAI from 'openai'

import { LLMRateLimitExceededException } from './exception'
import { OpenAIMessageAdapter } from './openaiMessageAdapter'

function createMockClient(embedding: number[]) {
  const create = jest.fn().mockResolvedValue({
    data: [{ embedding }],
  })
  const client = {
    embeddings: {
      create,
    },
  } as unknown as OpenAI

  return { client, create }
}

describe('OpenAIMessageAdapter.getEmbedding', () => {
  it('requests float embeddings and returns the first embedding vector', async () => {
    const expected = [0.1, 0.2, 0.3]
    const { client, create } = createMockClient(expected)
    const adapter = new OpenAIMessageAdapter()

    const result = await adapter.getEmbedding(
      client,
      'nomic-embed-text',
      'hello world',
    )

    expect(result).toEqual(expected)
    expect(create).toHaveBeenCalledTimes(1)
    expect(create).toHaveBeenCalledWith({
      model: 'nomic-embed-text',
      input: 'hello world',
      encoding_format: 'float',
    })
  })

  it('forwards dimensions when provided as a positive number', async () => {
    const expected = [0.4, 0.5]
    const { client, create } = createMockClient(expected)
    const adapter = new OpenAIMessageAdapter()

    const result = await adapter.getEmbedding(
      client,
      'text-embedding-3-small',
      'hello world',
      { dimensions: 512 },
    )

    expect(result).toEqual(expected)
    expect(create).toHaveBeenCalledWith({
      model: 'text-embedding-3-small',
      input: 'hello world',
      encoding_format: 'float',
      dimensions: 512,
    })
  })

  it('omits dimensions when dimensions is 0 or undefined', async () => {
    const { client, create } = createMockClient([0.6])
    const adapter = new OpenAIMessageAdapter()

    await adapter.getEmbedding(client, 'embed-model', 'zero', { dimensions: 0 })
    await adapter.getEmbedding(client, 'embed-model', 'undef', {
      dimensions: undefined,
    })

    expect(create).toHaveBeenNthCalledWith(1, {
      model: 'embed-model',
      input: 'zero',
      encoding_format: 'float',
    })
    expect(create).toHaveBeenNthCalledWith(2, {
      model: 'embed-model',
      input: 'undef',
      encoding_format: 'float',
    })
  })
})

describe('OpenAIMessageAdapter.getEmbeddings', () => {
  it('returns an empty array without calling client for empty input', async () => {
    const { client, create } = createMockClient([0.1])
    const adapter = new OpenAIMessageAdapter()

    await expect(
      adapter.getEmbeddings(client, 'nomic-embed-text', []),
    ).resolves.toEqual([])
    expect(create).not.toHaveBeenCalled()
  })

  it('requests float embeddings, forwards dimensions, and sorts results by index', async () => {
    const create = jest.fn().mockResolvedValue({
      data: [
        { index: 2, embedding: [3, 3] },
        { index: 0, embedding: [1, 1] },
        { index: 1, embedding: [2, 2] },
      ],
    })
    const client = {
      embeddings: {
        create,
      },
    } as unknown as OpenAI
    const adapter = new OpenAIMessageAdapter()

    const result = await adapter.getEmbeddings(
      client,
      'text-embedding-3-small',
      ['first', 'second', 'third'],
      { dimensions: 2 },
    )

    expect(create).toHaveBeenCalledTimes(1)
    expect(create).toHaveBeenCalledWith({
      model: 'text-embedding-3-small',
      input: ['first', 'second', 'third'],
      encoding_format: 'float',
      dimensions: 2,
    })
    expect(result).toEqual([
      [1, 1],
      [2, 2],
      [3, 3],
    ])
  })

  it('omits dimensions when dimensions is 0 or undefined', async () => {
    const create = jest.fn().mockResolvedValue({
      data: [{ index: 0, embedding: [0.6] }],
    })
    const client = {
      embeddings: {
        create,
      },
    } as unknown as OpenAI
    const adapter = new OpenAIMessageAdapter()

    await adapter.getEmbeddings(client, 'embed-model', ['zero'], {
      dimensions: 0,
    })
    await adapter.getEmbeddings(client, 'embed-model', ['undef'], {
      dimensions: undefined,
    })

    expect(create).toHaveBeenNthCalledWith(1, {
      model: 'embed-model',
      input: ['zero'],
      encoding_format: 'float',
    })
    expect(create).toHaveBeenNthCalledWith(2, {
      model: 'embed-model',
      input: ['undef'],
      encoding_format: 'float',
    })
  })

  it('maps HTTP 429 to LLMRateLimitExceededException with caller-supplied message', async () => {
    const create = jest.fn().mockRejectedValue({ status: 429 })
    const client = {
      embeddings: {
        create,
      },
    } as unknown as OpenAI
    const adapter = new OpenAIMessageAdapter()

    await expect(
      adapter.getEmbeddings(
        client,
        'embed-model',
        ['hello'],
        undefined,
        'Custom rate limit message.',
      ),
    ).rejects.toEqual(
      new LLMRateLimitExceededException('Custom rate limit message.'),
    )
  })

  it('rethrows HTTP 429 when no rate-limit message is provided and rethrows non-429 errors', async () => {
    const rateLimitError = { status: 429 }
    const serverError = { status: 500 }
    const create = jest
      .fn()
      .mockRejectedValueOnce(rateLimitError)
      .mockRejectedValueOnce(serverError)
    const client = {
      embeddings: {
        create,
      },
    } as unknown as OpenAI
    const adapter = new OpenAIMessageAdapter()

    await expect(
      adapter.getEmbeddings(client, 'embed-model', ['hello']),
    ).rejects.toBe(rateLimitError)

    await expect(
      adapter.getEmbeddings(
        client,
        'embed-model',
        ['hello'],
        undefined,
        'Custom rate limit message.',
      ),
    ).rejects.toBe(serverError)
  })

  it('forwards AbortSignal to client.embeddings.create when provided', async () => {
    const create = jest.fn().mockResolvedValue({
      data: [{ index: 0, embedding: [0.5, 0.6] }],
    })
    const client = {
      embeddings: {
        create,
      },
    } as unknown as OpenAI
    const adapter = new OpenAIMessageAdapter()
    const controller = new AbortController()

    await adapter.getEmbedding(client, 'embed-model', 'hello', {
      signal: controller.signal,
    })
    await adapter.getEmbeddings(client, 'embed-model', ['hello'], {
      signal: controller.signal,
    })

    expect(create).toHaveBeenNthCalledWith(
      1,
      {
        model: 'embed-model',
        input: 'hello',
        encoding_format: 'float',
      },
      { signal: controller.signal },
    )
    expect(create).toHaveBeenNthCalledWith(
      2,
      {
        model: 'embed-model',
        input: ['hello'],
        encoding_format: 'float',
      },
      { signal: controller.signal },
    )
  })
})
