import { chatModelSchema } from '../../../types/chat-model.types'
import { PromptLevel } from '../../../types/prompt-level.types'
import { LLMProvider } from '../../../types/provider.types'

import {
  formatChatModelValidationError,
  getDefaultChatProvider,
  validateChatModelInput,
} from './AddChatModelModal'

jest.mock('../../common/ReactModal', () => ({
  ReactModal: class ReactModal {},
}))

describe('AddChatModelModal helpers', () => {
  const providers: LLMProvider[] = [
    { type: 'voyage', id: 'voyage' },
    { type: 'openai', id: 'openai' },
    { type: 'ollama', id: 'ollama' },
  ]

  describe('getDefaultChatProvider', () => {
    it('selects the first configured provider that supports chat', () => {
      const defaultProvider = getDefaultChatProvider(providers)
      expect(defaultProvider?.id).toBe('openai')
      expect(defaultProvider?.type).toBe('openai')
    })

    it('returns undefined when no configured provider supports chat', () => {
      const nonChatProviders: LLMProvider[] = [
        { type: 'voyage', id: 'voyage' },
        { type: 'microsoft-ai', id: 'microsoft-ai' },
      ]
      expect(getDefaultChatProvider(nonChatProviders)).toBeUndefined()
    })
  })

  describe('validateChatModelInput', () => {
    it('rejects whitespace-only IDs and model names', () => {
      const missingId = validateChatModelInput({
        formData: {
          id: '   ',
          providerId: 'openai',
          model: 'gpt-4o',
          promptLevel: PromptLevel.Default,
        },
        contextWindowInput: '',
        providers,
        existingModels: [],
      })
      expect(missingId).toEqual({
        ok: false,
        error: 'Model ID is required.',
      })

      const missingModel = validateChatModelInput({
        formData: {
          id: 'my-chat',
          providerId: 'openai',
          model: '   ',
          promptLevel: PromptLevel.Default,
        },
        contextWindowInput: '',
        providers,
        existingModels: [],
      })
      expect(missingModel).toEqual({
        ok: false,
        error: 'Model name is required.',
      })
    })

    it('detects duplicate IDs after trimming whitespace', () => {
      const result = validateChatModelInput({
        formData: {
          id: '  my-chat  ',
          providerId: 'openai',
          model: 'gpt-4o',
          promptLevel: PromptLevel.Default,
        },
        contextWindowInput: '',
        providers,
        existingModels: [{ id: 'my-chat' }],
      })
      expect(result).toEqual({
        ok: false,
        error: 'Model with this ID already exists. Try a different ID.',
      })
    })

    it('rejects when no compatible chat provider is configured or provider does not support chat', () => {
      const noCompatible = validateChatModelInput({
        formData: {
          id: 'my-chat',
          providerId: '',
          model: 'gpt-4o',
          promptLevel: PromptLevel.Default,
        },
        contextWindowInput: '',
        providers: [{ type: 'voyage', id: 'voyage' }],
        existingModels: [],
      })
      expect(noCompatible).toEqual({
        ok: false,
        error: 'No configured provider supports chat models.',
      })

      const incompatible = validateChatModelInput({
        formData: {
          id: 'my-chat',
          providerId: 'voyage',
          model: 'gpt-4o',
          promptLevel: PromptLevel.Default,
        },
        contextWindowInput: '',
        providers,
        existingModels: [],
      })
      expect(incompatible).toEqual({
        ok: false,
        error: 'Selected provider does not support chat models.',
      })
    })

    it('validates context window for manual-context-window providers', () => {
      const invalid = validateChatModelInput({
        formData: {
          id: 'local-llama',
          providerId: 'ollama',
          model: 'llama3',
          promptLevel: PromptLevel.Default,
        },
        contextWindowInput: '0',
        providers,
        existingModels: [],
      })
      expect(invalid).toEqual({
        ok: false,
        error: 'Context window must be a positive integer.',
      })

      const valid = validateChatModelInput({
        formData: {
          id: '  local-llama  ',
          providerId: 'ollama',
          model: '  llama3  ',
          promptLevel: PromptLevel.Simple,
        },
        contextWindowInput: '32768',
        providers,
        existingModels: [],
      })
      expect(valid).toEqual({
        ok: true,
        data: {
          id: 'local-llama',
          providerId: 'ollama',
          providerType: 'ollama',
          model: 'llama3',
          promptLevel: PromptLevel.Simple,
          contextWindow: 32768,
        },
      })
    })
  })

  describe('chatModelSchema and error formatting', () => {
    it('trims string fields and rejects whitespace-only values', () => {
      const valid = chatModelSchema.safeParse({
        providerType: 'openai',
        providerId: ' openai ',
        id: ' chat-1 ',
        model: ' gpt-4o ',
        promptLevel: PromptLevel.Default,
      })
      expect(valid.success).toBe(true)
      if (valid.success) {
        expect(valid.data.providerId).toBe('openai')
        expect(valid.data.id).toBe('chat-1')
        expect(valid.data.model).toBe('gpt-4o')
      }

      const invalid = chatModelSchema.safeParse({
        providerType: 'openai',
        providerId: 'openai',
        id: '   ',
        model: '   ',
      })
      expect(invalid.success).toBe(false)
      if (!invalid.success) {
        expect(formatChatModelValidationError(invalid.error.issues)).toEqual(
          ['Model ID is required.', 'Model name is required.'].join('\n'),
        )
      }
    })
  })
})
