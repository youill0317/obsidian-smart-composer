import { App, Notice, apiVersion } from 'obsidian'

import { useSettings } from '../../../contexts/settings-context'
import SmartComposerPlugin from '../../../main'
import { smartComposerSettingsSchema } from '../../../settings/schema/setting.types'
import {
  buildDiagnosticsReport,
  diagnosticsBuffer,
  exportDiagnosticsFile,
} from '../../../utils/diagnostics/diagnostics'
import { ObsidianButton } from '../../common/ObsidianButton'
import { ObsidianSetting } from '../../common/ObsidianSetting'
import { ConfirmModal } from '../../modals/ConfirmModal'

type EtcSectionProps = {
  app: App
  plugin: SmartComposerPlugin
}

export function EtcSection({ app, plugin }: EtcSectionProps) {
  const { settings, setSettings } = useSettings()

  const buildReport = () =>
    buildDiagnosticsReport({
      pluginVersion: plugin.manifest.version,
      obsidianVersion: apiVersion,
      settings,
      recentErrors: diagnosticsBuffer.getEntries(),
    })

  const handleCopyDiagnostics = async () => {
    const report = buildReport()
    await navigator.clipboard.writeText(report)
    new Notice('Diagnostics copied to clipboard')
  }

  const handleExportDiagnostics = () => {
    const report = buildReport()
    exportDiagnosticsFile(report)
    new Notice('Diagnostics exported')
  }

  const handleResetSettings = () => {
    new ConfirmModal(app, {
      title: 'Reset settings',
      message:
        'Are you sure you want to reset all settings to default values? This cannot be undone.',
      ctaText: 'Reset',
      onConfirm: async () => {
        const defaultSettings = smartComposerSettingsSchema.parse({})
        await setSettings(defaultSettings)
        new Notice('Settings have been reset to defaults')
      },
    }).open()
  }

  return (
    <div className="smtcmp-settings-section">
      <div className="smtcmp-settings-header">Etc</div>

      <ObsidianSetting
        name="Diagnostics"
        desc="Copy or export a redacted diagnostics report for troubleshooting"
      >
        <ObsidianButton
          text="Copy Diagnostics"
          onClick={handleCopyDiagnostics}
        />
        <ObsidianButton
          text="Export Diagnostics"
          onClick={handleExportDiagnostics}
        />
      </ObsidianSetting>

      <ObsidianSetting
        name="Reset settings"
        desc="Reset all settings to default values"
      >
        <ObsidianButton text="Reset" warning onClick={handleResetSettings} />
      </ObsidianSetting>
    </div>
  )
}
