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

it('preserves previously saved embedding models with legacy outputDimension values', () => {
  const legacyEmbedding = {
    id: 'custom/legacy-embed',
    providerId: 'openai',
    providerType: 'openai',
    model: 'text-embedding-3-small',
    dimension: 1536,
    outputDimension: 0,
  }
  const secondEmbedding = {
    id: 'custom/valid-embed',
    providerId: 'openai',
    providerType: 'openai',
    model: 'text-embedding-3-large',
    dimension: 3072,
  }

  const settings = parseSmartComposerSettings({
    version: SETTINGS_SCHEMA_VERSION,
    embeddingModels: [legacyEmbedding, secondEmbedding],
    embeddingModelId: secondEmbedding.id,
  })

  expect(settings.embeddingModels).toEqual([legacyEmbedding, secondEmbedding])
  expect(
    settings.embeddingModels.find((m) => m.id === settings.embeddingModelId),
  ).toMatchObject(secondEmbedding)
})

it('preserves untrimmed ids on previously saved models so existing model references stay valid', () => {
  const provider = {
    id: ' custom-provider ',
    type: 'openai-compatible',
    baseUrl: 'https://gateway.example/v1',
  }
  const chat = {
    id: ' custom-chat ',
    providerId: provider.id,
    providerType: provider.type,
    model: ' my-chat-model ',
  }
  const embedding = {
    id: ' custom-embed ',
    providerId: provider.id,
    providerType: provider.type,
    model: ' my-embed-model ',
    dimension: 768,
  }

  const settings = parseSmartComposerSettings({
    version: SETTINGS_SCHEMA_VERSION,
    providers: [provider],
    chatModels: [chat],
    chatModelId: chat.id,
    applyModelId: chat.id,
    embeddingModels: [embedding],
    embeddingModelId: embedding.id,
  })

  expect(
    settings.chatModels.find((m) => m.id === settings.chatModelId),
  ).toMatchObject(chat)
  expect(
    settings.chatModels.find((m) => m.id === settings.applyModelId),
  ).toMatchObject(chat)
  expect(
    settings.embeddingModels.find((m) => m.id === settings.embeddingModelId),
  ).toMatchObject(embedding)
  expect(
    settings.providers.find((p) => p.id === settings.chatModels[0].providerId),
  ).toMatchObject(provider)
})
