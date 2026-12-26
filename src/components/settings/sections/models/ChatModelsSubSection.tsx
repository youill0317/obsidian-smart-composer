import { Settings } from 'lucide-react'
import { App, Notice } from 'obsidian'
import { ObsidianToggle } from 'src/components/common/ObsidianToggle'

import { DEFAULT_CHAT_MODELS } from '../../../../constants'
import { useSettings } from '../../../../contexts/settings-context'
import SmartComposerPlugin from '../../../../main'
import { ConfirmModal } from '../../../modals/ConfirmModal'
import { AddChatModelModal } from '../../modals/AddChatModelModal'

import {
  ChatModelSettingsModal,
  hasChatModelSettings,
} from './ChatModelSettings'
import { ModelsSubSectionTable } from './ModelsSubSectionTable'

type ChatModelsSubSectionProps = {
  app: App
  plugin: SmartComposerPlugin
}

const isEnabled = (enable: boolean | undefined | null) => enable ?? true

export function ChatModelsSubSection({
  app,
  plugin,
}: ChatModelsSubSectionProps) {
  const { settings, setSettings } = useSettings()

  const handleDeleteChatModel = async (modelId: string) => {
    if (modelId === settings.chatModelId || modelId === settings.applyModelId) {
      new Notice(
        'Cannot remove model that is currently selected as Chat Model or Apply Model',
      )
      return
    }

    const message = `Are you sure you want to delete model "${modelId}"?`
    new ConfirmModal(app, {
      title: 'Delete Chat Model',
      message: message,
      ctaText: 'Delete',
      onConfirm: async () => {
        await setSettings((current) => ({
          ...current,
          chatModels: [...current.chatModels].filter((v) => v.id !== modelId),
        }))
      },
    }).open()
  }

  const handleToggleEnableChatModel = async (
    modelId: string,
    value: boolean,
  ) => {
    if (
      !value &&
      (modelId === settings.chatModelId || modelId === settings.applyModelId)
    ) {
      new Notice(
        'Cannot disable model that is currently selected as Chat Model or Apply Model',
      )
      return false
    }

    await setSettings((current) => ({
      ...current,
      chatModels: [...current.chatModels].map((v) =>
        v.id === modelId ? { ...v, enable: value } : v,
      ),
    }))
  }

  return (
    <ModelsSubSectionTable
      title="Chat Models"
      description="Models used for chat and apply"
      onAddCustomModel={() => new AddChatModelModal(app, plugin).open()}
      colgroup={
        <colgroup>
          <col />
          <col />
          <col />
          <col width={60} />
          <col width={60} />
        </colgroup>
      }
      customColumnHeader="Enable"
      models={settings.chatModels}
      defaultModels={DEFAULT_CHAT_MODELS}
      renderCustomCell={(chatModel) => (
        <ObsidianToggle
          value={isEnabled(chatModel.enable)}
          onChange={(value) => handleToggleEnableChatModel(chatModel.id, value)}
        />
      )}
      renderExtraActions={(chatModel) =>
        hasChatModelSettings(chatModel) && (
          <button
            onClick={() => {
              new ChatModelSettingsModal(chatModel, app, plugin).open()
            }}
            className="clickable-icon"
          >
            <Settings />
          </button>
        )
      }
      onDeleteModel={handleDeleteChatModel}
    />
  )
}
