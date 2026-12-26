import { z } from 'zod'

import {
  DEFAULT_APPLY_MODEL_ID,
  DEFAULT_CHAT_MODELS,
  DEFAULT_CHAT_MODEL_ID,
  DEFAULT_EMBEDDING_MODELS,
  DEFAULT_PROVIDERS,
} from '../../constants'
import { chatModelSchema } from '../../types/chat-model.types'
import { cliSettingsSchema } from '../../types/cli.types'
import { embeddingModelSchema } from '../../types/embedding-model.types'
import { mcpServerConfigSchema } from '../../types/mcp.types'
import { llmProviderSchema } from '../../types/provider.types'

import { SETTINGS_SCHEMA_VERSION } from './migrations'

const ragOptionsSchema = z.object({
  chunkSize: z.number().catch(1000),
  thresholdTokens: z.number().catch(8192),
  minSimilarity: z.number().catch(0.0),
  limit: z.number().catch(10),
  excludePatterns: z.array(z.string()).catch([]),
  includePatterns: z.array(z.string()).catch([]),
  embeddingModelManuallySelected: z.boolean().optional(),
})

export const DEFAULT_OCR_OPTIONS = {
  providerId: 'mistral',
  enabled: true,
} as const

const ocrOptionsSchema = z.object({
  providerId: z.string().catch(DEFAULT_OCR_OPTIONS.providerId), // id of a provider whose type is 'mistral'
  enabled: z.boolean().catch(DEFAULT_OCR_OPTIONS.enabled),
})

export const DEFAULT_TRANSCRIPTION_OPTIONS = {
  providerId: 'gemini',
  model: 'gemini-transcribe-1',
} as const

const transcriptionOptionsSchema = z.object({
  providerId: z.string().catch(DEFAULT_TRANSCRIPTION_OPTIONS.providerId),
  model: z.string().catch(DEFAULT_TRANSCRIPTION_OPTIONS.model),
})

export const DEFAULT_LIVE_VOICE_OPTIONS = {
  providerId: 'gemini',
  model: 'gemini-live-1',
  voice: 'Puck',
} as const

const liveVoiceOptionsSchema = z.object({
  providerId: z.string().catch(DEFAULT_LIVE_VOICE_OPTIONS.providerId),
  model: z.string().catch(DEFAULT_LIVE_VOICE_OPTIONS.model),
  voice: z.string().catch(DEFAULT_LIVE_VOICE_OPTIONS.voice),
})

export const WEB_SEARCH_PROVIDERS = [
  'tavily',
  'exa',
  'brave',
  'perplexity',
] as const
export type WebSearchProvider = (typeof WEB_SEARCH_PROVIDERS)[number]

export const DEFAULT_WEB_SEARCH_OPTIONS = {
  provider: 'tavily' as WebSearchProvider,
  apiKey: '',
  maxResults: 5,
  defaultEnabled: false,
} as const

const webSearchOptionsSchema = z.object({
  provider: z
    .enum(WEB_SEARCH_PROVIDERS)
    .catch(DEFAULT_WEB_SEARCH_OPTIONS.provider),
  apiKey: z.string().catch(DEFAULT_WEB_SEARCH_OPTIONS.apiKey),
  maxResults: z
    .number()
    .int()
    .min(1)
    .max(10)
    .catch(DEFAULT_WEB_SEARCH_OPTIONS.maxResults),
  defaultEnabled: z.boolean().catch(DEFAULT_WEB_SEARCH_OPTIONS.defaultEnabled),
})
export type WebSearchSettings = z.infer<typeof webSearchOptionsSchema>

/**
 * Settings
 */

export const smartComposerSettingsSchema = z.object({
  // Version
  version: z.literal(SETTINGS_SCHEMA_VERSION).catch(SETTINGS_SCHEMA_VERSION),

  providers: z.array(llmProviderSchema).catch([...DEFAULT_PROVIDERS]),

  chatModels: z.array(chatModelSchema).catch([...DEFAULT_CHAT_MODELS]),

  embeddingModels: z
    .array(embeddingModelSchema)
    .catch([...DEFAULT_EMBEDDING_MODELS]),

  chatModelId: z
    .string()
    .catch(
      DEFAULT_CHAT_MODELS.find((v) => v.id === DEFAULT_CHAT_MODEL_ID)?.id ??
        DEFAULT_CHAT_MODELS[0].id,
    ), // model for default chat feature
  applyModelId: z
    .string()
    .catch(
      DEFAULT_CHAT_MODELS.find((v) => v.id === DEFAULT_APPLY_MODEL_ID)?.id ??
        DEFAULT_CHAT_MODELS[0].id,
    ), // model for apply feature
  embeddingModelId: z.string().catch(DEFAULT_EMBEDDING_MODELS[0].id), // model for embedding

  // System Prompt
  systemPrompt: z.string().catch(''),

  // RAG Options
  ragOptions: ragOptionsSchema.catch({
    chunkSize: 1000,
    thresholdTokens: 8192,
    minSimilarity: 0.0,
    limit: 10,
    excludePatterns: [],
    includePatterns: [],
  }),

  cli: cliSettingsSchema,

  // MCP configuration
  mcp: z
    .object({
      servers: z.array(mcpServerConfigSchema).catch([]),
    })
    .catch({
      servers: [],
    }),

  // Chat options
  chatOptions: z
    .object({
      includeCurrentFileContent: z.boolean().catch(true),
      enableTools: z.boolean().catch(true),
      maxAutoIterations: z.number().catch(1),
      exportFolder: z.string().catch(''),
      includeThinkingInExport: z.boolean().catch(false),
    })
    .catch({
      includeCurrentFileContent: true,
      enableTools: true,
      maxAutoIterations: 1,
      exportFolder: '',
      includeThinkingInExport: false,
    }),

  // Document OCR options
  // A function so every fallback gets its own copy of the defaults.
  ocr: ocrOptionsSchema.catch(() => ({ ...DEFAULT_OCR_OPTIONS })),

  // Audio transcription options
  transcription: transcriptionOptionsSchema.catch(() => ({
    ...DEFAULT_TRANSCRIPTION_OPTIONS,
  })),

  // Real-time Live voice conversation options
  liveVoice: liveVoiceOptionsSchema.catch(() => ({
    ...DEFAULT_LIVE_VOICE_OPTIONS,
  })),

  // Built-in BYOK web search options
  webSearch: webSearchOptionsSchema.catch(() => ({
    ...DEFAULT_WEB_SEARCH_OPTIONS,
  })),
})
export type SmartComposerSettings = z.infer<typeof smartComposerSettingsSchema>

export type SettingMigration = {
  fromVersion: number
  toVersion: number
  migrate: (data: Record<string, unknown>) => Record<string, unknown>
}

export type SettingsUpdate =
  | SmartComposerSettings
  | ((current: SmartComposerSettings) => SmartComposerSettings)
export type SettingsSetter = (update: SettingsUpdate) => void | Promise<void>
