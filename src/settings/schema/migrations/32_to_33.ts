import { SettingMigration } from '../setting.types'

// Fixed snapshot keeps this migration independent of future preset changes.
const GOOGLE_WORKSPACE_CLI_PRESET = {
  id: 'gwscli',
  name: 'Google Workspace',
  preset: 'gwscli',
  command: 'gwscli.exe',
  args: [],
  batchArgumentMode: 'direct',
  cwd: '',
  instructions:
    'Use the official Google Workspace CLI (gwscli) for services the user has authorized. Check syntax with <service> <command> --help. Authentication and interactive confirmations must be handled by the user outside chat. Never request or supply credentials or approval choices.',
  enabled: false,
  timeoutSeconds: 60,
} as const

type CliConnectionRecord = {
  id?: unknown
  preset?: unknown
} | null

/**
 * Adds the opt-in Google Workspace CLI preset (disabled by default) to existing
 * CLI connection lists so existing users do not need to add it manually.
 */
export const migrateFrom32To33: SettingMigration['migrate'] = (data) => {
  const newData: Record<string, unknown> = { ...data, version: 33 }
  const cli =
    data.cli && typeof data.cli === 'object' && !Array.isArray(data.cli)
      ? (data.cli as Record<string, unknown>)
      : null

  // Without a saved connections list, schema defaults (which include both presets) apply.
  if (!cli || !Array.isArray(cli.connections)) {
    return newData
  }

  const connections = cli.connections as CliConnectionRecord[]
  if (connections.some((c) => c?.preset === 'gwscli')) {
    return newData
  }

  let id: string = GOOGLE_WORKSPACE_CLI_PRESET.id
  let suffix = 1
  while (connections.some((c) => c?.id === id)) {
    suffix += 1
    id = `${GOOGLE_WORKSPACE_CLI_PRESET.id}-${suffix}`
  }

  newData.cli = {
    ...cli,
    connections: [
      ...connections,
      {
        ...GOOGLE_WORKSPACE_CLI_PRESET,
        id,
        args: [],
      },
    ],
  }

  return newData
}
