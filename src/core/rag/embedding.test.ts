import { SmartComposerSettings } from '../../settings/schema/setting.types'
import { getProviderClient } from '../llm/manager'

import { getEmbeddingModelClient } from './embedding'

jest.mock('../llm/manager', () => ({
  getProviderClient: jest.fn(),
}))

const mockedGetProviderClient = getProviderClient as jest.MockedFunction<
  typeof getProviderClient
>

function makeSettings(): SmartComposerSettings {
  return {
    providers: [
      {
        id: 'openai',
        type: 'openai',
        apiKey: 'sk-test',
      },
    ],
    embeddingModels: [
      {
        id: 'openai/text-embedding-3-small',
        providerType: 'openai',
        providerId: 'openai',
        model: 'text-embedding-3-small',
        dimension: 3,
      },
    ],
  } as unknown as SmartComposerSettings
}

describe('getEmbeddingModelClient.getEmbeddings', () => {
  beforeEach(() => {
    jest.clearAllMocks()
  })

  it('returns empty array without calling provider for empty input', async () => {
    const getEmbeddingsMock = jest.fn()
    mockedGetProviderClient.mockReturnValue({
      getEmbedding: jest.fn(),
      getEmbeddings: getEmbeddingsMock,
    } as never)

    const client = getEmbeddingModelClient({
      settings: makeSettings(),
      embeddingModelId: 'openai/text-embedding-3-small',
    })

    await expect(client.getEmbeddings?.([])).resolves.toEqual([])
    expect(getEmbeddingsMock).not.toHaveBeenCalled()
  })

  it('delegates to providerClient.getEmbeddings and validates count and dimensions', async () => {
    const getEmbeddingsMock = jest.fn().mockResolvedValue([
      [1, 0, 0],
      [0, 1, 0],
    ])
    mockedGetProviderClient.mockReturnValue({
      getEmbedding: jest.fn(),
      getEmbeddings: getEmbeddingsMock,
    } as never)

    const client = getEmbeddingModelClient({
      settings: makeSettings(),
      embeddingModelId: 'openai/text-embedding-3-small',
    })

    const result = await client.getEmbeddings?.(['a', 'b'], {
      purpose: 'document',
    })

    expect(getEmbeddingsMock).toHaveBeenCalledWith(
      'text-embedding-3-small',
      ['a', 'b'],
      { dimensions: undefined, purpose: 'document' },
    )
    expect(result).toEqual([
      [1, 0, 0],
      [0, 1, 0],
    ])
  })

  it('throws when returned vector count does not match input count', async () => {
    mockedGetProviderClient.mockReturnValue({
      getEmbedding: jest.fn(),
      getEmbeddings: jest.fn().mockResolvedValue([[1, 0, 0]]),
    } as never)

    const client = getEmbeddingModelClient({
      settings: makeSettings(),
      embeddingModelId: 'openai/text-embedding-3-small',
    })

    await expect(client.getEmbeddings?.(['a', 'b'])).rejects.toThrow(
      'Embedding count mismatch: expected 2, got 1',
    )
  })

  it('throws when any returned vector has wrong dimension', async () => {
    mockedGetProviderClient.mockReturnValue({
      getEmbedding: jest.fn(),
      getEmbeddings: jest.fn().mockResolvedValue([
        [1, 0, 0],
        [0, 1],
      ]),
    } as never)

    const client = getEmbeddingModelClient({
      settings: makeSettings(),
      embeddingModelId: 'openai/text-embedding-3-small',
    })

    await expect(client.getEmbeddings?.(['a', 'b'])).rejects.toThrow(
      'Embedding dimension mismatch: expected 3, got 2',
    )
  })
})
