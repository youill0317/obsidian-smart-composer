import { QueryProgressState } from '../../components/chat-view/QueryProgress'
import { VectorManager } from '../../database/modules/vector/VectorManager'
import {
  SmartComposerSettings,
  smartComposerSettingsSchema,
} from '../../settings/schema/setting.types'
import { EmbeddingModelClient } from '../../types/embedding'
import { LLMAPIKeyInvalidException } from '../llm/exception'

import { RAGEngine } from './ragEngine'
import { RAGSetupException } from './ragErrors'

function createSettings(
  overrides: Partial<SmartComposerSettings> = {},
): SmartComposerSettings {
  return {
    ...smartComposerSettingsSchema.parse({}),
    ...overrides,
  }
}

function createOpenAISettings(apiKey = 'sk-test-key'): SmartComposerSettings {
  const base = createSettings()
  return {
    ...base,
    providers: base.providers.map((provider) =>
      provider.id === 'openai' ? { ...provider, apiKey } : provider,
    ),
    embeddingModelId: 'openai/text-embedding-3-small',
  }
}

describe('RAGEngine preflight validation and error propagation', () => {
  it('throws RAGSetupException before updateVaultIndex and getQueryEmbedding when embedding provider key is missing', async () => {
    const settings = createSettings()
    const updateVaultIndex = jest.fn()
    const performSimilaritySearch = jest.fn()
    const vectorManager = {
      updateVaultIndex,
      performSimilaritySearch,
    } as unknown as VectorManager

    const engine = new RAGEngine(settings, vectorManager)
    const getQueryEmbeddingSpy = jest.spyOn(
      engine as unknown as {
        getQueryEmbedding: (query: string) => Promise<number[]>
      },
      'getQueryEmbedding',
    )

    await expect(engine.processQuery({ query: 'test' })).rejects.toThrow(
      RAGSetupException,
    )
    expect(updateVaultIndex).not.toHaveBeenCalled()
    expect(getQueryEmbeddingSpy).not.toHaveBeenCalled()
    expect(performSimilaritySearch).not.toHaveBeenCalled()
  })

  it('propagates fatal indexing errors cleanly without unhandled rejections or similarity search', async () => {
    const settings = createOpenAISettings('sk-invalid')

    const updateVaultIndex = jest
      .fn()
      .mockRejectedValue(new LLMAPIKeyInvalidException('Invalid API key'))
    const performSimilaritySearch = jest.fn()
    const vectorManager = {
      updateVaultIndex,
      performSimilaritySearch,
    } as unknown as VectorManager

    const engine = new RAGEngine(settings, vectorManager)
    const embeddingModel = (
      engine as unknown as { embeddingModel: EmbeddingModelClient }
    ).embeddingModel
    const getEmbeddingSpy = jest
      .spyOn(embeddingModel, 'getEmbedding')
      .mockImplementation(
        () =>
          new Promise((_, reject) => {
            setTimeout(() => {
              reject(new LLMAPIKeyInvalidException('Invalid API key'))
            }, 10)
          }),
      )

    const unhandledRejections: unknown[] = []
    const onUnhandledRejection = (reason: unknown) => {
      unhandledRejections.push(reason)
    }
    process.on('unhandledRejection', onUnhandledRejection)

    try {
      await expect(
        engine.processQuery({ query: 'find notes' }),
      ).rejects.toThrow(LLMAPIKeyInvalidException)
      // Wait for the concurrent query embedding rejection timer to settle.
      await new Promise((resolve) => setTimeout(resolve, 25))

      expect(updateVaultIndex).toHaveBeenCalledTimes(1)
      expect(getEmbeddingSpy).toHaveBeenCalledTimes(1)
      expect(performSimilaritySearch).not.toHaveBeenCalled()
      expect(unhandledRejections).toEqual([])
    } finally {
      process.off('unhandledRejection', onUnhandledRejection)
      getEmbeddingSpy.mockRestore()
    }
  })

  it('starts getQueryEmbedding before updateVaultIndex resolves and preserves progress state order', async () => {
    const settings = createOpenAISettings('sk-valid')

    let resolveIndex!: () => void
    let indexResolved = false
    let queryEmbeddingStartedBeforeIndexResolved = false

    const updateVaultIndex = jest.fn(
      async (
        _model: EmbeddingModelClient,
        _options: unknown,
        updateProgress?: (progress: {
          completedChunks: number
          totalChunks: number
          totalFiles: number
        }) => void,
      ) => {
        updateProgress?.({
          completedChunks: 0,
          totalChunks: 1,
          totalFiles: 1,
        })
        await new Promise<void>((resolve) => {
          resolveIndex = () => {
            indexResolved = true
            resolve()
          }
        })
        updateProgress?.({
          completedChunks: 1,
          totalChunks: 1,
          totalFiles: 1,
        })
        return { indexedFiles: 1, failedFiles: [] }
      },
    )

    const expectedResults = [
      {
        id: 1,
        path: 'notes/a.md',
        mtime: 1000,
        content: 'hello',
        model: 'openai/text-embedding-3-small',
        dimension: 3,
        metadata: { startLine: 1, endLine: 1 },
        similarity: 0.95,
      },
    ]
    const performSimilaritySearch = jest.fn().mockResolvedValue(expectedResults)
    const vectorManager = {
      updateVaultIndex,
      performSimilaritySearch,
    } as unknown as VectorManager

    const engine = new RAGEngine(settings, vectorManager)
    const embeddingModel = (
      engine as unknown as { embeddingModel: EmbeddingModelClient }
    ).embeddingModel

    let resolveQueryEmbedding!: (vector: number[]) => void
    const getEmbeddingSpy = jest
      .spyOn(embeddingModel, 'getEmbedding')
      .mockImplementation(() => {
        queryEmbeddingStartedBeforeIndexResolved = !indexResolved
        return new Promise<number[]>((resolve) => {
          resolveQueryEmbedding = resolve
        })
      })

    const progressTypes: QueryProgressState['type'][] = []
    try {
      const queryPromise = engine.processQuery({
        query: 'search term',
        onQueryProgressChange: (state) => {
          progressTypes.push(state.type)
        },
      })

      // Both operations should be in flight concurrently before either resolves.
      expect(updateVaultIndex).toHaveBeenCalledTimes(1)
      expect(getEmbeddingSpy).toHaveBeenCalledTimes(1)
      expect(queryEmbeddingStartedBeforeIndexResolved).toBe(true)
      expect(performSimilaritySearch).not.toHaveBeenCalled()
      expect(progressTypes).toEqual(['indexing'])

      // Resolving indexing alone must not emit 'querying' or call similarity search yet.
      resolveIndex()
      await Promise.resolve()
      await Promise.resolve()
      expect(performSimilaritySearch).not.toHaveBeenCalled()
      expect(progressTypes).toEqual(['indexing', 'indexing'])

      resolveQueryEmbedding([0.1, 0.2, 0.3])
      const result = await queryPromise

      expect(result).toEqual(expectedResults)
      expect(performSimilaritySearch).toHaveBeenCalledTimes(1)
      expect(performSimilaritySearch).toHaveBeenCalledWith(
        [0.1, 0.2, 0.3],
        embeddingModel,
        expect.objectContaining({
          minSimilarity: settings.ragOptions.minSimilarity,
          limit: settings.ragOptions.limit,
        }),
      )
      expect(progressTypes).toEqual([
        'indexing',
        'indexing',
        'querying',
        'querying-done',
      ])
    } finally {
      getEmbeddingSpy.mockRestore()
    }
  })

  it('clears embeddingModel and logs a warning in setSettings when the selected embedding model is missing', async () => {
    const settings = createSettings()
    const updateVaultIndex = jest.fn()
    const performSimilaritySearch = jest.fn()
    const vectorManager = {
      updateVaultIndex,
      performSimilaritySearch,
    } as unknown as VectorManager

    const engine = new RAGEngine(settings, vectorManager)
    const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {})

    try {
      const brokenSettings = createSettings({
        embeddingModels: [],
        embeddingModelId: 'deleted/embedding-model',
      })

      expect(() => engine.setSettings(brokenSettings)).not.toThrow()
      expect(warnSpy).toHaveBeenCalledWith(
        'Failed to initialize embedding model "deleted/embedding-model":',
        expect.any(Error),
      )

      await expect(engine.updateVaultIndex()).rejects.toThrow(RAGSetupException)
      await expect(engine.processQuery({ query: 'hello' })).rejects.toThrow(
        RAGSetupException,
      )
      expect(updateVaultIndex).not.toHaveBeenCalled()
      expect(performSimilaritySearch).not.toHaveBeenCalled()
    } finally {
      warnSpy.mockRestore()
    }
  })

  it('runs findRelatedNotesLocally without API keys, remote embedding calls, or updateVaultIndex', async () => {
    // Default settings have no OpenAI API key configured.
    const settings = createSettings({
      embeddingModelId: 'openai/text-embedding-3-small',
    })
    const expected = {
      indexed: true,
      results: [
        {
          id: 2,
          path: 'notes/related.md',
          mtime: 2000,
          content: 'related chunk',
          model: 'openai/text-embedding-3-small',
          dimension: 1536,
          metadata: { startLine: 1, endLine: 5 },
          similarity: 0.91,
        },
      ],
    }
    const updateVaultIndex = jest.fn()
    const performSimilaritySearch = jest.fn()
    const findRelatedChunksByIndexedPath = jest.fn().mockResolvedValue(expected)
    const vectorManager = {
      updateVaultIndex,
      performSimilaritySearch,
      findRelatedChunksByIndexedPath,
    } as unknown as VectorManager

    const engine = new RAGEngine(settings, vectorManager)
    const result = await engine.findRelatedNotesLocally({
      filePath: 'notes/current.md',
    })

    expect(result).toEqual(expected)
    expect(findRelatedChunksByIndexedPath).toHaveBeenCalledWith(
      'notes/current.md',
      { id: 'openai/text-embedding-3-small', dimension: 1536 },
      {
        minSimilarity: settings.ragOptions.minSimilarity,
        limit: settings.ragOptions.limit,
        scope: undefined,
      },
    )
    expect(updateVaultIndex).not.toHaveBeenCalled()
    expect(performSimilaritySearch).not.toHaveBeenCalled()
  })
})
