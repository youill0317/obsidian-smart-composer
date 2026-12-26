import { LLMProvider } from '../../../types/provider.types'

import {
  getProviderOptionsByCapability,
  validateCustomModelBase,
} from './CustomModelFormModal'

describe('validateCustomModelBase', () => {
  const existingModels = [{ id: 'gpt-4o' }, { id: 'custom-model' }]
  const providers = [{ id: 'openai' }, { id: 'anthropic' }]

  it('returns an error when a model with the same ID already exists', () => {
    expect(
      validateCustomModelBase({
        id: 'custom-model',
        providerId: 'openai',
        existingModels,
        providers,
      }),
    ).toBe('Model with this ID already exists. Try a different ID.')
  })

  it('returns an error when the provider ID does not exist', () => {
    expect(
      validateCustomModelBase({
        id: 'new-model',
        providerId: 'missing-provider',
        existingModels,
        providers,
      }),
    ).toBe('Provider with this ID does not exist')
  })

  it('checks duplicate model ID before provider existence', () => {
    expect(
      validateCustomModelBase({
        id: 'gpt-4o',
        providerId: 'missing-provider',
        existingModels,
        providers,
      }),
    ).toBe('Model with this ID already exists. Try a different ID.')
  })

  it('returns null when the model ID is unique and the provider exists', () => {
    expect(
      validateCustomModelBase({
        id: 'new-model',
        providerId: 'anthropic',
        existingModels,
        providers,
      }),
    ).toBeNull()
  })
})

describe('getProviderOptionsByCapability', () => {
  const providers: LLMProvider[] = [
    { id: 'anthropic-main', type: 'anthropic' },
    { id: 'openai-main', type: 'openai' },
    { id: 'voyage-main', type: 'voyage' },
    { id: 'gemini-main', type: 'gemini' },
  ]

  it('filters providers supporting chat models', () => {
    expect(getProviderOptionsByCapability(providers, 'supportChat')).toEqual({
      'anthropic-main': 'anthropic-main',
      'openai-main': 'openai-main',
      'gemini-main': 'gemini-main',
    })
  })

  it('filters providers supporting embedding models', () => {
    expect(
      getProviderOptionsByCapability(providers, 'supportEmbedding'),
    ).toEqual({
      'openai-main': 'openai-main',
      'voyage-main': 'voyage-main',
      'gemini-main': 'gemini-main',
    })
  })

  it('returns an empty object when no providers match', () => {
    expect(getProviderOptionsByCapability([], 'supportChat')).toEqual({})
  })
})
