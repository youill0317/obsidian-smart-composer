import { App } from 'obsidian'

import { SettingsProvider, useSettings } from '../../contexts/settings-context'
import SmartComposerPlugin from '../../main'
import { ObsidianSetting } from '../common/ObsidianSetting'
import { ObsidianToggle } from '../common/ObsidianToggle'
import { ReactModal } from '../common/ReactModal'
import { CliSection } from '../settings/sections/CliSection'
import { McpSection } from '../settings/sections/McpSection'

type McpSectionComponentProps = {
  app: App
  plugin: SmartComposerPlugin
}

export class McpSectionModal extends ReactModal<McpSectionComponentProps> {
  constructor(app: App, plugin: SmartComposerPlugin) {
    super({
      app: app,
      Component: McpSectionComponent,
      props: {
        app,
        plugin,
      },
    })
    this.modalEl.style.width = '720px'
  }
}

function VaultToolsToggleSection() {
  const { settings, setSettings } = useSettings()

  return (
    <div className="smtcmp-settings-section">
      <div className="smtcmp-settings-header">Built-in Vault Tools</div>
      <ObsidianSetting
        name="Enable built-in vault tools"
        desc="Opt in to let the AI list, search, read, inspect links, and propose diff-reviewed edits to Markdown notes in your vault. Every tool call requires your approval before running, and excluded RAG paths are respected."
      >
        <ObsidianToggle
          value={settings.chatOptions.enableVaultTools}
          onChange={async (value) => {
            await setSettings((current) => ({
              ...current,
              chatOptions: {
                ...current.chatOptions,
                enableVaultTools: value,
              },
            }))
          }}
        />
      </ObsidianSetting>
    </div>
  )
}

function McpSectionComponent({ app, plugin }: McpSectionComponentProps) {
  return (
    <SettingsProvider
      settings={plugin.settings}
      setSettings={(newSettings) => plugin.setSettings(newSettings)}
      addSettingsChangeListener={(listener) =>
        plugin.addSettingsChangeListener(listener)
      }
    >
      <VaultToolsToggleSection />
      <McpSection app={app} plugin={plugin} />
      <CliSection app={app} plugin={plugin} />
    </SettingsProvider>
  )
}
