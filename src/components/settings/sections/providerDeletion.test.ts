import {
  DEFAULT_OCR_OPTIONS,
  SmartComposerSettings,
  smartComposerSettingsSchema,
} from '../../../settings/schema/setting.types'
import { ChatModel } from '../../../types/chat-model.types'
import { EmbeddingModel } from '../../../types/embedding-model.types'
import { LLMProvider } from '../../../types/provider.types'

import {
  buildSettingsAfterProviderDeletion,
  getActiveModelRolesForProvider,
} from './providerDeletion'

function createSettings(
  overrides: Partial<SmartComposerSettings> = {},
): SmartComposerSettings {
  return {
    ...smartComposerSettingsSchema.parse({}),
    ...overrides,
  }
}

const customProvider: LLMProvider = {
  id: 'custom-openai',
  type: 'openai-compatible',
  apiKey: 'secret',
  baseUrl: 'https://example.com/v1',
}

const customChatModel: ChatModel = {
  providerType: 'openai-compatible',
  providerId: customProvider.id,
  id: 'custom/chat',
  model: 'custom-chat',
  enable: true,
}

const customApplyModel: ChatModel = {
  providerType: 'openai-compatible',
  providerId: customProvider.id,
  id: 'custom/apply',
  model: 'custom-apply',
  enable: true,
}

const customEmbeddingModel: EmbeddingModel = {
  providerType: 'openai-compatible',
  providerId: customProvider.id,
  id: 'custom/embed',
  model: 'custom-embed',
  dimension: 1536,
}

describe('getActiveModelRolesForProvider', () => {
  it('returns an empty list when no active model belongs to the provider', () => {
    const base = createSettings()
    const settings = createSettings({
      providers: [...base.providers, customProvider],
      chatModels: [...base.chatModels, customChatModel],
      embeddingModels: [...base.embeddingModels, customEmbeddingModel],
    })

    expect(getActiveModelRolesForProvider(settings, customProvider.id)).toEqual(
      [],
    )
  })

  it('returns every active role referencing models from the provider', () => {
    const base = createSettings()
    const settings = createSettings({
      providers: [...base.providers, customProvider],
      chatModels: [...base.chatModels, customChatModel, customApplyModel],
      embeddingModels: [...base.embeddingModels, customEmbeddingModel],
      chatModelId: customChatModel.id,
      applyModelId: customApplyModel.id,
      embeddingModelId: customEmbeddingModel.id,
    })

    expect(getActiveModelRolesForProvider(settings, customProvider.id)).toEqual(
      ['Chat Model', 'Apply Model', 'Embedding Model'],
    )
  })
})

describe('buildSettingsAfterProviderDeletion', () => {
  it('removes the provider and its models while preserving unrelated active selections', () => {
    const base = createSettings()
    const settings = createSettings({
      providers: [...base.providers, customProvider],
      chatModels: [...base.chatModels, customChatModel],
      embeddingModels: [...base.embeddingModels, customEmbeddingModel],
    })

    const next = buildSettingsAfterProviderDeletion(settings, customProvider.id)

    expect(next.providers.some((p) => p.id === customProvider.id)).toBe(false)
    expect(
      next.chatModels.some((m) => m.providerId === customProvider.id),
    ).toBe(false)
    expect(
      next.embeddingModels.some((m) => m.providerId === customProvider.id),
    ).toBe(false)
    expect(next.chatModelId).toBe(settings.chatModelId)
    expect(next.applyModelId).toBe(settings.applyModelId)
    expect(next.embeddingModelId).toBe(settings.embeddingModelId)
  })

  it('reassigns removed active models to the first remaining enabled models and never selects openai-plan for applyModelId', () => {
    const planModel: ChatModel = {
      providerType: 'openai-plan',
      providerId: 'openai-plan',
      id: 'plan/gpt',
      model: 'gpt-5',
      enable: true,
    }
    const disabledApiModel: ChatModel = {
      providerType: 'openai',
      providerId: 'openai',
      id: 'openai/disabled',
      model: 'gpt-disabled',
      enable: false,
    }
    const enabledApiModel: ChatModel = {
      providerType: 'openai',
      providerId: 'openai',
      id: 'openai/enabled',
      model: 'gpt-enabled',
      enable: true,
    }
    const remainingEmbeddingModel: EmbeddingModel = {
      providerType: 'openai',
      providerId: 'openai',
      id: 'openai/text-embedding-3-small',
      model: 'text-embedding-3-small',
      dimension: 1536,
    }

    const settings = createSettings({
      providers: [
        customProvider,
        { id: 'openai-plan', type: 'openai-plan' },
        { id: 'openai', type: 'openai' },
      ],
      chatModels: [
        customChatModel,
        customApplyModel,
        planModel,
        disabledApiModel,
        enabledApiModel,
      ],
      embeddingModels: [customEmbeddingModel, remainingEmbeddingModel],
      chatModelId: customChatModel.id,
      applyModelId: customApplyModel.id,
      embeddingModelId: customEmbeddingModel.id,
    })

    const next = buildSettingsAfterProviderDeletion(settings, customProvider.id)

    expect(next.chatModelId).toBe(planModel.id)
    expect(next.applyModelId).toBe(enabledApiModel.id)
    expect(next.embeddingModelId).toBe(remainingEmbeddingModel.id)
  })

  it('leaves applyModelId empty rather than falling back to an openai-plan model', () => {
    const planModel: ChatModel = {
      providerType: 'openai-plan',
      providerId: 'openai-plan',
      id: 'plan/gpt',
      model: 'gpt-5',
      enable: true,
    }

    const settings = createSettings({
      providers: [customProvider, { id: 'openai-plan', type: 'openai-plan' }],
      chatModels: [customApplyModel, planModel],
      embeddingModels: [customEmbeddingModel],
      chatModelId: planModel.id,
      applyModelId: customApplyModel.id,
      embeddingModelId: customEmbeddingModel.id,
    })

    const next = buildSettingsAfterProviderDeletion(settings, customProvider.id)

    expect(next.applyModelId).toBe('')
    expect(next.embeddingModelId).toBe('')
  })

  it('resets ocr, transcription, and liveVoice provider IDs referencing the deleted provider', () => {
    const base = createSettings()
    const customMistral: LLMProvider = {
      id: 'custom-mistral',
      type: 'mistral',
      apiKey: 'secret',
    }
    const customGemini: LLMProvider = {
      id: 'custom-gemini',
      type: 'gemini',
      apiKey: 'secret',
    }

    const settings = createSettings({
      providers: [...base.providers, customMistral, customGemini],
      ocr: { ...base.ocr, providerId: customMistral.id },
      transcription: {
        providerId: customGemini.id,
        model: 'gemini-transcribe-1',
      },
      liveVoice: {
        providerId: customGemini.id,
        model: 'gemini-live-1',
        voice: 'Puck',
      },
    })

    const afterMistral = buildSettingsAfterProviderDeletion(
      settings,
      customMistral.id,
    )
    expect(afterMistral.ocr.providerId).toBe(DEFAULT_OCR_OPTIONS.providerId)

    const afterGemini = buildSettingsAfterProviderDeletion(
      afterMistral,
      customGemini.id,
    )
    expect(afterGemini.transcription.providerId).toBe('gemini')
    expect(afterGemini.liveVoice.providerId).toBe('gemini')
  })
})
