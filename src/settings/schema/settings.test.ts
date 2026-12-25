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

it('falls back to safe defaults for out-of-range or non-integer ragOptions values', () => {
  const settings = parseSmartComposerSettings({
    version: SETTINGS_SCHEMA_VERSION,
    ragOptions: {
      chunkSize: 0,
      thresholdTokens: -10,
      minSimilarity: 1.5,
      limit: -5,
      excludePatterns: ['archive/**'],
      includePatterns: ['notes/**'],
    },
  })

  expect(settings.ragOptions).toMatchObject({
    chunkSize: 1000,
    thresholdTokens: 8192,
    minSimilarity: 0.0,
    limit: 10,
    excludePatterns: ['archive/**'],
    includePatterns: ['notes/**'],
  })

  const nonIntSettings = parseSmartComposerSettings({
    version: SETTINGS_SCHEMA_VERSION,
    ragOptions: {
      chunkSize: 500.5,
      thresholdTokens: 1000001,
      minSimilarity: -0.1,
      limit: 101,
    },
  })

  expect(nonIntSettings.ragOptions).toMatchObject({
    chunkSize: 1000,
    thresholdTokens: 8192,
    minSimilarity: 0.0,
    limit: 10,
  })
})

it('preserves valid boundary ragOptions values', () => {
  const minBounds = parseSmartComposerSettings({
    version: SETTINGS_SCHEMA_VERSION,
    ragOptions: {
      chunkSize: 100,
      thresholdTokens: 0,
      minSimilarity: 0.0,
      limit: 1,
    },
  })
  expect(minBounds.ragOptions).toMatchObject({
    chunkSize: 100,
    thresholdTokens: 0,
    minSimilarity: 0.0,
    limit: 1,
  })

  const maxBounds = parseSmartComposerSettings({
    version: SETTINGS_SCHEMA_VERSION,
    ragOptions: {
      chunkSize: 10000,
      thresholdTokens: 1000000,
      minSimilarity: 1.0,
      limit: 100,
    },
  })
  expect(maxBounds.ragOptions).toMatchObject({
    chunkSize: 10000,
    thresholdTokens: 1000000,
    minSimilarity: 1.0,
    limit: 100,
  })
})
