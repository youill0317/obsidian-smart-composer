import { TFile } from 'obsidian'

import { QueryProgressState } from '../../components/chat-view/QueryProgress'
import { VectorManager } from '../../database/modules/vector/VectorManager'
import {
  SmartComposerSettings,
  smartComposerSettingsSchema,
} from '../../settings/schema/setting.types'
import { EmbeddingModelClient } from '../../types/embedding'
import { LLMAPIKeyInvalidException } from '../llm/exception'

import { BackgroundVaultIndexer } from './backgroundVaultIndexer'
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
})

describe('RAGEngine background indexing and dirty-file query integration', () => {
  beforeEach(() => {
    jest.useFakeTimers()
  })

  afterEach(() => {
    jest.useRealTimers()
  })

  it('skips full-vault scans after session reconciliation and background indexing completes', async () => {
    const baseSettings = createOpenAISettings('sk-valid')
    const settings = {
      ...baseSettings,
      ragOptions: {
        ...baseSettings.ragOptions,
        backgroundIndexing: true,
      },
    }
    const updateVaultIndex = jest
      .fn()
      .mockResolvedValue({ indexedFiles: 1, failedFiles: [] })
    const updateIncrementalIndex = jest
      .fn()
      .mockResolvedValue({ indexedFiles: 1, failedFiles: [] })
    const waitForModelIdle = jest.fn().mockResolvedValue(undefined)
    const performSimilaritySearch = jest.fn().mockResolvedValue([])
    const vectorManager = {
      updateVaultIndex,
      updateIncrementalIndex,
      waitForModelIdle,
      performSimilaritySearch,
    } as unknown as VectorManager

    const engineRef: { current?: RAGEngine } = {}
    const backgroundIndexer = new BackgroundVaultIndexer({
      getSettings: () => settings,
      hasExistingIndex: jest.fn().mockResolvedValue(true),
      runIncrementalIndex: async (paths) => {
        if (!engineRef.current) {
          throw new Error('RAGEngine not initialized')
        }
        return engineRef.current.updateIncrementalIndex(paths)
      },
      debounceMs: 200,
    })

    const engine = new RAGEngine(settings, vectorManager, backgroundIndexer)
    engineRef.current = engine
    const embeddingModel = (
      engine as unknown as { embeddingModel: EmbeddingModelClient }
    ).embeddingModel
    const getEmbeddingSpy = jest
      .spyOn(embeddingModel, 'getEmbedding')
      .mockResolvedValue([0.1, 0.2, 0.3])

    try {
      // First unscoped query performs one-time session reconciliation.
      await engine.processQuery({ query: 'initial query' })
      expect(updateVaultIndex).toHaveBeenCalledTimes(1)

      // User edits a note and waits past the debounce window for background indexing.
      backgroundIndexer.onFileModify({ path: 'notes/a.md' } as unknown as TFile)
      jest.advanceTimersByTime(200)
      await Promise.resolve()
      await Promise.resolve()
      await Promise.resolve()

      expect(updateIncrementalIndex).toHaveBeenCalledTimes(1)
      expect(updateIncrementalIndex).toHaveBeenCalledWith(
        embeddingModel,
        expect.objectContaining({
          dirtyPaths: ['notes/a.md'],
          deletedPaths: [],
        }),
        expect.any(Function),
      )

      // Subsequent query performs zero full-vault scans and zero extra incremental calls.
      updateVaultIndex.mockClear()
      updateIncrementalIndex.mockClear()

      await engine.processQuery({ query: 'follow-up query' })
      expect(updateVaultIndex).not.toHaveBeenCalled()
      expect(updateIncrementalIndex).not.toHaveBeenCalled()
      expect(waitForModelIdle).toHaveBeenCalledWith(embeddingModel.id)
      expect(performSimilaritySearch).toHaveBeenCalledTimes(2)
    } finally {
      backgroundIndexer.cleanup()
      getEmbeddingSpy.mockRestore()
    }
  })

  it('flushes only dirty notes matching query scope before debounce fires and cancels duplicate background work', async () => {
    const baseSettings = createOpenAISettings('sk-valid')
    const settings = {
      ...baseSettings,
      ragOptions: {
        ...baseSettings.ragOptions,
        backgroundIndexing: true,
      },
    }
    const updateVaultIndex = jest
      .fn()
      .mockResolvedValue({ indexedFiles: 0, failedFiles: [] })
    let resolveIncremental!: () => void
    let queryEmbeddingStartedDuringIncremental = false
    let incrementalResolved = false

    const updateIncrementalIndex = jest.fn(async () => {
      await new Promise<void>((resolve) => {
        resolveIncremental = () => {
          incrementalResolved = true
          resolve()
        }
      })
      return { indexedFiles: 1, failedFiles: [] }
    })
    const waitForModelIdle = jest.fn().mockResolvedValue(undefined)
    const performSimilaritySearch = jest.fn().mockResolvedValue([])
    const vectorManager = {
      updateVaultIndex,
      updateIncrementalIndex,
      waitForModelIdle,
      performSimilaritySearch,
    } as unknown as VectorManager

    const engineRef: { current?: RAGEngine } = {}
    const backgroundIndexer = new BackgroundVaultIndexer({
      getSettings: () => settings,
      hasExistingIndex: jest.fn().mockResolvedValue(true),
      runIncrementalIndex: async (paths) => {
        if (!engineRef.current) {
          throw new Error('RAGEngine not initialized')
        }
        return engineRef.current.updateIncrementalIndex(paths)
      },
      debounceMs: 500,
    })

    const engine = new RAGEngine(settings, vectorManager, backgroundIndexer)
    engineRef.current = engine
    const embeddingModel = (
      engine as unknown as { embeddingModel: EmbeddingModelClient }
    ).embeddingModel
    const getEmbeddingSpy = jest
      .spyOn(embeddingModel, 'getEmbedding')
      .mockImplementation(async () => {
        queryEmbeddingStartedDuringIncremental = !incrementalResolved
        return [0.1, 0.2, 0.3]
      })

    try {
      // Complete initial reconciliation.
      await engine.processQuery({ query: 'bootstrap' })
      updateVaultIndex.mockClear()

      // Edit two notes in different folders; debounce timer has not fired yet.
      backgroundIndexer.onFileModify({
        path: 'work/spec.md',
      } as unknown as TFile)
      backgroundIndexer.onFileModify({
        path: 'personal/diary.md',
      } as unknown as TFile)

      // Scoped query for 'work' folder runs before debounce finishes.
      const scopedQueryPromise = engine.processQuery({
        query: 'spec details',
        scope: { files: [], folders: ['work'] },
      })

      expect(updateVaultIndex).not.toHaveBeenCalled()
      expect(updateIncrementalIndex).toHaveBeenCalledTimes(1)
      expect(updateIncrementalIndex).toHaveBeenCalledWith(
        embeddingModel,
        expect.objectContaining({
          dirtyPaths: ['work/spec.md'],
          deletedPaths: [],
        }),
        expect.any(Function),
      )
      // Query embedding overlapped with incremental dirty flush (PR #203).
      expect(queryEmbeddingStartedDuringIncremental).toBe(true)

      resolveIncremental()
      await scopedQueryPromise

      // When debounce timer fires later, only personal/diary.md remains queued.
      updateIncrementalIndex.mockResolvedValueOnce({
        indexedFiles: 1,
        failedFiles: [],
      })
      jest.advanceTimersByTime(500)
      await Promise.resolve()
      await Promise.resolve()
      await Promise.resolve()

      expect(updateIncrementalIndex).toHaveBeenCalledTimes(2)
      expect(updateIncrementalIndex).toHaveBeenLastCalledWith(
        embeddingModel,
        expect.objectContaining({
          dirtyPaths: ['personal/diary.md'],
          deletedPaths: [],
        }),
        expect.any(Function),
      )
    } finally {
      backgroundIndexer.cleanup()
      getEmbeddingSpy.mockRestore()
    }
  })

  it('re-runs reconciliation on the next query after RAG settings change', async () => {
    const settings = createOpenAISettings('sk-valid')
    const updateVaultIndex = jest
      .fn()
      .mockResolvedValue({ indexedFiles: 0, failedFiles: [] })
    const updateIncrementalIndex = jest
      .fn()
      .mockResolvedValue({ indexedFiles: 0, failedFiles: [] })
    const waitForModelIdle = jest.fn().mockResolvedValue(undefined)
    const performSimilaritySearch = jest.fn().mockResolvedValue([])
    const vectorManager = {
      updateVaultIndex,
      updateIncrementalIndex,
      waitForModelIdle,
      performSimilaritySearch,
    } as unknown as VectorManager

    const backgroundIndexer = new BackgroundVaultIndexer({
      getSettings: () => settings,
      hasExistingIndex: jest.fn().mockResolvedValue(true),
      runIncrementalIndex: jest.fn(),
      debounceMs: 200,
    })

    const engine = new RAGEngine(settings, vectorManager, backgroundIndexer)
    const getEmbeddingSpy = jest
      .spyOn(
        (engine as unknown as { embeddingModel: EmbeddingModelClient })
          .embeddingModel,
        'getEmbedding',
      )
      .mockResolvedValue([0.1, 0.2, 0.3])

    try {
      await engine.processQuery({ query: 'q1' })
      expect(updateVaultIndex).toHaveBeenCalledTimes(1)

      await engine.processQuery({ query: 'q2' })
      expect(updateVaultIndex).toHaveBeenCalledTimes(1)

      // Updating excludePatterns invalidates reconciliation without firing immediately.
      engine.setSettings({
        ...settings,
        ragOptions: {
          ...settings.ragOptions,
          excludePatterns: ['drafts/**'],
        },
      })
      expect(updateVaultIndex).toHaveBeenCalledTimes(1)

      // Re-spy on the newly created embeddingModel client after setSettings.
      jest
        .spyOn(
          (engine as unknown as { embeddingModel: EmbeddingModelClient })
            .embeddingModel,
          'getEmbedding',
        )
        .mockResolvedValue([0.1, 0.2, 0.3])

      await engine.processQuery({ query: 'q3' })
      expect(updateVaultIndex).toHaveBeenCalledTimes(2)
    } finally {
      backgroundIndexer.cleanup()
      getEmbeddingSpy.mockRestore()
    }
  })

  it('tracks dirty notes for incremental query-time indexing without running background sync when background indexing is off by default', async () => {
    const settings = createOpenAISettings('sk-valid')
    const updateVaultIndex = jest
      .fn()
      .mockResolvedValue({ indexedFiles: 1, failedFiles: [] })
    const updateIncrementalIndex = jest
      .fn()
      .mockResolvedValue({ indexedFiles: 1, failedFiles: [] })
    const waitForModelIdle = jest.fn().mockResolvedValue(undefined)
    const performSimilaritySearch = jest.fn().mockResolvedValue([])
    const vectorManager = {
      updateVaultIndex,
      updateIncrementalIndex,
      waitForModelIdle,
      performSimilaritySearch,
    } as unknown as VectorManager

    const runIncrementalIndex = jest.fn()
    const backgroundIndexer = new BackgroundVaultIndexer({
      getSettings: () => settings,
      hasExistingIndex: jest.fn().mockResolvedValue(true),
      runIncrementalIndex,
      debounceMs: 200,
    })

    const engine = new RAGEngine(settings, vectorManager, backgroundIndexer)
    const embeddingModel = (
      engine as unknown as { embeddingModel: EmbeddingModelClient }
    ).embeddingModel
    const getEmbeddingSpy = jest
      .spyOn(embeddingModel, 'getEmbedding')
      .mockResolvedValue([0.1, 0.2, 0.3])

    try {
      await engine.processQuery({ query: 'initial query' })
      expect(updateVaultIndex).toHaveBeenCalledTimes(1)
      updateVaultIndex.mockClear()

      // Editing a note with default settings (background indexing off) does not send content off-device.
      backgroundIndexer.onFileModify({ path: 'notes/a.md' } as unknown as TFile)
      jest.advanceTimersByTime(1000)
      await Promise.resolve()
      await Promise.resolve()
      expect(runIncrementalIndex).not.toHaveBeenCalled()
      expect(updateIncrementalIndex).not.toHaveBeenCalled()

      // When the user explicitly runs a query, only the dirty note is flushed incrementally.
      await engine.processQuery({ query: 'follow-up query' })
      expect(updateVaultIndex).not.toHaveBeenCalled()
      expect(updateIncrementalIndex).toHaveBeenCalledTimes(1)
      expect(updateIncrementalIndex).toHaveBeenCalledWith(
        embeddingModel,
        expect.objectContaining({
          dirtyPaths: ['notes/a.md'],
          deletedPaths: [],
        }),
        expect.any(Function),
      )
    } finally {
      backgroundIndexer.cleanup()
      getEmbeddingSpy.mockRestore()
    }
  })
})
