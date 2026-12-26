import { App, Notice } from 'obsidian'
import { useState } from 'react'

import { DEFAULT_PROVIDERS, PROVIDER_TYPES_INFO } from '../../../constants'
import { MANUAL_CONTEXT_WINDOW_PROVIDERS } from '../../../core/llm/modelCompatibility'
import SmartComposerPlugin from '../../../main'
import { ChatModel } from '../../../types/chat-model.types'
import { PromptLevel } from '../../../types/prompt-level.types'
import { ObsidianButton } from '../../common/ObsidianButton'
import { ObsidianDropdown } from '../../common/ObsidianDropdown'
import { ObsidianSetting } from '../../common/ObsidianSetting'
import { ObsidianTextInput } from '../../common/ObsidianTextInput'
import { ReactModal } from '../../common/ReactModal'
import { ContextWindowSetting } from '../sections/models/ContextWindowSetting'

import {
  buildChatModelForSave,
  stripProviderSpecificFields,
} from './modelFormHelpers'

type ChatModelFormComponentProps = {
  plugin: SmartComposerPlugin
  model: ChatModel | null // null for new model
  onClose: () => void
}

export class AddChatModelModal extends ReactModal<ChatModelFormComponentProps> {
  constructor(app: App, plugin: SmartComposerPlugin) {
    super({
      app: app,
      Component: ChatModelFormComponent,
      props: { plugin, model: null },
      options: {
        title: 'Add Custom Chat Model',
      },
    })
  }
}

export class EditChatModelModal extends ReactModal<ChatModelFormComponentProps> {
  constructor(app: App, plugin: SmartComposerPlugin, model: ChatModel) {
    super({
      app: app,
      Component: ChatModelFormComponent,
      props: { plugin, model },
      options: {
        title: `Edit Custom Chat Model: ${model.id}`,
      },
    })
  }
}

function ChatModelFormComponent({
  plugin,
  model,
  onClose,
}: ChatModelFormComponentProps) {
  const isEditMode = model !== null
  const [formData, setFormData] = useState<ChatModel>(
    model
      ? { ...model }
      : {
          providerId: DEFAULT_PROVIDERS[0].id,
          providerType: DEFAULT_PROVIDERS[0].type,
          id: '',
          model: '',
          promptLevel: PromptLevel.Default,
        },
  )
  const [contextWindow, setContextWindow] = useState(
    model && 'contextWindow' in model && model.contextWindow !== undefined
      ? String(model.contextWindow)
      : '',
  )
  const entersContextWindow = MANUAL_CONTEXT_WINDOW_PROVIDERS.includes(
    formData.providerType,
  )

  const handleSubmit = async () => {
    if (isEditMode) {
      if (!plugin.settings.chatModels.some((p) => p.id === model.id)) {
        new Notice('No model found with this ID')
        return
      }
    } else if (plugin.settings.chatModels.some((p) => p.id === formData.id)) {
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

    const result = buildChatModelForSave({
      formData: isEditMode ? { ...formData, id: model.id } : formData,
      originalModel: model,
      contextWindowInput: contextWindow,
    })
    if (!result.success) {
      new Notice(result.error)
      return
    }

    if (isEditMode) {
      await plugin.setSettings((current) => ({
        ...current,
        chatModels: current.chatModels.map((m) =>
          m.id === model.id ? result.data : m,
        ),
      }))
    } else {
      await plugin.setSettings((current) => ({
        ...current,
        chatModels: [...current.chatModels, result.data],
      }))
    }

    onClose()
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
          placeholder="my-custom-model"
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
            setFormData((prev) =>
              stripProviderSpecificFields(prev, value, provider.type),
            )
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

      {entersContextWindow && (
        <ContextWindowSetting
          value={contextWindow}
          onChange={setContextWindow}
          required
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
          text={isEditMode ? 'Save' : 'Add'}
          onClick={handleSubmit}
          cta
        />
        <ObsidianButton text="Cancel" onClick={onClose} />
      </ObsidianSetting>
    </>
  )
}
