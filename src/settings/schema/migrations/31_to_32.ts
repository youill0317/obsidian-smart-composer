import { SettingMigration } from '../setting.types'

/**
 * Adds opt-in enableAutoCompaction option to chatOptions (default false)
 * while preserving existing chat preferences.
 */
export const migrateFrom31To32: SettingMigration['migrate'] = (data) => {
  const newData: Record<string, unknown> = { ...data, version: 32 }
  const chatOptions =
    data.chatOptions && typeof data.chatOptions === 'object'
      ? (data.chatOptions as Record<string, unknown>)
      : {}

  newData.chatOptions = {
    ...chatOptions,
    enableAutoCompaction:
      typeof chatOptions.enableAutoCompaction === 'boolean'
        ? chatOptions.enableAutoCompaction
        : false,
  }

  return newData
}
