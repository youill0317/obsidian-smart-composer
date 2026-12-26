import { Pencil, Settings, Trash2 } from 'lucide-react'
import { App, Notice } from 'obsidian'
import { ObsidianButton } from 'src/components/common/ObsidianButton'
import { ObsidianToggle } from 'src/components/common/ObsidianToggle'

import { DEFAULT_CHAT_MODELS } from '../../../../constants'
import { useSettings } from '../../../../contexts/settings-context'
import SmartComposerPlugin from '../../../../main'
import { ConfirmModal } from '../../../modals/ConfirmModal'
import {
  AddChatModelModal,
  EditChatModelModal,
} from '../../modals/AddChatModelModal'

import {
  ChatModelSettingsModal,
  hasChatModelSettings,
} from './ChatModelSettings'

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
    <div>
      <div className="smtcmp-settings-sub-header">Chat Models</div>
      <div className="smtcmp-settings-desc-container">
        <div className="smtcmp-settings-desc">
          Models used for chat and apply
        </div>
        <ObsidianButton
          text="Add custom model"
          onClick={() => new AddChatModelModal(app, plugin).open()}
        />
      </div>

      <div className="smtcmp-settings-table-container">
        <table className="smtcmp-settings-table">
          <colgroup>
            <col />
            <col />
            <col />
            <col width={60} />
            <col width={96} />
          </colgroup>
          <thead>
            <tr>
              <th>ID</th>
              <th>Provider ID</th>
              <th>Model</th>
              <th>Enable</th>
              <th>Actions</th>
            </tr>
          </thead>
          <tbody>
            {settings.chatModels.map((chatModel) => (
              <tr key={chatModel.id}>
                <td>{chatModel.id}</td>
                <td>{chatModel.providerId}</td>
                <td>{chatModel.model}</td>
                <td>
                  <ObsidianToggle
                    value={isEnabled(chatModel.enable)}
                    onChange={(value) =>
                      handleToggleEnableChatModel(chatModel.id, value)
                    }
                  />
                </td>
                <td>
                  <div className="smtcmp-settings-actions">
                    {hasChatModelSettings(chatModel) && (
                      <button
                        onClick={() => {
                          new ChatModelSettingsModal(
                            chatModel,
                            app,
                            plugin,
                          ).open()
                        }}
                        className="clickable-icon"
                      >
                        <Settings />
                      </button>
                    )}
                    {!DEFAULT_CHAT_MODELS.some(
                      (v) => v.id === chatModel.id,
                    ) && (
                      <>
                        <button
                          onClick={() =>
                            new EditChatModelModal(
                              app,
                              plugin,
                              chatModel,
                            ).open()
                          }
                          className="clickable-icon"
                          aria-label={`Edit ${chatModel.id}`}
                        >
                          <Pencil />
                        </button>
                        <button
                          onClick={() => handleDeleteChatModel(chatModel.id)}
                          className="clickable-icon"
                          aria-label={`Delete ${chatModel.id}`}
                        >
                          <Trash2 />
                        </button>
                      </>
                    )}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}
