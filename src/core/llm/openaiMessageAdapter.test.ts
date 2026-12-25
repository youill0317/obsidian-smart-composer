import OpenAI from 'openai'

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
