jest.mock(
  'obsidian',
  () => ({
    Modal: class Modal {},
    Notice: class Notice {},
  }),
  { virtual: true },
)

import { ChatModel } from '../../../types/chat-model.types'
import { EmbeddingModel } from '../../../types/embedding-model.types'
import { PromptLevel } from '../../../types/prompt-level.types'
import { hasChatModelSettings } from '../sections/models/ChatModelSettings'

import {
  buildChatModelForSave,
  parseSamplingSettings,
  saveEditedEmbeddingModel,
  shouldClearEmbeddingVectors,
  stripProviderSpecificFields,
} from './modelFormHelpers'

describe('stripProviderSpecificFields and buildChatModelForSave', () => {
  const openaiModel: ChatModel = {
    id: 'my-custom-chat',
    providerId: 'openai',
    providerType: 'openai',
    model: 'gpt-4o',
    promptLevel: PromptLevel.Default,
    enable: true,
    temperature: 0.7,
    top_p: 0.9,
    max_tokens: 2048,
    reasoning: { reasoning_effort: 'high' },
  }

  it('drops stale provider-specific fields when providerType changes while preserving base and sampling fields', () => {
    const switched = stripProviderSpecificFields(
      openaiModel,
      'gemini',
      'gemini',
    )
    expect(switched).not.toHaveProperty('reasoning')
    expect(switched).toMatchObject({
      id: 'my-custom-chat',
      providerId: 'gemini',
      providerType: 'gemini',
      model: 'gpt-4o',
      temperature: 0.7,
      top_p: 0.9,
      max_tokens: 2048,
    })

    const saved = buildChatModelForSave({
      formData: {
        ...openaiModel,
        providerId: 'gemini',
        providerType: 'gemini',
        model: 'gemini-2.5-pro',
      } as ChatModel,
      originalModel: openaiModel,
      contextWindowInput: '',
    })

    expect(saved.success).toBe(true)
    if (saved.success) {
      expect(saved.data).not.toHaveProperty('reasoning')
      expect(saved.data).toMatchObject({
        id: 'my-custom-chat',
        providerId: 'gemini',
        providerType: 'gemini',
        model: 'gemini-2.5-pro',
        temperature: 0.7,
        top_p: 0.9,
        max_tokens: 2048,
      })
    }
  })

  it('preserves provider-specific fields when providerType is unchanged', () => {
    const saved = buildChatModelForSave({
      formData: {
        ...openaiModel,
        model: 'gpt-4.1',
      },
      originalModel: openaiModel,
      contextWindowInput: '',
    })

    expect(saved.success).toBe(true)
    if (saved.success && saved.data.providerType === 'openai') {
      expect(saved.data.reasoning).toEqual({ reasoning_effort: 'high' })
      expect(saved.data.model).toBe('gpt-4.1')
    }
  })

  it('requires positive integer contextWindow when switching to a manual context-window provider and drops it when switching away', () => {
    const missingCtx = buildChatModelForSave({
      formData: stripProviderSpecificFields(openaiModel, 'ollama', 'ollama'),
      originalModel: openaiModel,
      contextWindowInput: '',
    })
    expect(missingCtx.success).toBe(false)

    const withCtx = buildChatModelForSave({
      formData: stripProviderSpecificFields(openaiModel, 'ollama', 'ollama'),
      originalModel: openaiModel,
      contextWindowInput: '128000',
    })
    expect(withCtx.success).toBe(true)
    if (withCtx.success && withCtx.data.providerType === 'ollama') {
      expect(withCtx.data.contextWindow).toBe(128000)
    }

    const ollamaModel: ChatModel = {
      id: 'local-llama',
      providerId: 'ollama',
      providerType: 'ollama',
      model: 'llama3',
      contextWindow: 65536,
    }
    const switchedToOpenAI = buildChatModelForSave({
      formData: stripProviderSpecificFields(ollamaModel, 'openai', 'openai'),
      originalModel: ollamaModel,
      contextWindowInput: '65536',
    })
    expect(switchedToOpenAI.success).toBe(true)
    if (switchedToOpenAI.success) {
      expect(switchedToOpenAI.data).not.toHaveProperty('contextWindow')
    }
  })
})

describe('shouldClearEmbeddingVectors', () => {
  const original = {
    providerId: 'openai',
    model: 'text-embedding-3-small',
    dimension: 1536,
  }

  it('returns false when providerId, model, and dimension are unchanged', () => {
    expect(shouldClearEmbeddingVectors(original, { ...original })).toBe(false)
  })

  it('returns true when providerId, model, or dimension changes', () => {
    expect(
      shouldClearEmbeddingVectors(original, {
        ...original,
        providerId: 'custom-openai',
      }),
    ).toBe(true)
    expect(
      shouldClearEmbeddingVectors(original, {
        ...original,
        model: 'text-embedding-3-large',
      }),
    ).toBe(true)
    expect(
      shouldClearEmbeddingVectors(original, {
        ...original,
        dimension: 768,
      }),
    ).toBe(true)
  })
})

describe('saveEditedEmbeddingModel', () => {
  const originalModel: EmbeddingModel = {
    id: 'custom-embed',
    providerId: 'openai',
    providerType: 'openai',
    model: 'text-embedding-3-small',
    dimension: 1536,
  }

  const updatedModel: EmbeddingModel = {
    ...originalModel,
    model: 'text-embedding-3-large',
    dimension: 3072,
  }

  it('saves updated settings before clearing existing vectors', async () => {
    const events: string[] = []

    const saved = await saveEditedEmbeddingModel({
      originalModel,
      updatedModel,
      getEmbeddingRowCount: jest.fn(async () => {
        events.push('stats')
        return 42
      }),
      confirmClearVectors: jest.fn(async (rowCount) => {
        events.push(`confirm:${rowCount}`)
        return true
      }),
      saveSettings: jest.fn(async () => {
        events.push('saveSettings')
      }),
      clearVectors: jest.fn(async () => {
        events.push('clearVectors')
      }),
    })

    expect(saved).toBe(true)
    expect(events).toEqual([
      'stats',
      'confirm:42',
      'saveSettings',
      'clearVectors',
    ])
  })

  it('does not clear existing vectors if saving settings fails', async () => {
    const clearVectors = jest.fn(async () => {})

    await expect(
      saveEditedEmbeddingModel({
        originalModel,
        updatedModel,
        getEmbeddingRowCount: jest.fn(async () => 42),
        confirmClearVectors: jest.fn(async () => true),
        saveSettings: jest.fn(async () => {
          throw new Error('Smart Composer settings could not be saved.')
        }),
        clearVectors,
      }),
    ).rejects.toThrow('Smart Composer settings could not be saved.')

    expect(clearVectors).not.toHaveBeenCalled()
  })

  it('aborts without saving or clearing when confirmation is declined', async () => {
    const saveSettings = jest.fn(async () => {})
    const clearVectors = jest.fn(async () => {})

    const saved = await saveEditedEmbeddingModel({
      originalModel,
      updatedModel,
      getEmbeddingRowCount: jest.fn(async () => 10),
      confirmClearVectors: jest.fn(async () => false),
      saveSettings,
      clearVectors,
    })

    expect(saved).toBe(false)
    expect(saveSettings).not.toHaveBeenCalled()
    expect(clearVectors).not.toHaveBeenCalled()
  })

  it('saves without prompting or clearing when no vectors are indexed', async () => {
    const confirmClearVectors = jest.fn(async () => true)
    const saveSettings = jest.fn(async () => {})
    const clearVectors = jest.fn(async () => {})

    const saved = await saveEditedEmbeddingModel({
      originalModel,
      updatedModel,
      getEmbeddingRowCount: jest.fn(async () => 0),
      confirmClearVectors,
      saveSettings,
      clearVectors,
    })

    expect(saved).toBe(true)
    expect(confirmClearVectors).not.toHaveBeenCalled()
    expect(saveSettings).toHaveBeenCalledTimes(1)
    expect(clearVectors).not.toHaveBeenCalled()
  })

  it('surfaces a clear error if clearing vectors fails after settings are saved', async () => {
    const saveSettings = jest.fn(async () => {})

    await expect(
      saveEditedEmbeddingModel({
        originalModel,
        updatedModel,
        getEmbeddingRowCount: jest.fn(async () => 5),
        confirmClearVectors: jest.fn(async () => true),
        saveSettings,
        clearVectors: jest.fn(async () => {
          throw new Error('disk full')
        }),
      }),
    ).rejects.toThrow(
      'Model settings were saved, but clearing existing embeddings failed: disk full',
    )

    expect(saveSettings).toHaveBeenCalledTimes(1)
  })
})

describe('parseSamplingSettings', () => {
  it('maps blank inputs to undefined so provider defaults apply', () => {
    expect(
      parseSamplingSettings({ temperature: '', top_p: '  ', max_tokens: '' }),
    ).toEqual({
      success: true,
      data: {
        temperature: undefined,
        top_p: undefined,
        max_tokens: undefined,
      },
    })
  })

  it('accepts valid values including temperature 0 and top_p 1', () => {
    expect(
      parseSamplingSettings({
        temperature: '0',
        top_p: '1',
        max_tokens: '4096',
      }),
    ).toEqual({
      success: true,
      data: {
        temperature: 0,
        top_p: 1,
        max_tokens: 4096,
      },
    })
  })

  it('rejects out-of-range or invalid inputs', () => {
    expect(
      parseSamplingSettings({ temperature: '-0.1', top_p: '', max_tokens: '' })
        .success,
    ).toBe(false)
    expect(
      parseSamplingSettings({ temperature: '2.5', top_p: '', max_tokens: '' })
        .success,
    ).toBe(false)
    expect(
      parseSamplingSettings({ temperature: '', top_p: '0', max_tokens: '' })
        .success,
    ).toBe(false)
    expect(
      parseSamplingSettings({ temperature: '', top_p: '1.5', max_tokens: '' })
        .success,
    ).toBe(false)
    expect(
      parseSamplingSettings({ temperature: '', top_p: '', max_tokens: '0' })
        .success,
    ).toBe(false)
    expect(
      parseSamplingSettings({ temperature: '', top_p: '', max_tokens: '12.5' })
        .success,
    ).toBe(false)
  })
})

describe('hasChatModelSettings', () => {
  it('returns true for all chat model providers including openrouter, mistral, voyage, and microsoft-ai', () => {
    const providerTypes: ChatModel['providerType'][] = [
      'openai',
      'openai-plan',
      'anthropic',
      'gemini',
      'xai',
      'deepseek',
      'mistral',
      'perplexity',
      'voyage',
      'openrouter',
      'ollama',
      'lm-studio',
      'microsoft-ai',
      'azure-openai',
      'openai-compatible',
    ]

    for (const providerType of providerTypes) {
      const model = {
        id: `test-${providerType}`,
        providerId: providerType,
        providerType,
        model: 'test-model',
      } as ChatModel
      expect(hasChatModelSettings(model)).toBe(true)
    }
  })
})
