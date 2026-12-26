import { Notice } from 'obsidian'

import * as embeddingProvider from '../../../core/rag/embeddingProvider'
import { smartComposerSettingsSchema } from '../../../settings/schema/setting.types'
import type { SmartComposerSettings } from '../../../settings/schema/setting.types'
import type { LLMProvider } from '../../../types/provider.types'

import {
  buildNextSettingsForProviderSubmit,
  submitProviderForm,
} from './ProviderFormModal'

jest.mock('../../common/ReactModal', () => ({
  ReactModal: class ReactModal {},
}))
jest.mock('./OpenAIPlanSetting', () => ({
  OpenAIPlanSetting: () => null,
}))

function createSettings(
  overrides: Partial<SmartComposerSettings> = {},
): SmartComposerSettings {
  return {
    ...smartComposerSettingsSchema.parse({}),
    ...overrides,
  }
}

function createMockPlugin(initialSettings: SmartComposerSettings) {
  let settings = initialSettings
  const setSettings = jest.fn(
    (
      updater:
        | SmartComposerSettings
        | ((current: SmartComposerSettings) => SmartComposerSettings),
    ) => {
      settings = typeof updater === 'function' ? updater(settings) : updater
      return Promise.resolve()
    },
  )

  return {
    get settings() {
      return settings
    },
    setSettings,
  }
}

describe('ProviderFormModal submit flow', () => {
  beforeEach(() => {
    jest.clearAllMocks()
  })

  describe('ID pre-checks', () => {
    it('shows a notice and returns early when editing a missing provider ID', async () => {
      const plugin = createMockPlugin(createSettings())
      const onClose = jest.fn()

      await submitProviderForm({
        plugin,
        isEditMode: true,
        formData: {
          type: 'openai',
          id: 'missing-provider',
          apiKey: 'sk-test',
        },
        apiKeyChanged: true,
        onClose,
      })

      expect(Notice).toHaveBeenCalledWith('No provider found with this ID')
      expect(plugin.setSettings).not.toHaveBeenCalled()
      expect(onClose).not.toHaveBeenCalled()
    })

    it('shows a notice and returns early when creating a duplicate provider ID', async () => {
      const plugin = createMockPlugin(createSettings())
      const onClose = jest.fn()

      await submitProviderForm({
        plugin,
        isEditMode: false,
        formData: {
          type: 'openai-compatible',
          id: 'openai',
          apiKey: 'sk-test',
          baseUrl: 'https://example.com/v1',
        },
        apiKeyChanged: true,
        onClose,
      })

      expect(Notice).toHaveBeenCalledWith(
        'Provider with this ID already exists. Try a different ID.',
      )
      expect(plugin.setSettings).not.toHaveBeenCalled()
      expect(onClose).not.toHaveBeenCalled()
    })
  })

  describe('schema validation', () => {
    it('shows validation errors and skips setSettings in create mode', async () => {
      const plugin = createMockPlugin(createSettings())
      const onClose = jest.fn()

      await submitProviderForm({
        plugin,
        isEditMode: false,
        formData: {
          type: 'openai-compatible',
          id: '',
          apiKey: '',
          baseUrl: '',
        },
        apiKeyChanged: false,
        onClose,
      })

      expect(Notice).toHaveBeenCalledWith(
        'id is required\nbase URL is required',
      )
      expect(plugin.setSettings).not.toHaveBeenCalled()
      expect(onClose).not.toHaveBeenCalled()
    })

    it('shows validation errors and skips setSettings in edit mode', async () => {
      const existing: LLMProvider = {
        type: 'openai-compatible',
        id: 'custom-compat',
        apiKey: 'sk-existing',
        baseUrl: 'https://example.com/v1',
      }
      const base = createSettings()
      const plugin = createMockPlugin(
        createSettings({
          providers: [...base.providers, existing],
        }),
      )
      const onClose = jest.fn()

      await submitProviderForm({
        plugin,
        isEditMode: true,
        formData: {
          ...existing,
          baseUrl: '',
        },
        apiKeyChanged: false,
        onClose,
      })

      expect(Notice).toHaveBeenCalledWith('base URL is required')
      expect(plugin.setSettings).not.toHaveBeenCalled()
      expect(onClose).not.toHaveBeenCalled()
    })
  })

  describe('edit mode credential preservation', () => {
    it('preserves existing apiKey and credentialsSecretId when apiKeyChanged is false', async () => {
      const existing: LLMProvider = {
        type: 'openai-compatible',
        id: 'custom-provider',
        apiKey: 'sk-stored-secret',
        credentialsSecretId: 'secret-id-123',
        baseUrl: 'https://old.example.com/v1',
      }
      const base = createSettings()
      const plugin = createMockPlugin(
        createSettings({
          providers: [...base.providers, existing],
        }),
      )
      const onClose = jest.fn()

      await submitProviderForm({
        plugin,
        isEditMode: true,
        formData: {
          type: 'openai-compatible',
          id: 'custom-provider',
          apiKey: '',
          baseUrl: 'https://new.example.com/v1',
        },
        apiKeyChanged: false,
        onClose,
      })

      const saved = plugin.settings.providers.find(
        (p) => p.id === 'custom-provider',
      )
      expect(saved).toEqual({
        type: 'openai-compatible',
        id: 'custom-provider',
        apiKey: 'sk-stored-secret',
        credentialsSecretId: 'secret-id-123',
        baseUrl: 'https://new.example.com/v1',
      })
      expect(onClose).toHaveBeenCalledTimes(1)
    })

    it('updates apiKey and preserves credentialsSecretId when apiKeyChanged is true with a non-empty key', async () => {
      const existing: LLMProvider = {
        type: 'openai-compatible',
        id: 'custom-provider',
        apiKey: 'sk-old',
        credentialsSecretId: 'secret-id-123',
        baseUrl: 'https://example.com/v1',
      }
      const base = createSettings()
      const plugin = createMockPlugin(
        createSettings({
          providers: [...base.providers, existing],
        }),
      )
      const onClose = jest.fn()

      await submitProviderForm({
        plugin,
        isEditMode: true,
        formData: {
          ...existing,
          apiKey: 'sk-new',
        },
        apiKeyChanged: true,
        onClose,
      })

      const saved = plugin.settings.providers.find(
        (p) => p.id === 'custom-provider',
      )
      expect(saved).toEqual({
        ...existing,
        apiKey: 'sk-new',
        credentialsSecretId: 'secret-id-123',
      })
      expect(onClose).toHaveBeenCalledTimes(1)
    })

    it('clears credentialsSecretId when apiKeyChanged is true and apiKey is empty', async () => {
      const existing: LLMProvider = {
        type: 'openai-compatible',
        id: 'custom-provider',
        apiKey: 'sk-old',
        credentialsSecretId: 'secret-id-123',
        baseUrl: 'https://example.com/v1',
      }
      const base = createSettings()
      const plugin = createMockPlugin(
        createSettings({
          providers: [...base.providers, existing],
        }),
      )
      const onClose = jest.fn()

      await submitProviderForm({
        plugin,
        isEditMode: true,
        formData: {
          ...existing,
          apiKey: '',
        },
        apiKeyChanged: true,
        onClose,
      })

      const saved = plugin.settings.providers.find(
        (p) => p.id === 'custom-provider',
      )
      expect(saved).toEqual({
        ...existing,
        apiKey: '',
        credentialsSecretId: undefined,
      })
      expect(onClose).toHaveBeenCalledTimes(1)
    })

    it('skips resolveAutoMatchedEmbeddingModel if the edited provider was concurrently removed', () => {
      const resolveSpy = jest.spyOn(
        embeddingProvider,
        'resolveAutoMatchedEmbeddingModel',
      )
      const current = createSettings()

      const result = buildNextSettingsForProviderSubmit(current, {
        isEditMode: true,
        formData: {
          type: 'gemini',
          id: 'removed-provider',
          apiKey: 'gem-key',
        },
        apiKeyChanged: true,
      })

      expect(resolveSpy).not.toHaveBeenCalled()
      expect(result.autoMatchedModel).toBeNull()
      expect(result.nextSettings.providers).toEqual(current.providers)
      resolveSpy.mockRestore()
    })
  })

  describe('create mode and embedding auto-match', () => {
    it('appends the new provider in create mode and closes the modal', async () => {
      const plugin = createMockPlugin(createSettings())
      const onClose = jest.fn()
      const newProvider: LLMProvider = {
        type: 'openai-compatible',
        id: 'my-custom-provider',
        apiKey: 'sk-custom',
        baseUrl: 'https://custom.example.com/v1',
      }

      await submitProviderForm({
        plugin,
        isEditMode: false,
        formData: newProvider,
        apiKeyChanged: true,
        onClose,
      })

      expect(plugin.settings.providers).toContainEqual(newProvider)
      expect(Notice).not.toHaveBeenCalled()
      expect(onClose).toHaveBeenCalledTimes(1)
    })

    it('auto-switches embedding model and notifies when editing configures a supported provider', async () => {
      const plugin = createMockPlugin(createSettings())
      const onClose = jest.fn()

      await submitProviderForm({
        plugin,
        isEditMode: true,
        formData: {
          type: 'gemini',
          id: 'gemini',
          apiKey: 'gem-key-123',
        },
        apiKeyChanged: true,
        onClose,
      })

      expect(plugin.settings.embeddingModelId).toBe('gemini/gemini-embedding-2')
      expect(Notice).toHaveBeenCalledWith(
        'Embedding model automatically switched to gemini/gemini-embedding-2 (Gemini).',
      )
      expect(onClose).toHaveBeenCalledTimes(1)
    })

    it('auto-switches embedding model and notifies when creating a supported provider', async () => {
      const base = createSettings()
      const plugin = createMockPlugin(
        createSettings({
          providers: base.providers.filter((p) => p.id !== 'gemini'),
        }),
      )
      const onClose = jest.fn()

      await submitProviderForm({
        plugin,
        isEditMode: false,
        formData: {
          type: 'gemini',
          id: 'gemini',
          apiKey: 'gem-key-456',
        },
        apiKeyChanged: true,
        onClose,
      })

      expect(plugin.settings.providers).toContainEqual({
        type: 'gemini',
        id: 'gemini',
        apiKey: 'gem-key-456',
      })
      expect(plugin.settings.embeddingModelId).toBe('gemini/gemini-embedding-2')
      expect(Notice).toHaveBeenCalledWith(
        'Embedding model automatically switched to gemini/gemini-embedding-2 (Gemini).',
      )
      expect(onClose).toHaveBeenCalledTimes(1)
    })
  })
})
