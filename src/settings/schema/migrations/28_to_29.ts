import { SettingMigration } from '../setting.types'

// Fixed snapshots keep this migration independent of future catalog changes.
const GEMINI_4_NEON = {
  providerType: 'gemini',
  providerId: 'gemini',
  id: 'gemini-4-neon',
  model: 'gemini-4-neon',
}
const GEMINI_4_CARBON = {
  providerType: 'gemini',
  providerId: 'gemini',
  id: 'gemini-4-carbon',
  model: 'gemini-4-carbon',
}

type ModelRecord = {
  id?: unknown
  providerType?: unknown
  providerId?: unknown
  model?: unknown
} | null

const isSameModel = (
  model: ModelRecord | undefined,
  builtIn: typeof GEMINI_4_NEON,
) =>
  model?.providerType === builtIn.providerType &&
  model.providerId === builtIn.providerId &&
  model.model === builtIn.model

/**
 * Adds Gemini 4 Neon and moves the selection of the built-in Gemini 4 Carbon
 * to it. Also moves the Live voice model from GPT Live 1.1 to 1.2.
 */
export const migrateFrom28To29: SettingMigration['migrate'] = (data) => {
  const newData: Record<string, unknown> = { ...data, version: 29 }
  const hasCatalog = Array.isArray(data.chatModels)
  const models: ModelRecord[] = hasCatalog
    ? (data.chatModels as ModelRecord[])
    : [GEMINI_4_CARBON]

  // Keep a custom entry that reuses the id; the built-in gets its own id.
  let id = GEMINI_4_NEON.id
  let suffix = 1
  let existing = models.find((model) => model?.id === id)
  while (existing && !isSameModel(existing, GEMINI_4_NEON)) {
    suffix += 1
    id = `${GEMINI_4_NEON.id}-${suffix}`
    existing = models.find((model) => model?.id === id)
  }
  // Without a saved catalog, the defaults, which include it, are used.
  if (hasCatalog && !existing) {
    newData.chatModels = [{ ...GEMINI_4_NEON, id }, ...models]
  }

  const carbon = models.find((model) => model?.id === GEMINI_4_CARBON.id)
  if (isSameModel(carbon, GEMINI_4_CARBON)) {
    for (const key of ['chatModelId', 'applyModelId']) {
      if (data[key] === GEMINI_4_CARBON.id) newData[key] = id
    }
  }

  const liveVoice = data.liveVoice as { model?: unknown } | null | undefined
  if (liveVoice?.model === 'gpt-live-1.1') {
    newData.liveVoice = { ...liveVoice, model: 'gpt-live-1.2' }
  }
  return newData
}
