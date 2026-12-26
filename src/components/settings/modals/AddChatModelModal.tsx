import { App, Notice } from 'obsidian'
import { useState } from 'react'

import { DEFAULT_PROVIDERS } from '../../../constants'
import { MANUAL_CONTEXT_WINDOW_PROVIDERS } from '../../../core/llm/modelCompatibility'
import SmartComposerPlugin from '../../../main'
import { ChatModel, chatModelSchema } from '../../../types/chat-model.types'
import { PromptLevel } from '../../../types/prompt-level.types'
import { ObsidianDropdown } from '../../common/ObsidianDropdown'
import { ObsidianSetting } from '../../common/ObsidianSetting'
import { ReactModal } from '../../common/ReactModal'
import {
  ContextWindowSetting,
  parseContextWindow,
} from '../sections/models/ContextWindowSetting'

import { CustomModelFormModal } from './CustomModelFormModal'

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

function AddChatModelModalComponent({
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
  const entersContextWindow = MANUAL_CONTEXT_WINDOW_PROVIDERS.includes(
    formData.providerType,
  )

  const handleSubmit = async () => {
    const parsedContextWindow = parseContextWindow(contextWindow)
    if (entersContextWindow && !parsedContextWindow) {
      new Notice('Context window must be a positive integer')
      return
    }

    const validationResult = chatModelSchema.safeParse(
      entersContextWindow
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
    <CustomModelFormModal
      id={formData.id}
      idPlaceholder="my-custom-model"
      onIdChange={(value: string) =>
        setFormData((prev) => ({ ...prev, id: value }))
      }
      providerId={formData.providerId}
      getProviders={() => plugin.settings.providers}
      providerCapability="supportChat"
      onProviderChange={(provider) =>
        // Cast required because we're changing the discriminant field
        setFormData(
          (prev) =>
            ({
              ...prev,
              providerId: provider.id,
              providerType: provider.type,
            }) as ChatModel,
        )
      }
      model={formData.model}
      onModelChange={(value: string) =>
        setFormData((prev) => ({ ...prev, model: value }))
      }
      getExistingModels={() => plugin.settings.chatModels}
      onSubmit={handleSubmit}
      onClose={onClose}
    >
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
    </CustomModelFormModal>
  )
}
