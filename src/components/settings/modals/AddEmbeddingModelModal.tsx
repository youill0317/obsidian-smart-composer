import { App, Notice } from 'obsidian'
import { useState } from 'react'

import { DEFAULT_PROVIDERS } from '../../../constants'
import { getProviderClient } from '../../../core/llm/manager'
import { supportedDimensionsForIndex } from '../../../database/schema'
import SmartComposerPlugin from '../../../main'
import {
  EmbeddingModel,
  embeddingModelSchema,
} from '../../../types/embedding-model.types'
import { ObsidianSetting } from '../../common/ObsidianSetting'
import { ObsidianTextInput } from '../../common/ObsidianTextInput'
import { ReactModal } from '../../common/ReactModal'
import { ConfirmModal } from '../../modals/ConfirmModal'

import {
  CustomModelFormModal,
  validateCustomModelBase,
} from './CustomModelFormModal'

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
  const [formData, setFormData] = useState<Omit<EmbeddingModel, 'dimension'>>({
    providerId: DEFAULT_PROVIDERS[0].id,
    providerType: DEFAULT_PROVIDERS[0].type,
    id: '',
    model: '',
    outputDimension: undefined,
  })
  const [outputDimensionInput, setOutputDimensionInput] = useState('')

  const handleSubmit = async () => {
    try {
      const providerClient = getProviderClient({
        settings: plugin.settings,
        providerId: formData.providerId,
      })

      const embeddingResult = await providerClient.getEmbedding(
        formData.model,
        'test',
        { dimensions: formData.outputDimension },
      )

      if (!Array.isArray(embeddingResult) || embeddingResult.length === 0) {
        throw new Error('Embedding model returned an invalid result')
      }

      const dimension = embeddingResult.length

      // Validate that the model respected the requested output dimension
      if (
        formData.outputDimension !== undefined &&
        dimension !== formData.outputDimension
      ) {
        throw new Error(
          `Requested output dimension ${formData.outputDimension}, but the model returned ${dimension} dimensions. ` +
            `This model may not support custom output dimensions (Matryoshka Representation Learning). ` +
            `Leave the "Output Dimensions" field empty to use the model's default dimension.`,
        )
      }

      if (!supportedDimensionsForIndex.includes(dimension)) {
        const confirmed = await new Promise<boolean>((resolve) => {
          new ConfirmModal(plugin.app, {
            title: 'Performance Warning',
            message: `This model outputs ${dimension} dimensions, but the optimized dimensions for database indexing are: ${supportedDimensionsForIndex.join(
              ', ',
            )}.\n\nThis may result in slower search performance.\n\nDo you want to continue anyway?`,
            onConfirm: () => resolve(true),
            onCancel: () => resolve(false),
          }).open()
        })

        if (!confirmed) {
          return
        }
      }

      const embeddingModel: EmbeddingModel = {
        ...formData,
        dimension,
      }

      const validationResult = embeddingModelSchema.safeParse(embeddingModel)

      if (!validationResult.success) {
        throw new Error(
          validationResult.error.issues.map((v) => v.message).join('\n'),
        )
      }

      const saveTimeValidationError = validateCustomModelBase({
        id: embeddingModel.id,
        providerId: embeddingModel.providerId,
        existingModels: plugin.settings.embeddingModels,
        providers: plugin.settings.providers,
      })
      if (saveTimeValidationError) {
        throw new Error(saveTimeValidationError)
      }

      await plugin.setSettings((current) => ({
        ...current,
        embeddingModels: [...current.embeddingModels, embeddingModel],
      }))

      onClose()
    } catch (error) {
      new Notice(
        error instanceof Error ? error.message : 'An unknown error occurred',
      )
    }
  }

  return (
    <CustomModelFormModal
      id={formData.id}
      idPlaceholder="my-custom-embedding-model"
      onIdChange={(value: string) =>
        setFormData((prev) => ({ ...prev, id: value }))
      }
      providerId={formData.providerId}
      getProviders={() => plugin.settings.providers}
      providerCapability="supportEmbedding"
      onProviderChange={(provider) =>
        setFormData((prev) => ({
          ...prev,
          providerId: provider.id,
          providerType: provider.type,
        }))
      }
      model={formData.model}
      onModelChange={(value: string) =>
        setFormData((prev) => ({ ...prev, model: value }))
      }
      getExistingModels={() => plugin.settings.embeddingModels}
      onSubmit={handleSubmit}
      onClose={onClose}
    >
      <ObsidianSetting
        name="Output Dimensions"
        desc="Optional. Request a specific output dimension from models that support Matryoshka Representation Learning (MRL), such as OpenAI's text-embedding-3-* or Google's gemini-embedding-001. Leave empty to use the model's default dimension."
      >
        <ObsidianTextInput
          value={outputDimensionInput}
          placeholder="e.g., 768"
          onChange={(value: string) => {
            setOutputDimensionInput(value)
            const parsed = parseInt(value, 10)
            setFormData((prev) => ({
              ...prev,
              outputDimension: isNaN(parsed) ? undefined : parsed,
            }))
          }}
        />
      </ObsidianSetting>
    </CustomModelFormModal>
  )
}
