import { App } from 'obsidian'

import { VectorManager } from '../../database/modules/vector/VectorManager'
import {
  SmartComposerSettings,
  smartComposerSettingsSchema,
} from '../../settings/schema/setting.types'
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

describe('RAGEngine preflight validation and error propagation', () => {
  it('throws RAGSetupException before updateVaultIndex when embedding provider key is missing', async () => {
    const settings = createSettings()
    const updateVaultIndex = jest.fn()
    const performSimilaritySearch = jest.fn()
    const vectorManager = {
      updateVaultIndex,
      performSimilaritySearch,
    } as unknown as VectorManager

    const engine = new RAGEngine({} as App, settings, vectorManager)

    await expect(engine.processQuery({ query: 'test' })).rejects.toThrow(
      RAGSetupException,
    )
    expect(updateVaultIndex).not.toHaveBeenCalled()
    expect(performSimilaritySearch).not.toHaveBeenCalled()
  })

  it('propagates fatal indexing errors and stops before query embedding', async () => {
    const base = createSettings()
    const settings: SmartComposerSettings = {
      ...base,
      providers: base.providers.map((provider) =>
        provider.id === 'openai'
          ? { ...provider, apiKey: 'sk-invalid' }
          : provider,
      ),
      embeddingModelId: 'openai/text-embedding-3-small',
    }

    const updateVaultIndex = jest
      .fn()
      .mockRejectedValue(new LLMAPIKeyInvalidException('Invalid API key'))
    const performSimilaritySearch = jest.fn()
    const vectorManager = {
      updateVaultIndex,
      performSimilaritySearch,
    } as unknown as VectorManager

    const engine = new RAGEngine({} as App, settings, vectorManager)

    await expect(engine.processQuery({ query: 'find notes' })).rejects.toThrow(
      LLMAPIKeyInvalidException,
    )
    expect(updateVaultIndex).toHaveBeenCalledTimes(1)
    expect(performSimilaritySearch).not.toHaveBeenCalled()
  })

  it('finds related notes locally without requiring an embedding API key or updating the index', async () => {
    const settings = createSettings()
    const updateVaultIndex = jest.fn()
    const findRelatedChunks = jest.fn().mockResolvedValue({
      results: [
        {
          id: 1,
          path: 'notes/related.md',
          mtime: 100,
          content: 'related content',
          model: settings.embeddingModelId,
          dimension: 1536,
          metadata: { startLine: 4, endLine: 12 },
          similarity: 0.88,
        },
      ],
      status: 'indexed',
      indexedFileCount: 2,
      indexedChunkCount: 4,
    })
    const vectorManager = {
      updateVaultIndex,
      findRelatedChunks,
    } as unknown as VectorManager

    const engine = new RAGEngine({} as App, settings, vectorManager)
    const response = await engine.findRelatedNotes({
      filePath: 'notes/active.md',
      minSimilarity: 0.3,
      limit: 5,
    })

    expect(response.status).toBe('indexed')
    expect(response.results).toHaveLength(1)
    expect(response.results[0].path).toBe('notes/related.md')
    expect(updateVaultIndex).not.toHaveBeenCalled()
    expect(findRelatedChunks).toHaveBeenCalledWith(
      'notes/active.md',
      expect.objectContaining({ id: settings.embeddingModelId }),
      expect.objectContaining({ minSimilarity: 0.3, limit: 5 }),
    )
  })

  it('clears embeddingModel and logs a warning in setSettings when the selected embedding model is missing', async () => {
    const settings = createSettings()
    const updateVaultIndex = jest.fn()
    const performSimilaritySearch = jest.fn()
    const vectorManager = {
      updateVaultIndex,
      performSimilaritySearch,
    } as unknown as VectorManager

    const engine = new RAGEngine({} as App, settings, vectorManager)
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
