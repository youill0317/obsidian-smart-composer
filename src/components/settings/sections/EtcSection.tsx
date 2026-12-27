import { App, Notice, apiVersion } from 'obsidian'

import { useSettings } from '../../../contexts/settings-context'
import SmartComposerPlugin from '../../../main'
import { CredentialCleanupResult } from '../../../settings/credentialSettingsStore'
import {
  buildDiagnosticsReport,
  diagnosticsBuffer,
  exportDiagnosticsFile,
} from '../../../utils/diagnostics/diagnostics'
import { ObsidianButton } from '../../common/ObsidianButton'
import { ObsidianSetting } from '../../common/ObsidianSetting'
import { ConfirmModal, ConfirmModalOptions } from '../../modals/ConfirmModal'

export const RESET_SETTINGS_CONFIRM_MESSAGE =
  'Are you sure you want to reset all settings to default values?\n\n' +
  'This will permanently clear:\n' +
  '- Keychain API keys and OAuth tokens\n' +
  '- Custom providers and custom models\n' +
  '- MCP servers and CLI connections\n\n' +
  'This cannot be undone.'

export function formatResetSettingsNotice(
  result: CredentialCleanupResult,
): string {
  if (result.failedCount > 0) {
    if (result.clearedCount > 0) {
      return (
        `Settings were reset to defaults, but ${result.failedCount} of ` +
        `${result.attemptedCount} Keychain credential entries could not be removed. ` +
        'Please remove the remaining entries from Obsidian Keychain manually.'
      )
    }
    const target =
      result.failedCount === 1
        ? 'a Keychain credential entry'
        : `${result.failedCount} Keychain credential entries`
    const pronoun = result.failedCount === 1 ? 'it' : 'them'
    return (
      `Settings were reset to defaults, but ${target} could not be removed. ` +
      `Please remove ${pronoun} from Obsidian Keychain manually.`
    )
  }
  if (result.clearedCount > 0) {
    return 'Settings were reset to defaults, and Keychain credentials were removed.'
  }
  return 'Settings were reset to defaults.'
}

export function buildResetSettingsConfirmOptions(
  onConfirm: () => void | Promise<void>,
): ConfirmModalOptions {
  return {
    title: 'Reset settings',
    message: RESET_SETTINGS_CONFIRM_MESSAGE,
    ctaText: 'Reset',
    busyText: 'Resetting...',
    errorMessage: 'Failed to reset settings',
    onConfirm,
  }
}

type EtcSectionProps = {
  app: App
  plugin: SmartComposerPlugin
}

export function EtcSection({ app, plugin }: EtcSectionProps) {
  const { settings } = useSettings()

  const buildReport = () =>
    buildDiagnosticsReport({
      pluginVersion: plugin.manifest.version,
      obsidianVersion: apiVersion,
      settings,
      recentErrors: diagnosticsBuffer.getEntries(),
    })

  const handleCopyDiagnostics = async () => {
    const report = buildReport()
    try {
      await navigator.clipboard.writeText(report)
      new Notice('Diagnostics copied to clipboard')
    } catch (error) {
      console.error('Failed to copy diagnostics to clipboard:', error)
      new Notice(
        'Failed to copy diagnostics to clipboard. Please use Export Diagnostics instead.',
      )
    }
  }

  const handleExportDiagnostics = () => {
    const report = buildReport()
    exportDiagnosticsFile(report)
    new Notice('Diagnostics exported')
  }

  const handleResetSettings = () => {
    new ConfirmModal(
      app,
      buildResetSettingsConfirmOptions(async () => {
        const result = await plugin.resetSettings()
        new Notice(formatResetSettingsNotice(result))
      }),
    ).open()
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
