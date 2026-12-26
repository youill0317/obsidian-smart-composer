import { LLMProvider } from '../../../types/provider.types'

import {
  getProviderOptionsByCapability,
  submitCustomModelForm,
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

describe('submitCustomModelForm', () => {
  it('rechecks duplicate IDs at save time when models change while the form is open', async () => {
    const state = {
      existingModels: [{ id: 'gpt-4o' }],
      providers: [{ id: 'openai' }],
    }
    const onSubmit = jest.fn()
    const onValidationError = jest.fn()

    const submit = () =>
      submitCustomModelForm({
        id: 'new-model',
        providerId: 'openai',
        getExistingModels: () => state.existingModels,
        getProviders: () => state.providers,
        onSubmit,
        onValidationError,
      })

    // Simulate another model with the same ID being added while the form is open
    state.existingModels = [...state.existingModels, { id: 'new-model' }]

    const result = await submit()

    expect(result).toBe(false)
    expect(onValidationError).toHaveBeenCalledWith(
      'Model with this ID already exists. Try a different ID.',
    )
    expect(onSubmit).not.toHaveBeenCalled()
  })

  it('rechecks provider existence at save time when providers change while the form is open', async () => {
    const state = {
      existingModels: [{ id: 'gpt-4o' }],
      providers: [{ id: 'openai' }, { id: 'anthropic' }],
    }
    const onSubmit = jest.fn()
    const onValidationError = jest.fn()

    const submit = () =>
      submitCustomModelForm({
        id: 'new-model',
        providerId: 'anthropic',
        getExistingModels: () => state.existingModels,
        getProviders: () => state.providers,
        onSubmit,
        onValidationError,
      })

    // Simulate the selected provider being removed while the form is open
    state.providers = [{ id: 'openai' }]

    const result = await submit()

    expect(result).toBe(false)
    expect(onValidationError).toHaveBeenCalledWith(
      'Provider with this ID does not exist',
    )
    expect(onSubmit).not.toHaveBeenCalled()
  })

  it('invokes onSubmit when live state is valid at save time', async () => {
    const state = {
      existingModels: [{ id: 'new-model' }],
      providers: [] as { id: string }[],
    }
    const onSubmit = jest.fn().mockResolvedValue(undefined)
    const onValidationError = jest.fn()

    const submit = () =>
      submitCustomModelForm({
        id: 'new-model',
        providerId: 'openai',
        getExistingModels: () => state.existingModels,
        getProviders: () => state.providers,
        onSubmit,
        onValidationError,
      })

    // Simulate conflicting model removed and provider added before save
    state.existingModels = []
    state.providers = [{ id: 'openai' }]

    const result = await submit()

    expect(result).toBe(true)
    expect(onValidationError).not.toHaveBeenCalled()
    expect(onSubmit).toHaveBeenCalledTimes(1)
  })
})
