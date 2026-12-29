import { QueryProgressState } from '../../components/chat-view/QueryProgress'
import { VectorManager } from '../../database/modules/vector/VectorManager'
import {
  SmartComposerSettings,
  smartComposerSettingsSchema,
} from '../../settings/schema/setting.types'
import { EmbeddingModelClient } from '../../types/embedding'
import { LLMAPIKeyInvalidException } from '../llm/exception'

import * as embeddingModule from './embedding'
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

  it('updates RAGEngine.settings without calling getEmbeddingModelClient for unrelated settings changes', () => {
    const initialSettings = createOpenAISettings('sk-test-key')
    const vectorManager = {
      updateVaultIndex: jest.fn(),
      performSimilaritySearch: jest.fn(),
    } as unknown as VectorManager

    const getClientSpy = jest.spyOn(embeddingModule, 'getEmbeddingModelClient')
    try {
      const engine = new RAGEngine(initialSettings, vectorManager)
      expect(getClientSpy).toHaveBeenCalledTimes(1)
      getClientSpy.mockClear()

      // Simulate schema-parsed clones with updated systemPrompt, exportFolder, and unrelated provider
      const updatedSettings = createOpenAISettings('sk-test-key')
      updatedSettings.systemPrompt = 'New system prompt'
      updatedSettings.chatOptions = {
        ...updatedSettings.chatOptions,
        exportFolder: 'Chats/Exports',
      }
      updatedSettings.ragOptions = {
        ...updatedSettings.ragOptions,
        chunkSize: 1500,
        limit: 15,
      }
      updatedSettings.providers = updatedSettings.providers.map((provider) =>
        provider.id === 'anthropic'
          ? { ...provider, apiKey: 'sk-ant-updated' }
          : provider,
      )

      engine.setSettings(updatedSettings)

      expect(getClientSpy).not.toHaveBeenCalled()
      expect(
        (engine as unknown as { settings: SmartComposerSettings }).settings
          .systemPrompt,
      ).toBe('New system prompt')
      expect(
        (engine as unknown as { settings: SmartComposerSettings }).settings
          .ragOptions.chunkSize,
      ).toBe(1500)
    } finally {
      getClientSpy.mockRestore()
    }
  })

  it('recreates EmbeddingModelClient when embeddingModelId, selected embeddingModel, or backing provider changes', () => {
    const initialSettings = createOpenAISettings('sk-key-1')
    const vectorManager = {
      updateVaultIndex: jest.fn(),
      performSimilaritySearch: jest.fn(),
    } as unknown as VectorManager

    const getClientSpy = jest.spyOn(embeddingModule, 'getEmbeddingModelClient')
    try {
      const engine = new RAGEngine(initialSettings, vectorManager)
      getClientSpy.mockClear()

      // 1. Backing provider apiKey changes
      const updatedKeySettings = createOpenAISettings('sk-key-2')
      engine.setSettings(updatedKeySettings)
      expect(getClientSpy).toHaveBeenCalledTimes(1)

      // 2. Selected embeddingModel entry changes (outputDimension)
      const updatedModelSettings = createOpenAISettings('sk-key-2')
      updatedModelSettings.embeddingModels =
        updatedModelSettings.embeddingModels.map((model) =>
          model.id === updatedModelSettings.embeddingModelId
            ? { ...model, outputDimension: 512 }
            : model,
        )
      engine.setSettings(updatedModelSettings)
      expect(getClientSpy).toHaveBeenCalledTimes(2)

      // 3. embeddingModelId changes
      const switchedModelSettings = createOpenAISettings('sk-key-2')
      switchedModelSettings.embeddingModelId = 'openai/text-embedding-3-large'
      engine.setSettings(switchedModelSettings)
      expect(getClientSpy).toHaveBeenCalledTimes(3)
    } finally {
      getClientSpy.mockRestore()
    }
  })

  it('forwards AbortSignal to performSimilaritySearch and rejects with AbortError when aborted', async () => {
    const settings = createOpenAISettings('sk-valid')
    const updateVaultIndex = jest
      .fn()
      .mockResolvedValue({ indexedFiles: 0, failedFiles: [] })
    const performSimilaritySearch = jest
      .fn()
      .mockImplementation(
        async (
          _queryVector: number[],
          _model: EmbeddingModelClient,
          options: { signal?: AbortSignal },
        ) => {
          if (options.signal?.aborted) {
            const err = new Error('The operation was aborted')
            err.name = 'AbortError'
            throw err
          }
          return []
        },
      )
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
      .mockResolvedValue([0.1, 0.2, 0.3])

    try {
      // 1. Pre-aborted signal rejects immediately without indexing or searching
      const preAborted = new AbortController()
      preAborted.abort()
      await expect(
        engine.processQuery({ query: 'aborted', signal: preAborted.signal }),
      ).rejects.toMatchObject({ name: 'AbortError' })
      expect(updateVaultIndex).not.toHaveBeenCalled()
      expect(performSimilaritySearch).not.toHaveBeenCalled()

      // 2. Active signal is forwarded to performSimilaritySearch
      const activeController = new AbortController()
      await engine.processQuery({
        query: 'active',
        signal: activeController.signal,
      })
      expect(performSimilaritySearch).toHaveBeenCalledWith(
        [0.1, 0.2, 0.3],
        embeddingModel,
        expect.objectContaining({
          signal: activeController.signal,
        }),
      )

      // 3. Signal aborted while search runs propagates AbortError
      const midSearchController = new AbortController()
      performSimilaritySearch.mockImplementationOnce(async () => {
        midSearchController.abort()
        const err = new Error('The operation was aborted')
        err.name = 'AbortError'
        throw err
      })
      await expect(
        engine.processQuery({
          query: 'mid-abort',
          signal: midSearchController.signal,
        }),
      ).rejects.toMatchObject({ name: 'AbortError' })
    } finally {
      getEmbeddingSpy.mockRestore()
    }
  })
})
