import { SettingMigration } from '../setting.types'

/**
 * Adds Markdown export options (exportFolder and includeThinkingInExport) to
 * chatOptions while preserving existing chat preferences.
 */
export const migrateFrom29To30: SettingMigration['migrate'] = (data) => {
  const newData: Record<string, unknown> = { ...data, version: 30 }
  const chatOptions =
    data.chatOptions && typeof data.chatOptions === 'object'
      ? (data.chatOptions as Record<string, unknown>)
      : {}

  newData.chatOptions = {
    ...chatOptions,
    exportFolder:
      typeof chatOptions.exportFolder === 'string'
        ? chatOptions.exportFolder
        : '',
    includeThinkingInExport:
      typeof chatOptions.includeThinkingInExport === 'boolean'
        ? chatOptions.includeThinkingInExport
        : false,
  }

  return newData
}
