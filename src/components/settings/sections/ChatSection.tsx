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

const INPUT_DEBOUNCE_MS = 300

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
          debounceMs={INPUT_DEBOUNCE_MS}
          onChange={async (value: string) => {
            await setSettings((current) => ({
              ...current,
              systemPrompt: value,
            }))
          }}
        />
      </ObsidianSetting>

      <ObsidianSetting
        name="Send shortcut"
        desc="Choose which key combination sends a chat message. The other inserts a newline."
      >
        <ObsidianDropdown
          value={settings.chatOptions.sendShortcut}
          options={{
            enter: 'Enter',
            'shift-enter': 'Shift + Enter',
          }}
          onChange={async (value) => {
            if (value !== 'enter' && value !== 'shift-enter') return
            await setSettings((current) => ({
              ...current,
              chatOptions: {
                ...current.chatOptions,
                sendShortcut: value,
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
          debounceMs={INPUT_DEBOUNCE_MS}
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
          debounceMs={INPUT_DEBOUNCE_MS}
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

      <ObsidianSetting
        name="Auto-compact conversation history"
        desc="When a conversation reaches the context limit on providers without built-in compaction, automatically send a separate bounded summarization request to the currently selected chat model instead of dropping older turns. This may resend previously attached vault context from active turns to the selected provider and incurs an extra request. Manual /compact is always available separately."
      >
        <ObsidianToggle
          value={settings.chatOptions.enableAutoCompaction}
          onChange={async (value) => {
            await setSettings((current) => ({
              ...current,
              chatOptions: {
                ...current.chatOptions,
                enableAutoCompaction: value,
              },
            }))
          }}
        />
      </ObsidianSetting>
    </div>
  )
}
