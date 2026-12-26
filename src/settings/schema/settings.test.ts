import { SETTINGS_SCHEMA_VERSION } from './migrations'
import { parseSmartComposerSettings } from './settings'

// Each upgrade logs every intermediate version.
const log = jest.spyOn(console, 'log').mockImplementation(() => {})
afterAll(() => log.mockRestore())

it('upgrades unversioned settings without resetting the prompt or API key', () => {
  const settings = parseSmartComposerSettings({
    openAIApiKey: 'user-key',
    ollamaBaseUrl: 'http://localhost:11434',
    chatModel: 'gpt-4o',
    applyModel: 'gpt-4o-mini',
    embeddingModel: 'text-embedding-3-small',
    systemPrompt: 'Keep my prompt',
  })

  expect(settings.version).toBe(SETTINGS_SCHEMA_VERSION)
  expect(settings.systemPrompt).toBe('Keep my prompt')
  expect(settings.providers.find((p) => p.id === 'openai')?.apiKey).toBe(
    'user-key',
  )
})

it('keeps selected custom models when upgrades introduce the same ids', () => {
  const provider = {
    id: 'voyage',
    type: 'openai-compatible',
    baseUrl: 'https://gateway.example/v1',
    apiKey: 'custom-key',
  }
  const chat = {
    id: 'gpt-6.1-sol',
    providerId: provider.id,
    providerType: provider.type,
    model: 'custom-chat',
  }
  const embedding = {
    ...chat,
    id: 'voyage/voyage-4',
    model: 'custom-embedding',
    dimension: 512,
  }
  const settings = parseSmartComposerSettings({
    version: 16,
    providers: [provider],
    chatModels: [chat],
    chatModelId: chat.id,
    embeddingModels: [embedding],
    embeddingModelId: embedding.id,
  })

  expect(settings.providers.find((p) => p.id === provider.id)).toMatchObject(
    provider,
  )
  expect(
    settings.chatModels.find((m) => m.id === settings.chatModelId),
  ).toMatchObject(chat)
  expect(
    settings.embeddingModels.find((m) => m.id === settings.embeddingModelId),
  ).toMatchObject(embedding)
})

it('preserves previously saved numeric ragOptions values without silently resetting them', () => {
  const legacyCustom = parseSmartComposerSettings({
    version: SETTINGS_SCHEMA_VERSION,
    ragOptions: {
      chunkSize: 50,
      thresholdTokens: 2000000,
      minSimilarity: -0.5,
      limit: 200,
      excludePatterns: ['archive/**'],
      includePatterns: ['notes/**'],
    },
  })

  expect(legacyCustom.ragOptions).toMatchObject({
    chunkSize: 50,
    thresholdTokens: 2000000,
    minSimilarity: -0.5,
    limit: 200,
    excludePatterns: ['archive/**'],
    includePatterns: ['notes/**'],
  })

  const nonIntSettings = parseSmartComposerSettings({
    version: SETTINGS_SCHEMA_VERSION,
    ragOptions: {
      chunkSize: 500.5,
      thresholdTokens: 8192,
      minSimilarity: 0.75,
      limit: 10,
    },
  })

  expect(nonIntSettings.ragOptions).toMatchObject({
    chunkSize: 500.5,
    thresholdTokens: 8192,
    minSimilarity: 0.75,
    limit: 10,
  })
})

it('falls back to defaults for non-numeric or non-finite ragOptions values', () => {
  const corrupted = parseSmartComposerSettings({
    version: SETTINGS_SCHEMA_VERSION,
    ragOptions: {
      chunkSize: 'invalid',
      thresholdTokens: null,
      minSimilarity: Number.NaN,
      limit: Number.POSITIVE_INFINITY,
      excludePatterns: ['archive/**'],
      includePatterns: ['notes/**'],
    },
  })

  expect(corrupted.ragOptions).toMatchObject({
    chunkSize: 1000,
    thresholdTokens: 8192,
    minSimilarity: 0.0,
    limit: 10,
    excludePatterns: ['archive/**'],
    includePatterns: ['notes/**'],
  })
})
