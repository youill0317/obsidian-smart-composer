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

it('defaults systemPromptsFolder to empty and useVaultAgentsFile to false, and preserves custom values', () => {
  const defaults = parseSmartComposerSettings({
    version: SETTINGS_SCHEMA_VERSION,
  })
  expect(defaults.chatOptions.systemPromptsFolder).toBe('')
  expect(defaults.chatOptions.useVaultAgentsFile).toBe(false)

  const custom = parseSmartComposerSettings({
    version: SETTINGS_SCHEMA_VERSION,
    chatOptions: {
      systemPromptsFolder: 'Prompts/System',
      useVaultAgentsFile: true,
    },
  })
  expect(custom.chatOptions.systemPromptsFolder).toBe('Prompts/System')
  expect(custom.chatOptions.useVaultAgentsFile).toBe(true)
})
