import { DEFAULT_PROVIDERS } from '../../../constants'
import { embeddingModelSchema } from '../../../types/embedding-model.types'
import { LLMProvider } from '../../../types/provider.types'

import {
  formatEmbeddingModelValidationError,
  getDefaultEmbeddingProvider,
  parseOutputDimension,
  validateEmbeddingModelInput,
  verifyAndBuildEmbeddingModel,
} from './AddEmbeddingModelModal'

jest.mock('../../common/ReactModal', () => ({
  ReactModal: class ReactModal {},
}))

describe('AddEmbeddingModelModal helpers', () => {
  const providers: LLMProvider[] = [
    { type: 'openai-plan', id: 'openai-plan' },
    { type: 'anthropic', id: 'anthropic' },
    { type: 'openai', id: 'openai' },
    { type: 'gemini', id: 'gemini' },
  ]

  describe('getDefaultEmbeddingProvider', () => {
    it('selects the first provider that supports embeddings instead of openai-plan', () => {
      const defaultProvider = getDefaultEmbeddingProvider(DEFAULT_PROVIDERS)
      expect(defaultProvider?.id).toBe('openai')
      expect(defaultProvider?.type).toBe('openai')
    })

    it('returns undefined when no configured provider supports embeddings', () => {
      const nonEmbeddingProviders: LLMProvider[] = [
        { type: 'openai-plan', id: 'openai-plan' },
        { type: 'anthropic', id: 'anthropic' },
      ]
      expect(getDefaultEmbeddingProvider(nonEmbeddingProviders)).toBeUndefined()
    })
  })

  describe('parseOutputDimension', () => {
    it('returns undefined for empty or whitespace-only input', () => {
      expect(parseOutputDimension('')).toEqual({
        valid: true,
        value: undefined,
      })
      expect(parseOutputDimension('   ')).toEqual({
        valid: true,
        value: undefined,
      })
    })

    it('parses valid positive integer strings', () => {
      expect(parseOutputDimension('768')).toEqual({ valid: true, value: 768 })
      expect(parseOutputDimension(' 1536 ')).toEqual({
        valid: true,
        value: 1536,
      })
    })

    it.each(['768abc', '0', '-5', '1.5', '1e3', 'NaN'])(
      'rejects invalid output dimension "%s"',
      (invalidValue) => {
        const result = parseOutputDimension(invalidValue)
        expect(result).toEqual({
          valid: false,
          error: 'Output dimensions must be a positive integer.',
        })
      },
    )
  })

  describe('validateEmbeddingModelInput', () => {
    it('rejects whitespace-only IDs and model names', () => {
      const missingId = validateEmbeddingModelInput({
        formData: { id: '   ', providerId: 'openai', model: 'text-embed' },
        outputDimensionInput: '',
        providers,
        existingModels: [],
      })
      expect(missingId).toEqual({
        ok: false,
        error: 'Model ID is required.',
      })

      const missingModel = validateEmbeddingModelInput({
        formData: { id: 'my-embed', providerId: 'openai', model: '   ' },
        outputDimensionInput: '',
        providers,
        existingModels: [],
      })
      expect(missingModel).toEqual({
        ok: false,
        error: 'Model name is required.',
      })
    })

    it('detects duplicate IDs after trimming whitespace', () => {
      const result = validateEmbeddingModelInput({
        formData: {
          id: '  my-embed  ',
          providerId: 'openai',
          model: 'text-embedding-3-small',
        },
        outputDimensionInput: '',
        providers,
        existingModels: [{ id: 'my-embed' }],
      })
      expect(result).toEqual({
        ok: false,
        error: 'Model with this ID already exists. Try a different ID.',
      })
    })

    it('rejects when no compatible provider is configured or provider does not support embeddings', () => {
      const noCompatible = validateEmbeddingModelInput({
        formData: {
          id: 'my-embed',
          providerId: '',
          model: 'text-embedding-3-small',
        },
        outputDimensionInput: '',
        providers: [{ type: 'openai-plan', id: 'openai-plan' }],
        existingModels: [],
      })
      expect(noCompatible).toEqual({
        ok: false,
        error: 'No configured provider supports embeddings.',
      })

      const incompatible = validateEmbeddingModelInput({
        formData: {
          id: 'my-embed',
          providerId: 'openai-plan',
          model: 'text-embedding-3-small',
        },
        outputDimensionInput: '',
        providers,
        existingModels: [],
      })
      expect(incompatible).toEqual({
        ok: false,
        error: 'Selected provider does not support embeddings.',
      })
    })

    it('returns trimmed values and parsed outputDimension for valid input', () => {
      const result = validateEmbeddingModelInput({
        formData: {
          id: '  custom-embed  ',
          providerId: 'openai',
          model: '  text-embedding-3-small  ',
        },
        outputDimensionInput: ' 768 ',
        providers,
        existingModels: [],
      })
      expect(result).toEqual({
        ok: true,
        data: {
          id: 'custom-embed',
          providerId: 'openai',
          providerType: 'openai',
          model: 'text-embedding-3-small',
          outputDimension: 768,
        },
      })
    })
  })

  describe('verifyAndBuildEmbeddingModel', () => {
    it('validates input before calling getEmbedding', async () => {
      const getEmbedding = jest.fn()
      const confirmUnoptimizedDimension = jest.fn()

      await expect(
        verifyAndBuildEmbeddingModel({
          formData: {
            id: 'my-embed',
            providerId: 'openai',
            model: '   ',
          },
          outputDimensionInput: '',
          providers,
          existingModels: [],
          getEmbedding,
          confirmUnoptimizedDimension,
        }),
      ).rejects.toThrow('Model name is required.')

      await expect(
        verifyAndBuildEmbeddingModel({
          formData: {
            id: 'my-embed',
            providerId: 'openai',
            model: 'text-embedding-3-small',
          },
          outputDimensionInput: '768abc',
          providers,
          existingModels: [],
          getEmbedding,
          confirmUnoptimizedDimension,
        }),
      ).rejects.toThrow('Output dimensions must be a positive integer.')

      expect(getEmbedding).not.toHaveBeenCalled()
      expect(confirmUnoptimizedDimension).not.toHaveBeenCalled()
    })

    it('passes trimmed model and parsed outputDimension to getEmbedding and returns trimmed model', async () => {
      const getEmbedding = jest
        .fn()
        .mockResolvedValue(new Array<number>(768).fill(0.1))
      const confirmUnoptimizedDimension = jest.fn()

      const result = await verifyAndBuildEmbeddingModel({
        formData: {
          id: '  my-embed  ',
          providerId: 'openai',
          model: '  text-embedding-3-small  ',
        },
        outputDimensionInput: '768',
        providers,
        existingModels: [],
        getEmbedding,
        confirmUnoptimizedDimension,
      })

      expect(getEmbedding).toHaveBeenCalledWith(
        'openai',
        'text-embedding-3-small',
        { dimensions: 768 },
      )
      expect(confirmUnoptimizedDimension).not.toHaveBeenCalled()
      expect(result).toEqual({
        status: 'ready',
        model: {
          id: 'my-embed',
          providerId: 'openai',
          providerType: 'openai',
          model: 'text-embedding-3-small',
          dimension: 768,
          outputDimension: 768,
        },
      })
    })

    it('returns cancelled when user cancels unoptimized dimension confirmation', async () => {
      const getEmbedding = jest
        .fn()
        .mockResolvedValue(new Array<number>(123).fill(0.1))
      const confirmUnoptimizedDimension = jest.fn().mockResolvedValue(false)

      const result = await verifyAndBuildEmbeddingModel({
        formData: {
          id: 'my-embed',
          providerId: 'openai',
          model: 'custom-model',
        },
        outputDimensionInput: '',
        providers,
        existingModels: [],
        getEmbedding,
        confirmUnoptimizedDimension,
      })

      expect(confirmUnoptimizedDimension).toHaveBeenCalledWith(123)
      expect(result).toEqual({ status: 'cancelled' })
    })
  })

  describe('embeddingModelSchema and error formatting', () => {
    it('trims string fields and rejects whitespace-only values and invalid outputDimension', () => {
      const valid = embeddingModelSchema.safeParse({
        providerType: 'openai',
        providerId: ' openai ',
        id: ' embed-1 ',
        model: ' text-embedding-3-small ',
        dimension: 1536,
        outputDimension: 768,
      })
      expect(valid.success).toBe(true)
      if (valid.success) {
        expect(valid.data.providerId).toBe('openai')
        expect(valid.data.id).toBe('embed-1')
        expect(valid.data.model).toBe('text-embedding-3-small')
      }

      const invalid = embeddingModelSchema.safeParse({
        providerType: 'openai',
        providerId: 'openai',
        id: '   ',
        model: '   ',
        dimension: 1536,
        outputDimension: 0,
      })
      expect(invalid.success).toBe(false)
      if (!invalid.success) {
        expect(
          formatEmbeddingModelValidationError(invalid.error.issues),
        ).toEqual(
          [
            'Model ID is required.',
            'Model name is required.',
            'Output dimensions must be a positive integer.',
          ].join('\n'),
        )
      }

      for (const badDimension of [-5, 1.5, 0]) {
        const res = embeddingModelSchema.safeParse({
          providerType: 'openai',
          providerId: 'openai',
          id: 'embed-1',
          model: 'text-embedding-3-small',
          dimension: 1536,
          outputDimension: badDimension,
        })
        expect(res.success).toBe(false)
      }
    })
  })
})
