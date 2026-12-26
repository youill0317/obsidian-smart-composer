import {
  RECOMMENDED_MODELS_FOR_APPLY,
  RECOMMENDED_MODELS_FOR_CHAT,
} from '../../../constants'
import { useSettings } from '../../../contexts/settings-context'
import { ObsidianDropdown } from '../../common/ObsidianDropdown'
import { ObsidianSetting } from '../../common/ObsidianSetting'
import { ObsidianTextArea } from '../../common/ObsidianTextArea'
import { ObsidianTextInput } from '../../common/ObsidianTextInput'
import { ObsidianToggle } from '../../common/ObsidianToggle'

export function ChatSection() {
  const { settings, setSettings } = useSettings()

  return (
    <div className="smtcmp-settings-section">
      <div className="smtcmp-settings-header">Chat</div>

      <ObsidianSetting
        name="Chat model"
        desc="Choose the model you want to use for chat."
      >
        <ObsidianDropdown
          value={settings.chatModelId}
          options={Object.fromEntries(
            settings.chatModels
              .filter(({ enable }) => enable ?? true)
              .map((chatModel) => [
                chatModel.id,
                `${chatModel.id}${RECOMMENDED_MODELS_FOR_CHAT.includes(chatModel.id) ? ' (Recommended)' : ''}`,
              ]),
          )}
          onChange={async (value) => {
            await setSettings((current) => ({
              ...current,
              chatModelId: value,
            }))
          }}
        />
      </ObsidianSetting>

      <ObsidianSetting
        name="Apply model"
        desc="Choose the model you want to use for apply feature."
      >
        <ObsidianDropdown
          value={settings.applyModelId}
          options={Object.fromEntries(
            settings.chatModels
              .filter(({ enable }) => enable ?? true)
              .map((chatModel) => [
                chatModel.id,
                `${chatModel.id}${RECOMMENDED_MODELS_FOR_APPLY.includes(chatModel.id) ? ' (Recommended)' : ''}`,
              ]),
          )}
          onChange={async (value) => {
            await setSettings((current) => ({
              ...current,
              applyModelId: value,
            }))
          }}
        />
      </ObsidianSetting>

      <ObsidianSetting
        name="System prompt"
        desc="This prompt will be added to the beginning of every chat."
        className="smtcmp-settings-textarea-header"
      />

      <ObsidianSetting className="smtcmp-settings-textarea">
        <ObsidianTextArea
          value={settings.systemPrompt}
          onChange={async (value: string) => {
            await setSettings((current) => ({
              ...current,
              systemPrompt: value,
            }))
          }}
        />
      </ObsidianSetting>

      <ObsidianSetting
        name="System prompts folder"
        desc="Vault folder containing reusable Markdown system prompt presets."
      >
        <ObsidianTextInput
          value={settings.chatOptions.systemPromptsFolder}
          placeholder="e.g. Prompts/System"
          onChange={async (value) => {
            await setSettings((current) => ({
              ...current,
              chatOptions: {
                ...current.chatOptions,
                systemPromptsFolder: value.trim(),
              },
            }))
          }}
        />
      </ObsidianSetting>

      <ObsidianSetting
        name="Use vault AGENTS.md"
        desc="Automatically load instructions from AGENTS.md at the vault root for chats using the default system prompt."
      >
        <ObsidianToggle
          value={settings.chatOptions.useVaultAgentsFile}
          onChange={async (value) => {
            await setSettings((current) => ({
              ...current,
              chatOptions: {
                ...current.chatOptions,
                useVaultAgentsFile: value,
              },
            }))
          }}
        />
      </ObsidianSetting>

      <ObsidianSetting
        name="Include current file"
        desc="Automatically include the content of your current file in chats."
      >
        <ObsidianToggle
          value={settings.chatOptions.includeCurrentFileContent}
          onChange={async (value) => {
            await setSettings((current) => ({
              ...current,
              chatOptions: {
                ...current.chatOptions,
                includeCurrentFileContent: value,
              },
            }))
          }}
        />
      </ObsidianSetting>

      <ObsidianSetting
        name="Enable tools"
        desc="Allow the AI to use MCP and CLI tools."
      >
        <ObsidianToggle
          value={settings.chatOptions.enableTools}
          onChange={async (value) => {
            await setSettings((current) => ({
              ...current,
              chatOptions: {
                ...current.chatOptions,
                enableTools: value,
              },
            }))
          }}
        />
      </ObsidianSetting>

      <ObsidianSetting
        name="Max auto tool requests"
        desc="Maximum number of consecutive tool calls that can be made automatically without user confirmation. Higher values can significantly increase costs as each tool call consumes additional tokens."
      >
        <ObsidianTextInput
          value={settings.chatOptions.maxAutoIterations.toString()}
          onChange={async (value) => {
            const parsedValue = parseInt(value)
            if (isNaN(parsedValue) || parsedValue < 1) {
              return
            }
            await setSettings((current) => ({
              ...current,
              chatOptions: {
                ...current.chatOptions,
                maxAutoIterations: parsedValue,
              },
            }))
          }}
        />
      </ObsidianSetting>

      <ObsidianSetting
        name="Export folder"
        desc="Vault folder for exported Markdown chat notes. Leave empty to save in the vault root."
      >
        <ObsidianTextInput
          value={settings.chatOptions.exportFolder}
          placeholder="e.g. Chats"
          onChange={async (value) => {
            await setSettings((current) => ({
              ...current,
              chatOptions: {
                ...current.chatOptions,
                exportFolder: value.trim(),
              },
            }))
          }}
        />
      </ObsidianSetting>

      <ObsidianSetting
        name="Include thinking blocks in export"
        desc="Include thinking blocks as collapsed callouts in exported Markdown notes."
      >
        <ObsidianToggle
          value={settings.chatOptions.includeThinkingInExport}
          onChange={async (value) => {
            await setSettings((current) => ({
              ...current,
              chatOptions: {
                ...current.chatOptions,
                includeThinkingInExport: value,
              },
            }))
          }}
        />
      </ObsidianSetting>
    </div>
  )
}
