import { Notice } from 'obsidian'
import { useState } from 'react'

import {
  RECOMMENDED_MODELS_FOR_APPLY,
  RECOMMENDED_MODELS_FOR_CHAT,
} from '../../../constants'
import { useSettings } from '../../../contexts/settings-context'
import { testWebSearchConnection } from '../../../core/tools/webSearchTool'
import { WebSearchProvider } from '../../../settings/schema/setting.types'
import { ObsidianButton } from '../../common/ObsidianButton'
import { ObsidianDropdown } from '../../common/ObsidianDropdown'
import { ObsidianSetting } from '../../common/ObsidianSetting'
import { ObsidianTextArea } from '../../common/ObsidianTextArea'
import { ObsidianTextInput } from '../../common/ObsidianTextInput'
import { ObsidianToggle } from '../../common/ObsidianToggle'

const WEB_SEARCH_PROVIDER_OPTIONS: Record<WebSearchProvider, string> = {
  tavily: 'Tavily',
  exa: 'Exa',
  brave: 'Brave Search',
  perplexity: 'Perplexity Sonar',
}

export function ChatSection() {
  const { settings, setSettings } = useSettings()
  const [isTestingWebSearch, setIsTestingWebSearch] = useState(false)

  const handleTestWebSearch = async () => {
    if (!settings.webSearch.apiKey.trim()) {
      new Notice('Enter a web search API key before testing the connection.')
      return
    }
    setIsTestingWebSearch(true)
    try {
      const result = await testWebSearchConnection(settings.webSearch)
      if (result.ok) {
        new Notice(
          `Web search connection succeeded (${WEB_SEARCH_PROVIDER_OPTIONS[settings.webSearch.provider]}).`,
        )
      } else {
        new Notice(`Web search connection failed: ${result.error}`)
      }
    } finally {
      setIsTestingWebSearch(false)
    }
  }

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
        desc="Allow the AI to use MCP, CLI, and web search tools."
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

      <ObsidianSetting
        name="Web search"
        desc="Configure a BYOK web search provider for desktop and mobile chats."
        heading
      />

      <ObsidianSetting
        name="Web search provider"
        desc="Choose the search API used when web search is enabled in chat."
      >
        <ObsidianDropdown
          value={settings.webSearch.provider}
          options={WEB_SEARCH_PROVIDER_OPTIONS}
          onChange={async (value) => {
            await setSettings((current) => ({
              ...current,
              webSearch: {
                ...current.webSearch,
                provider: value as WebSearchProvider,
              },
            }))
          }}
        />
      </ObsidianSetting>

      <ObsidianSetting
        name="Web search API key"
        desc="API key for the selected web search provider."
      >
        <ObsidianTextInput
          type="password"
          value={settings.webSearch.apiKey}
          placeholder="Paste your search API key"
          onChange={async (value) => {
            await setSettings((current) => ({
              ...current,
              webSearch: {
                ...current.webSearch,
                apiKey: value.trim(),
              },
            }))
          }}
        />
        <ObsidianButton
          text={isTestingWebSearch ? 'Testing...' : 'Test'}
          disabled={isTestingWebSearch || !settings.webSearch.apiKey.trim()}
          onClick={() => {
            void handleTestWebSearch()
          }}
        />
      </ObsidianSetting>

      <ObsidianSetting
        name="Max web search results"
        desc="Maximum number of web results returned per search (1–10)."
      >
        <ObsidianTextInput
          type="number"
          value={settings.webSearch.maxResults.toString()}
          onChange={async (value) => {
            const parsedValue = parseInt(value, 10)
            if (isNaN(parsedValue) || parsedValue < 1 || parsedValue > 10) {
              return
            }
            await setSettings((current) => ({
              ...current,
              webSearch: {
                ...current.webSearch,
                maxResults: parsedValue,
              },
            }))
          }}
        />
      </ObsidianSetting>

      <ObsidianSetting
        name="Enable web search by default"
        desc="Start new chats with web search toggled on when tools are enabled and an API key is configured."
      >
        <ObsidianToggle
          value={settings.webSearch.defaultEnabled}
          onChange={async (value) => {
            await setSettings((current) => ({
              ...current,
              webSearch: {
                ...current.webSearch,
                defaultEnabled: value,
              },
            }))
          }}
        />
      </ObsidianSetting>
    </div>
  )
}
