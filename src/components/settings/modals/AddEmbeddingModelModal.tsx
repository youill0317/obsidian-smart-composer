import { App, Notice } from 'obsidian'
import { useRef, useState } from 'react'
import { ZodIssue } from 'zod'

import { PROVIDER_TYPES_INFO } from '../../../constants'
import { getProviderClient } from '../../../core/llm/manager'
import { supportedDimensionsForIndex } from '../../../database/schema'
import SmartComposerPlugin from '../../../main'
import {
  EmbeddingModel,
  embeddingModelSchema,
} from '../../../types/embedding-model.types'
import { LLMProvider, LLMProviderType } from '../../../types/provider.types'
import { ObsidianButton } from '../../common/ObsidianButton'
import { ObsidianDropdown } from '../../common/ObsidianDropdown'
import { ObsidianSetting } from '../../common/ObsidianSetting'
import { ObsidianTextInput } from '../../common/ObsidianTextInput'
import { ReactModal } from '../../common/ReactModal'
import { ConfirmModal } from '../../modals/ConfirmModal'

type EmbeddingModelFormData = {
  providerId: string
  providerType: LLMProviderType | ''
  id: string
  model: string
}

export type ParseOutputDimensionResult =
  | { valid: true; value: number | undefined }
  | { valid: false; error: string }

export type ValidatedEmbeddingModelInput = Omit<EmbeddingModel, 'dimension'>

export type EmbeddingModelInputValidationResult =
  | { ok: true; data: ValidatedEmbeddingModelInput }
  | { ok: false; error: string }

export function getDefaultEmbeddingProvider(
  providers: readonly LLMProvider[],
): LLMProvider | undefined {
  return providers.find(
    (provider) => PROVIDER_TYPES_INFO[provider.type].supportEmbedding,
  )
}

export function parseOutputDimension(
  value: string,
): ParseOutputDimensionResult {
  const trimmed = value.trim()
  if (trimmed.length === 0) {
    return { valid: true, value: undefined }
  }
  if (!/^\d+$/.test(trimmed)) {
    return {
      valid: false,
      error: 'Output dimensions must be a positive integer.',
    }
  }
  const parsed = Number(trimmed)
  if (!Number.isSafeInteger(parsed) || parsed <= 0) {
    return {
      valid: false,
      error: 'Output dimensions must be a positive integer.',
    }
  }
  return { valid: true, value: parsed }
}

export function formatEmbeddingModelValidationError(
  issues: readonly ZodIssue[],
): string {
  const messages = new Set<string>()
  for (const issue of issues) {
    const field = issue.path[0]
    if (field === 'id') {
      messages.add('Model ID is required.')
    } else if (field === 'providerId') {
      messages.add('Provider is required.')
    } else if (field === 'providerType') {
      messages.add('Selected provider is invalid.')
    } else if (field === 'model') {
      messages.add('Model name is required.')
    } else if (field === 'outputDimension') {
      messages.add('Output dimensions must be a positive integer.')
    } else if (field === 'dimension') {
      messages.add('Embedding model returned an invalid dimension.')
    } else {
      messages.add('Please check the embedding model fields and try again.')
    }
  }
  return Array.from(messages).join('\n')
}

export function validateEmbeddingModelInput({
  formData,
  outputDimensionInput,
  providers,
  existingModels,
}: {
  formData: Pick<EmbeddingModelFormData, 'id' | 'providerId' | 'model'>
  outputDimensionInput: string
  providers: readonly LLMProvider[]
  existingModels: readonly Pick<EmbeddingModel, 'id'>[]
}): EmbeddingModelInputValidationResult {
  const trimmedId = formData.id.trim()
  if (!trimmedId) {
    return { ok: false, error: 'Model ID is required.' }
  }

  if (existingModels.some((model) => model.id.trim() === trimmedId)) {
    return {
      ok: false,
      error: 'Model with this ID already exists. Try a different ID.',
    }
  }

  const trimmedProviderId = formData.providerId.trim()
  const provider =
    providers.find((p) => p.id === formData.providerId) ??
    (trimmedProviderId
      ? providers.find((p) => p.id === trimmedProviderId)
      : undefined)
  if (!provider) {
    if (!trimmedProviderId) {
      const hasEmbeddingProvider = providers.some(
        (p) => PROVIDER_TYPES_INFO[p.type].supportEmbedding,
      )
      return {
        ok: false,
        error: hasEmbeddingProvider
          ? 'Provider is required.'
          : 'No configured provider supports embeddings.',
      }
    }
    return { ok: false, error: 'Selected provider does not exist.' }
  }

  if (!PROVIDER_TYPES_INFO[provider.type].supportEmbedding) {
    return {
      ok: false,
      error: 'Selected provider does not support embeddings.',
    }
  }

  const trimmedModel = formData.model.trim()
  if (!trimmedModel) {
    return { ok: false, error: 'Model name is required.' }
  }

  const parsedDimension = parseOutputDimension(outputDimensionInput)
  if (!parsedDimension.valid) {
    return { ok: false, error: parsedDimension.error }
  }

  return {
    ok: true,
    data: {
      id: trimmedId,
      providerId: provider.id,
      providerType: provider.type,
      model: trimmedModel,
      outputDimension: parsedDimension.value,
    },
  }
}

export type VerifyAndBuildEmbeddingModelResult =
  | { status: 'ready'; model: EmbeddingModel }
  | { status: 'cancelled' }

export async function verifyAndBuildEmbeddingModel({
  formData,
  outputDimensionInput,
  providers,
  existingModels,
  getEmbedding,
  confirmUnoptimizedDimension,
}: {
  formData: Pick<EmbeddingModelFormData, 'id' | 'providerId' | 'model'>
  outputDimensionInput: string
  providers: readonly LLMProvider[]
  existingModels: readonly Pick<EmbeddingModel, 'id'>[]
  getEmbedding: (
    providerId: string,
    model: string,
    options?: { dimensions?: number },
  ) => Promise<number[]>
  confirmUnoptimizedDimension: (dimension: number) => Promise<boolean>
}): Promise<VerifyAndBuildEmbeddingModelResult> {
  const inputValidation = validateEmbeddingModelInput({
    formData,
    outputDimensionInput,
    providers,
    existingModels,
  })
  if (!inputValidation.ok) {
    throw new Error(inputValidation.error)
  }

  const validatedInput = inputValidation.data
  const embeddingResult = await getEmbedding(
    validatedInput.providerId,
    validatedInput.model,
    { dimensions: validatedInput.outputDimension },
  )

  if (!Array.isArray(embeddingResult) || embeddingResult.length === 0) {
    throw new Error('Embedding model returned an invalid result.')
  }

  const dimension = embeddingResult.length

  // Validate that the model respected the requested output dimension
  if (
    validatedInput.outputDimension !== undefined &&
    dimension !== validatedInput.outputDimension
  ) {
    throw new Error(
      `Requested output dimension ${validatedInput.outputDimension}, but the model returned ${dimension} dimensions. ` +
        `This model may not support custom output dimensions (Matryoshka Representation Learning). ` +
        `Leave the "Output Dimensions" field empty to use the model's default dimension.`,
    )
  }

  if (!supportedDimensionsForIndex.includes(dimension)) {
    const confirmed = await confirmUnoptimizedDimension(dimension)
    if (!confirmed) {
      return { status: 'cancelled' }
    }
  }

  const embeddingModel: EmbeddingModel = {
    ...validatedInput,
    dimension,
  }

  const validationResult = embeddingModelSchema.safeParse(embeddingModel)
  if (!validationResult.success) {
    throw new Error(
      formatEmbeddingModelValidationError(validationResult.error.issues),
    )
  }

  return { status: 'ready', model: validationResult.data }
}

type AddEmbeddingModelModalComponentProps = {
  plugin: SmartComposerPlugin
  onClose: () => void
}

export class AddEmbeddingModelModal extends ReactModal<AddEmbeddingModelModalComponentProps> {
  constructor(app: App, plugin: SmartComposerPlugin) {
    super({
      app: app,
      Component: AddEmbeddingModelModalComponent,
      props: { plugin },
      options: {
        title: 'Add Custom Embedding Model',
      },
    })
  }
}

function AddEmbeddingModelModalComponent({
  plugin,
  onClose,
}: AddEmbeddingModelModalComponentProps) {
  const defaultProvider = getDefaultEmbeddingProvider(plugin.settings.providers)
  const [formData, setFormData] = useState<EmbeddingModelFormData>({
    providerId: defaultProvider?.id ?? '',
    providerType: defaultProvider?.type ?? '',
    id: '',
    model: '',
  })
  const [outputDimensionInput, setOutputDimensionInput] = useState('')
  const [isSubmitting, setIsSubmitting] = useState(false)
  const isSubmittingRef = useRef(false)

  const handleSubmit = async () => {
    if (isSubmittingRef.current) return

    const inputValidation = validateEmbeddingModelInput({
      formData,
      outputDimensionInput,
      providers: plugin.settings.providers,
      existingModels: plugin.settings.embeddingModels,
    })
    if (!inputValidation.ok) {
      new Notice(inputValidation.error)
      return
    }

    isSubmittingRef.current = true
    setIsSubmitting(true)
    try {
      const result = await verifyAndBuildEmbeddingModel({
        formData,
        outputDimensionInput,
        providers: plugin.settings.providers,
        existingModels: plugin.settings.embeddingModels,
        getEmbedding: (providerId, model, options) => {
          const providerClient = getProviderClient({
            settings: plugin.settings,
            providerId,
          })
          return providerClient.getEmbedding(model, 'test', options)
        },
        confirmUnoptimizedDimension: (dimension) =>
          new Promise<boolean>((resolve) => {
            new ConfirmModal(plugin.app, {
              title: 'Performance Warning',
              message: `This model outputs ${dimension} dimensions, but the optimized dimensions for database indexing are: ${supportedDimensionsForIndex.join(
                ', ',
              )}.\n\nThis may result in slower search performance.\n\nDo you want to continue anyway?`,
              onConfirm: () => resolve(true),
              onCancel: () => resolve(false),
            }).open()
          }),
      })

      if (result.status === 'cancelled') {
        return
      }

      await plugin.setSettings((current) => ({
        ...current,
        embeddingModels: [...current.embeddingModels, result.model],
      }))

      onClose()
    } catch (error) {
      new Notice(
        error instanceof Error ? error.message : 'An unknown error occurred',
      )
    } finally {
      isSubmittingRef.current = false
      setIsSubmitting(false)
    }
  }

  return (
    <>
      <ObsidianSetting
        name="ID"
        desc="Choose an ID to identify this model in your settings. This is just for your reference."
        required
      >
        <ObsidianTextInput
          value={formData.id}
          placeholder="my-custom-embedding-model"
          onChange={(value: string) =>
            setFormData((prev) => ({ ...prev, id: value }))
          }
        />
      </ObsidianSetting>

      <ObsidianSetting name="Provider ID" required>
        <ObsidianDropdown
          value={formData.providerId}
          options={Object.fromEntries(
            plugin.settings.providers
              .filter(
                (provider) =>
                  PROVIDER_TYPES_INFO[provider.type].supportEmbedding,
              )
              .map((provider) => [provider.id, provider.id]),
          )}
          onChange={(value: string) => {
            const provider = plugin.settings.providers.find(
              (p) => p.id === value,
            )
            if (!provider) {
              new Notice(`Provider with ID ${value} not found`)
              return
            }
            setFormData((prev) => ({
              ...prev,
              providerId: value,
              providerType: provider.type,
            }))
          }}
        />
      </ObsidianSetting>

      <ObsidianSetting name="Model Name" required>
        <ObsidianTextInput
          value={formData.model}
          placeholder="Enter the model name"
          onChange={(value: string) =>
            setFormData((prev) => ({ ...prev, model: value }))
          }
        />
      </ObsidianSetting>

      <ObsidianSetting
        name="Output Dimensions"
        desc="Optional. Request a specific output dimension from models that support Matryoshka Representation Learning (MRL), such as OpenAI's text-embedding-3-* or Google's gemini-embedding-001. Leave empty to use the model's default dimension."
      >
        <ObsidianTextInput
          value={outputDimensionInput}
          placeholder="e.g., 768"
          onChange={(value: string) => {
            setOutputDimensionInput(value)
          }}
        />
      </ObsidianSetting>

      <ObsidianSetting>
        <ObsidianButton
          text={isSubmitting ? 'Verifying...' : 'Add'}
          onClick={handleSubmit}
          disabled={isSubmitting}
          cta
        />
        <ObsidianButton text="Cancel" onClick={onClose} />
      </ObsidianSetting>
    </>
  )
}
