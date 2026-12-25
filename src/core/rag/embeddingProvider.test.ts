import {
  SmartComposerSettings,
  smartComposerSettingsSchema,
} from '../../settings/schema/setting.types'
import { LLMProvider } from '../../types/provider.types'

import {
  getEmbeddingProviderReadiness,
  resolveAutoMatchedEmbeddingModel,
  validateEmbeddingProviderSetup,
} from './embeddingProvider'
import { RAGSetupException } from './ragErrors'

function createBaseSettings(
  overrides: Partial<SmartComposerSettings> = {},
): SmartComposerSettings {
  return {
    ...smartComposerSettingsSchema.parse({}),
    ...overrides,
  }
}

function withUpdatedProvider(
  settings: SmartComposerSettings,
  providerId: string,
  patch: Partial<LLMProvider>,
): { settings: SmartComposerSettings; updatedProvider: LLMProvider } {
  let updatedProvider: LLMProvider | undefined
  const providers = settings.providers.map((provider) => {
    if (provider.id !== providerId) return provider
    updatedProvider = { ...provider, ...patch } as LLMProvider
    return updatedProvider
  })
  if (!updatedProvider) {
    throw new Error(`Provider ${providerId} not found`)
  }
  return {
    settings: { ...settings, providers },
    updatedProvider,
  }
}

describe('resolveAutoMatchedEmbeddingModel', () => {
  it('switches from default voyage/voyage-4 to OpenAI default when OpenAI key is configured', () => {
    const { settings, updatedProvider } = withUpdatedProvider(
      createBaseSettings(),
      'openai',
      { apiKey: 'sk-openai-test' },
    )

    const result = resolveAutoMatchedEmbeddingModel(settings, updatedProvider)

    expect(result).toEqual({
      embeddingModelId: 'openai/text-embedding-3-small',
      switched: true,
      providerLabel: 'OpenAI',
    })
  })

  it('switches from default voyage/voyage-4 to Gemini default when Gemini key is configured', () => {
    const { settings, updatedProvider } = withUpdatedProvider(
      createBaseSettings(),
      'gemini',
      { apiKey: 'gemini-test-key' },
    )

    const result = resolveAutoMatchedEmbeddingModel(settings, updatedProvider)

    expect(result).toEqual({
      embeddingModelId: 'gemini/gemini-embedding-2',
      switched: true,
      providerLabel: 'Gemini',
    })
  })

  it('switches from default voyage/voyage-4 to Ollama default when Ollama is saved', () => {
    const { settings, updatedProvider } = withUpdatedProvider(
      createBaseSettings(),
      'ollama',
      { baseUrl: 'http://127.0.0.1:11434' },
    )

    const result = resolveAutoMatchedEmbeddingModel(settings, updatedProvider)

    expect(result).toEqual({
      embeddingModelId: 'ollama/nomic-embed-text',
      switched: true,
      providerLabel: 'Ollama',
    })
  })

  it('does not switch when configuring a chat-only provider such as Anthropic', () => {
    const { settings, updatedProvider } = withUpdatedProvider(
      createBaseSettings(),
      'anthropic',
      { apiKey: 'sk-ant-test' },
    )

    const result = resolveAutoMatchedEmbeddingModel(settings, updatedProvider)

    expect(result).toEqual({
      embeddingModelId: 'voyage/voyage-4',
      switched: false,
    })
  })

  it('preserves existing embedding model when its provider already has valid credentials', () => {
    const base = withUpdatedProvider(createBaseSettings(), 'voyage', {
      apiKey: 'pa-voyage-test',
    }).settings
    const { settings, updatedProvider } = withUpdatedProvider(base, 'openai', {
      apiKey: 'sk-openai-test',
    })

    const result = resolveAutoMatchedEmbeddingModel(settings, updatedProvider)

    expect(result).toEqual({
      embeddingModelId: 'voyage/voyage-4',
      switched: false,
    })
  })

  it('preserves explicit user override from RAG settings', () => {
    const base = createBaseSettings()
    const withManualOverride: SmartComposerSettings = {
      ...base,
      ragOptions: {
        ...base.ragOptions,
        embeddingModelManuallySelected: true,
      },
    }
    const { settings, updatedProvider } = withUpdatedProvider(
      withManualOverride,
      'openai',
      { apiKey: 'sk-openai-test' },
    )

    const result = resolveAutoMatchedEmbeddingModel(settings, updatedProvider)

    expect(result).toEqual({
      embeddingModelId: 'voyage/voyage-4',
      switched: false,
    })
  })

  it('preserves an existing non-default embedding model selection', () => {
    const base = createBaseSettings({
      embeddingModelId: 'openai/text-embedding-3-large',
    })
    const { settings, updatedProvider } = withUpdatedProvider(base, 'gemini', {
      apiKey: 'gemini-test-key',
    })

    const result = resolveAutoMatchedEmbeddingModel(settings, updatedProvider)

    expect(result).toEqual({
      embeddingModelId: 'openai/text-embedding-3-large',
      switched: false,
    })
  })
})

describe('validateEmbeddingProviderSetup', () => {
  it('throws RAGSetupException when default Voyage key is missing', () => {
    const settings = createBaseSettings()

    expect(() => validateEmbeddingProviderSetup(settings)).toThrow(
      RAGSetupException,
    )

    const readiness = getEmbeddingProviderReadiness(settings)
    expect(readiness.ready).toBe(false)
    if (!readiness.ready) {
      expect(readiness.summary.code).toBe('provider-not-configured')
      expect(readiness.summary.providerLabel).toBe('Voyage AI')
      expect(readiness.summary.canOpenSettings).toBe(true)
    }
  })

  it('succeeds when OpenAI key is configured and selected', () => {
    const { settings } = withUpdatedProvider(createBaseSettings(), 'openai', {
      apiKey: 'sk-openai-test',
    })
    const configured: SmartComposerSettings = {
      ...settings,
      embeddingModelId: 'openai/text-embedding-3-small',
    }

    const validated = validateEmbeddingProviderSetup(configured)
    expect(validated.model.id).toBe('openai/text-embedding-3-small')
    expect(validated.providerLabel).toBe('OpenAI')
  })

  it('throws RAGSetupException when an OpenAI-compatible embedding provider lacks baseUrl', () => {
    const base = createBaseSettings()
    const customSettings: SmartComposerSettings = {
      ...base,
      providers: [
        ...base.providers,
        {
          id: 'my-compat',
          type: 'openai-compatible',
          apiKey: 'secret',
          baseUrl: '',
        },
      ],
      embeddingModels: [
        ...base.embeddingModels,
        {
          id: 'my-compat/embed',
          providerId: 'my-compat',
          providerType: 'openai-compatible',
          model: 'embed-v1',
          dimension: 768,
        },
      ],
      embeddingModelId: 'my-compat/embed',
    }

    expect(() => validateEmbeddingProviderSetup(customSettings)).toThrow(
      RAGSetupException,
    )
  })
})
