import { SettingMigration } from '../setting.types'

/**
 * Adds sendShortcut option to chatOptions (default 'enter')
 * while preserving existing chat preferences.
 */
export const migrateFrom33To34: SettingMigration['migrate'] = (data) => {
  const newData: Record<string, unknown> = { ...data, version: 34 }
  const chatOptions =
    data.chatOptions &&
    typeof data.chatOptions === 'object' &&
    !Array.isArray(data.chatOptions)
      ? (data.chatOptions as Record<string, unknown>)
      : {}

  const existingSendShortcut = chatOptions.sendShortcut
  newData.chatOptions = {
    ...chatOptions,
    sendShortcut:
      existingSendShortcut === 'enter' || existingSendShortcut === 'shift-enter'
        ? existingSendShortcut
        : 'enter',
  }

  return newData
}
