import { App, Notice } from 'obsidian'
import { useState } from 'react'

import { DEFAULT_PROVIDERS, PROVIDER_TYPES_INFO } from '../../../constants'
import { getProviderClient } from '../../../core/llm/manager'
import { getEmbeddingModelClient } from '../../../core/rag/embedding'
import { supportedDimensionsForIndex } from '../../../database/schema'
import SmartComposerPlugin from '../../../main'
import {
  EmbeddingModel,
  embeddingModelSchema,
} from '../../../types/embedding-model.types'
import { ObsidianButton } from '../../common/ObsidianButton'
import { ObsidianDropdown } from '../../common/ObsidianDropdown'
import { ObsidianSetting } from '../../common/ObsidianSetting'
import { ObsidianTextInput } from '../../common/ObsidianTextInput'
import { ReactModal } from '../../common/ReactModal'
import { ConfirmModal, confirmAsync } from '../../modals/ConfirmModal'

import { saveEditedEmbeddingModel } from './modelFormHelpers'

type EmbeddingModelFormComponentProps = {
  plugin: SmartComposerPlugin
  model: EmbeddingModel | null // null for new model
  onClose: () => void
}

export class AddEmbeddingModelModal extends ReactModal<EmbeddingModelFormComponentProps> {
  constructor(app: App, plugin: SmartComposerPlugin) {
    super({
      app: app,
      Component: EmbeddingModelFormComponent,
      props: { plugin, model: null },
      options: {
        title: 'Add Custom Embedding Model',
      },
    })
  }
}

export class EditEmbeddingModelModal extends ReactModal<EmbeddingModelFormComponentProps> {
  constructor(app: App, plugin: SmartComposerPlugin, model: EmbeddingModel) {
    super({
      app: app,
      Component: EmbeddingModelFormComponent,
      props: { plugin, model },
      options: {
        title: `Edit Custom Embedding Model: ${model.id}`,
      },
    })
  }
}

function EmbeddingModelFormComponent({
  plugin,
  model,
  onClose,
}: EmbeddingModelFormComponentProps) {
  const isEditMode = model !== null
  const [formData, setFormData] = useState<Omit<EmbeddingModel, 'dimension'>>(
    model
      ? {
          providerId: model.providerId,
          providerType: model.providerType,
          id: model.id,
          model: model.model,
          outputDimension: model.outputDimension,
        }
      : {
          providerId: DEFAULT_PROVIDERS[0].id,
          providerType: DEFAULT_PROVIDERS[0].type,
          id: '',
          model: '',
          outputDimension: undefined,
        },
  )
  const [outputDimensionInput, setOutputDimensionInput] = useState(
    model?.outputDimension !== undefined ? String(model.outputDimension) : '',
  )

  const handleSubmit = async () => {
    try {
      if (isEditMode) {
        if (!plugin.settings.embeddingModels.some((p) => p.id === model.id)) {
          throw new Error('No model found with this ID')
        }
      } else if (
        plugin.settings.embeddingModels.some((p) => p.id === formData.id)
      ) {
        throw new Error(
          'Model with this ID already exists. Try a different ID.',
        )
      }

      if (
        !plugin.settings.providers.some(
          (provider) => provider.id === formData.providerId,
        )
      ) {
        throw new Error('Provider with this ID does not exist')
      }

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
        id: isEditMode ? model.id : formData.id,
        dimension,
      }

      const validationResult = embeddingModelSchema.safeParse(embeddingModel)

      if (!validationResult.success) {
        throw new Error(
          validationResult.error.issues.map((v) => v.message).join('\n'),
        )
      }

      if (isEditMode) {
        let vectorManagerPromise: ReturnType<
          SmartComposerPlugin['getVectorManager']
        > | null = null
        const getVectorManager = () => {
          vectorManagerPromise ??= plugin.getVectorManager()
          return vectorManagerPromise
        }

        const saved = await saveEditedEmbeddingModel({
          originalModel: model,
          updatedModel: validationResult.data,
          getEmbeddingRowCount: async () => {
            const vectorManager = await getVectorManager()
            const embeddingStats = await vectorManager.getEmbeddingStats()
            const embeddingStat = embeddingStats.find(
              (v) => v.model === model.id,
            )
            return embeddingStat?.rowCount ?? 0
          },
          confirmClearVectors: (rowCount) =>
            confirmAsync(plugin.app, {
              title: 'Clear Existing Embeddings',
              message:
                `Changing the provider, model name, or dimension for "${model.id}" invalidates its existing indexed embeddings (${rowCount} chunks).\n\n` +
                `Do you want to clear the existing embeddings and save these changes?`,
              ctaText: 'Clear and Save',
            }),
          saveSettings: () =>
            plugin.setSettings((current) => ({
              ...current,
              embeddingModels: current.embeddingModels.map((m) =>
                m.id === model.id ? validationResult.data : m,
              ),
            })),
          clearVectors: async () => {
            const vectorManager = await getVectorManager()
            const embeddingModelClient = getEmbeddingModelClient({
              settings: plugin.settings,
              embeddingModelId: model.id,
            })
            await vectorManager.clearAllVectors(embeddingModelClient)
          },
        })

        if (!saved) {
          return
        }
      } else {
        await plugin.setSettings((current) => ({
          ...current,
          embeddingModels: [...current.embeddingModels, validationResult.data],
        }))
      }

      onClose()
    } catch (error) {
      new Notice(
        error instanceof Error ? error.message : 'An unknown error occurred',
      )
    }
  }

  return (
    <>
      <ObsidianSetting
        name="ID"
        desc={
          isEditMode
            ? 'Model ID cannot be changed after creation.'
            : 'Choose an ID to identify this model in your settings. This is just for your reference.'
        }
        required
      >
        <ObsidianTextInput
          value={formData.id}
          placeholder="my-custom-embedding-model"
          disabled={isEditMode}
          onChange={(value: string) => {
            if (isEditMode) return
            setFormData((prev) => ({ ...prev, id: value }))
          }}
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
            const parsed = parseInt(value, 10)
            setFormData((prev) => ({
              ...prev,
              outputDimension: isNaN(parsed) ? undefined : parsed,
            }))
          }}
        />
      </ObsidianSetting>

      <ObsidianSetting>
        <ObsidianButton
          text={isEditMode ? 'Save' : 'Add'}
          onClick={handleSubmit}
          cta
        />
        <ObsidianButton text="Cancel" onClick={onClose} />
      </ObsidianSetting>
    </>
  )
}
