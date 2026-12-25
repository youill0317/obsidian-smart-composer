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
})
