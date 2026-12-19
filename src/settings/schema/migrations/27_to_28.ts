import { SettingMigration } from '../setting.types'

type ProviderIdentity = { id?: unknown; type?: unknown } | null

/**
 * Adds the Microsoft AI provider.
 */
export const migrateFrom27To28: SettingMigration['migrate'] = (data) => {
  const newData: Record<string, unknown> = { ...data, version: 28 }
  // Without a provider list, the defaults, which include it, are used.
  if (!Array.isArray(data.providers)) return newData
  const providers = data.providers as ProviderIdentity[]

  // The id may belong to a provider of another type the user added.
  let providerId = 'microsoft-ai'
  let suffix = 1
  while (
    providers.some(
      (provider) =>
        provider?.id === providerId && provider?.type !== 'microsoft-ai',
    )
  ) {
    suffix += 1
    providerId = `microsoft-ai-${suffix}`
  }

  // A repeated migration finds the provider it added under the same id.
  if (!providers.some((provider) => provider?.id === providerId)) {
    newData.providers = [...providers, { type: 'microsoft-ai', id: providerId }]
  }
  return newData
}
