import { App, Notice } from 'obsidian'
import { useEffect, useMemo, useRef, useState } from 'react'

import { DEFAULT_PROVIDERS, PROVIDER_TYPES_INFO } from '../../../constants'
import { ProviderModelInfo, supportsListModels } from '../../../core/llm/base'
import { getProviderClient } from '../../../core/llm/manager'
import { MANUAL_CONTEXT_WINDOW_PROVIDERS } from '../../../core/llm/modelCompatibility'
import SmartComposerPlugin from '../../../main'
import { ChatModel, chatModelSchema } from '../../../types/chat-model.types'
import { PromptLevel } from '../../../types/prompt-level.types'
import { ObsidianButton } from '../../common/ObsidianButton'
import { ObsidianDropdown } from '../../common/ObsidianDropdown'
import { ObsidianSetting } from '../../common/ObsidianSetting'
import { ObsidianTextInput } from '../../common/ObsidianTextInput'
import { ReactModal } from '../../common/ReactModal'
import {
  ContextWindowSetting,
  parseContextWindow,
} from '../sections/models/ContextWindowSetting'

type AddChatModelModalComponentProps = {
  plugin: SmartComposerPlugin
  onClose: () => void
}

export class AddChatModelModal extends ReactModal<AddChatModelModalComponentProps> {
  constructor(app: App, plugin: SmartComposerPlugin) {
    super({
      app: app,
      Component: AddChatModelModalComponent,
      props: { plugin },
      options: {
        title: 'Add Custom Chat Model',
      },
    })
  }
}

export function AddChatModelModalComponent({
  plugin,
  onClose,
}: AddChatModelModalComponentProps) {
  const [formData, setFormData] = useState<ChatModel>({
    providerId: DEFAULT_PROVIDERS[0].id,
    providerType: DEFAULT_PROVIDERS[0].type,
    id: '',
    model: '',
    promptLevel: PromptLevel.Default,
  })
  const [contextWindow, setContextWindow] = useState('')
  const [hasDiscoveredContextWindow, setHasDiscoveredContextWindow] =
    useState(false)
  const [discoveredModels, setDiscoveredModels] = useState<ProviderModelInfo[]>(
    [],
  )
  const [selectedDiscoveredModel, setSelectedDiscoveredModel] = useState('')
  const [modelFilter, setModelFilter] = useState('')
  const [isFetchingModels, setIsFetchingModels] = useState(false)
  const [isLoadingContextWindow, setIsLoadingContextWindow] = useState(false)

  const isMountedRef = useRef(true)
  const fetchRequestIdRef = useRef(0)
  const contextLookupRequestIdRef = useRef(0)
  const contextWindowDirtyRef = useRef(false)
  const lastSuggestedIdRef = useRef('')

  useEffect(() => {
    isMountedRef.current = true
    return () => {
      isMountedRef.current = false
    }
  }, [])

  const entersContextWindow = MANUAL_CONTEXT_WINDOW_PROVIDERS.includes(
    formData.providerType,
  )
  const showContextWindow =
    entersContextWindow || hasDiscoveredContextWindow || isLoadingContextWindow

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
      options[model.id] =
        model.contextWindow !== undefined
          ? `${model.id} (${model.contextWindow.toLocaleString()} ctx)`
          : model.id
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
      contextLookupRequestIdRef.current += 1
      contextWindowDirtyRef.current = false
      setIsLoadingContextWindow(false)
      setContextWindow('')
      setHasDiscoveredContextWindow(false)
      return
    }

    const selectedModel = discoveredModels.find((m) => m.id === modelId)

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

    const lookupId = ++contextLookupRequestIdRef.current
    contextWindowDirtyRef.current = false

    if (selectedModel?.contextWindow !== undefined) {
      setIsLoadingContextWindow(false)
      setContextWindow(String(selectedModel.contextWindow))
      setHasDiscoveredContextWindow(true)
      return
    }

    setContextWindow('')
    setHasDiscoveredContextWindow(false)

    if (!providerClient) {
      setIsLoadingContextWindow(false)
      return
    }

    setIsLoadingContextWindow(true)
    void providerClient
      .getContextWindow(modelId)
      .then((lookedUpWindow) => {
        if (
          lookupId !== contextLookupRequestIdRef.current ||
          !isMountedRef.current ||
          contextWindowDirtyRef.current
        ) {
          return
        }
        if (typeof lookedUpWindow === 'number' && lookedUpWindow > 0) {
          setContextWindow(String(lookedUpWindow))
          if (!entersContextWindow) {
            setHasDiscoveredContextWindow(true)
          }
        }
      })
      .catch(() => {
        // Ignore lookup errors so the user can still enter context window manually
      })
      .finally(() => {
        if (
          lookupId === contextLookupRequestIdRef.current &&
          isMountedRef.current
        ) {
          setIsLoadingContextWindow(false)
        }
      })
  }

  const handleSubmit = async () => {
    if (isLoadingContextWindow) {
      return
    }
    if (plugin.settings.chatModels.some((p) => p.id === formData.id)) {
      new Notice('Model with this ID already exists. Try a different ID.')
      return
    }

    if (
      !plugin.settings.providers.some(
        (provider) => provider.id === formData.providerId,
      )
    ) {
      new Notice('Provider with this ID does not exist')
      return
    }

    const parsedContextWindow = parseContextWindow(contextWindow)
    if (
      (entersContextWindow && !parsedContextWindow) ||
      (!entersContextWindow &&
        contextWindow.trim() !== '' &&
        !parsedContextWindow)
    ) {
      new Notice('Context window must be a positive integer')
      return
    }

    const validationResult = chatModelSchema.safeParse(
      parsedContextWindow !== undefined
        ? { ...formData, contextWindow: parsedContextWindow }
        : formData,
    )
    if (!validationResult.success) {
      new Notice(validationResult.error.issues.map((v) => v.message).join('\n'))
      return
    }

    await plugin.setSettings((current) => ({
      ...current,
      chatModels: [...current.chatModels, validationResult.data],
    }))

    onClose()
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
          placeholder="my-custom-model"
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
                (provider) => PROVIDER_TYPES_INFO[provider.type].supportChat,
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
            contextLookupRequestIdRef.current += 1
            contextWindowDirtyRef.current = false
            setIsFetchingModels(false)
            setIsLoadingContextWindow(false)
            setDiscoveredModels([])
            setSelectedDiscoveredModel('')
            setModelFilter('')
            setHasDiscoveredContextWindow(false)
            if (
              !MANUAL_CONTEXT_WINDOW_PROVIDERS.includes(provider.type) ||
              hasDiscoveredContextWindow
            ) {
              setContextWindow('')
            }
            // Cast required because we're changing the discriminant field
            setFormData(
              (prev) =>
                ({
                  ...prev,
                  providerId: value,
                  providerType: provider.type,
                }) as ChatModel,
            )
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
          onChange={(value: string) => {
            contextLookupRequestIdRef.current += 1
            setIsLoadingContextWindow(false)
            setSelectedDiscoveredModel('')
            if (!contextWindowDirtyRef.current || !entersContextWindow) {
              setContextWindow('')
              setHasDiscoveredContextWindow(false)
              contextWindowDirtyRef.current = false
            }
            setFormData((prev) => ({ ...prev, model: value }))
          }}
        />
      </ObsidianSetting>

      {showContextWindow && (
        <ContextWindowSetting
          value={contextWindow}
          onChange={(value: string) => {
            contextWindowDirtyRef.current = true
            setContextWindow(value)
          }}
          required={entersContextWindow}
          isLoading={isLoadingContextWindow}
        />
      )}

      <ObsidianSetting
        name="Prompt Level"
        desc={`Choose how complex the system prompt should be. Select "simple" for small models that ignore user questions and just repeat back instructions.`}
        required
      >
        <ObsidianDropdown
          value={(formData.promptLevel ?? PromptLevel.Default).toString()}
          options={{
            [PromptLevel.Default]: 'default',
            [PromptLevel.Simple]: 'simple',
          }}
          onChange={(value: string) =>
            setFormData((prev) => ({
              ...prev,
              promptLevel: Number(value) as PromptLevel,
            }))
          }
        />
      </ObsidianSetting>

      <ObsidianSetting>
        <ObsidianButton
          text="Add"
          onClick={handleSubmit}
          disabled={isLoadingContextWindow}
          cta
        />
        <ObsidianButton text="Cancel" onClick={onClose} />
      </ObsidianSetting>
    </>
  )
}
