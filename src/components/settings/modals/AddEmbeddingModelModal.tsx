import { App, Notice } from 'obsidian'
import { useEffect, useMemo, useRef, useState } from 'react'

import { DEFAULT_PROVIDERS, PROVIDER_TYPES_INFO } from '../../../constants'
import { ProviderModelInfo, supportsListModels } from '../../../core/llm/base'
import { getProviderClient } from '../../../core/llm/manager'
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
import { ConfirmModal } from '../../modals/ConfirmModal'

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

export function AddEmbeddingModelModalComponent({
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
  const [discoveredModels, setDiscoveredModels] = useState<ProviderModelInfo[]>(
    [],
  )
  const [selectedDiscoveredModel, setSelectedDiscoveredModel] = useState('')
  const [modelFilter, setModelFilter] = useState('')
  const [isFetchingModels, setIsFetchingModels] = useState(false)

  const isMountedRef = useRef(true)
  const fetchRequestIdRef = useRef(0)
  const lastSuggestedIdRef = useRef('')

  useEffect(() => {
    isMountedRef.current = true
    return () => {
      isMountedRef.current = false
    }
  }, [])

  const providerClient = useMemo(() => {
    try {
      return getProviderClient({
        settings: plugin.settings,
        providerId: formData.providerId,
      })
    } catch {
      return null
    }
  }, [plugin.settings, formData.providerId])

  const supportsModelDiscovery = supportsListModels(providerClient)

  const discoveredModelOptions = useMemo(() => {
    const sortedModels = [...discoveredModels].sort(
      (a, b) =>
        a.id.localeCompare(b.id, undefined, { sensitivity: 'base' }) ||
        a.id.localeCompare(b.id),
    )
    const normalizedFilter = modelFilter.trim().toLowerCase()
    const filteredModels = normalizedFilter
      ? sortedModels.filter((model) =>
          model.id.toLowerCase().includes(normalizedFilter),
        )
      : sortedModels

    const options: Record<string, string> = {
      '':
        filteredModels.length === 0
          ? 'No matching models'
          : 'Select a discovered model...',
    }
    for (const model of filteredModels) {
      options[model.id] = model.id
    }
    return options
  }, [discoveredModels, modelFilter])

  const handleFetchModels = async () => {
    if (!supportsListModels(providerClient) || isFetchingModels) {
      return
    }

    const requestId = ++fetchRequestIdRef.current
    setIsFetchingModels(true)
    setModelFilter('')

    try {
      const models = await providerClient.listModels()
      if (requestId !== fetchRequestIdRef.current || !isMountedRef.current) {
        return
      }

      setDiscoveredModels(models)
      setSelectedDiscoveredModel('')
      setModelFilter('')

      if (models.length === 0) {
        new Notice(
          'No models found from this provider. You can still enter the model name manually.',
        )
      } else {
        new Notice(
          `Found ${models.length} model${models.length === 1 ? '' : 's'}.`,
        )
      }
    } catch (error) {
      if (requestId !== fetchRequestIdRef.current || !isMountedRef.current) {
        return
      }

      setDiscoveredModels([])
      setSelectedDiscoveredModel('')
      setModelFilter('')
      new Notice(
        error instanceof Error ? error.message : 'Failed to fetch models.',
      )
    } finally {
      if (requestId === fetchRequestIdRef.current && isMountedRef.current) {
        setIsFetchingModels(false)
      }
    }
  }

  const handleSelectDiscoveredModel = (modelId: string) => {
    setSelectedDiscoveredModel(modelId)
    if (!modelId) {
      return
    }

    setFormData((prev) => {
      const shouldSuggestId =
        prev.id.trim() === '' || prev.id === lastSuggestedIdRef.current
      if (shouldSuggestId) {
        lastSuggestedIdRef.current = modelId
      }
      return {
        ...prev,
        model: modelId,
        id: shouldSuggestId ? modelId : prev.id,
      }
    })
  }

  const handleSubmit = async () => {
    try {
      if (plugin.settings.embeddingModels.some((p) => p.id === formData.id)) {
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
        dimension,
      }

      const validationResult = embeddingModelSchema.safeParse(embeddingModel)

      if (!validationResult.success) {
        throw new Error(
          validationResult.error.issues.map((v) => v.message).join('\n'),
        )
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
            fetchRequestIdRef.current += 1
            setIsFetchingModels(false)
            setDiscoveredModels([])
            setSelectedDiscoveredModel('')
            setModelFilter('')
            setFormData((prev) => ({
              ...prev,
              providerId: value,
              providerType: provider.type,
            }))
          }}
        />
        {supportsModelDiscovery && (
          <ObsidianButton
            text={isFetchingModels ? 'Fetching...' : 'Fetch models'}
            disabled={isFetchingModels}
            onClick={handleFetchModels}
          />
        )}
      </ObsidianSetting>

      {supportsModelDiscovery && discoveredModels.length > 0 && (
        <ObsidianSetting
          name="Discovered Models"
          desc="Select a model to fill the fields below, or edit them manually."
        >
          <ObsidianTextInput
            value={modelFilter}
            placeholder="Filter models..."
            onChange={setModelFilter}
          />
          <ObsidianDropdown
            value={
              selectedDiscoveredModel &&
              selectedDiscoveredModel in discoveredModelOptions
                ? selectedDiscoveredModel
                : ''
            }
            options={discoveredModelOptions}
            onChange={handleSelectDiscoveredModel}
          />
        </ObsidianSetting>
      )}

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
        <ObsidianButton text="Add" onClick={handleSubmit} cta />
        <ObsidianButton text="Cancel" onClick={onClose} />
      </ObsidianSetting>
    </>
  )
}
