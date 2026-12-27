import { chatModelSchema } from '../../types/chat-model.types'
import { embeddingModelSchema } from '../../types/embedding-model.types'
import { PromptLevel } from '../../types/prompt-level.types'
import { llmProviderSchema } from '../../types/provider.types'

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

it('preserves omitted promptLevel and enable as undefined on chatModelSchema', () => {
  const parsed = chatModelSchema.parse({
    providerType: 'openai',
    providerId: 'openai',
    id: 'gpt-4o',
    model: 'gpt-4o',
  })

  expect(parsed.promptLevel).toBeUndefined()
  expect(parsed.enable).toBeUndefined()
  expect('promptLevel' in parsed).toBe(false)
  expect('enable' in parsed).toBe(false)

  const explicit = chatModelSchema.parse({
    providerType: 'openai',
    providerId: 'openai',
    id: 'gpt-4o',
    model: 'gpt-4o',
    promptLevel: PromptLevel.Simple,
    enable: false,
  })

  expect(explicit.promptLevel).toBe(PromptLevel.Simple)
  expect(explicit.enable).toBe(false)
})

it('returns expected required-field error messages for provider, chat model, and embedding model schemas', () => {
  const azureMissing = llmProviderSchema.safeParse({
    type: 'azure-openai',
    id: 'azure',
    additionalSettings: {},
  })
  expect(azureMissing.success).toBe(false)
  if (!azureMissing.success) {
    expect(azureMissing.error.issues.map((issue) => issue.message)).toEqual(
      expect.arrayContaining([
        'deployment is required',
        'apiVersion is required',
      ]),
    )
  }

  const compatibleMissing = llmProviderSchema.safeParse({
    type: 'openai-compatible',
    id: 'custom',
  })
  expect(compatibleMissing.success).toBe(false)
  if (!compatibleMissing.success) {
    expect(
      compatibleMissing.error.issues.map((issue) => issue.message),
    ).toContain('base URL is required')
  }

  const chatMissing = chatModelSchema.safeParse({
    providerType: 'openai',
  })
  expect(chatMissing.success).toBe(false)
  if (!chatMissing.success) {
    expect(chatMissing.error.issues.map((issue) => issue.message)).toEqual(
      expect.arrayContaining([
        'provider ID is required',
        'id is required',
        'model is required',
      ]),
    )
  }

  const embeddingMissing = embeddingModelSchema.safeParse({
    providerType: 'openai',
    dimension: 1536,
  })
  expect(embeddingMissing.success).toBe(false)
  if (!embeddingMissing.success) {
    expect(embeddingMissing.error.issues.map((issue) => issue.message)).toEqual(
      expect.arrayContaining([
        'provider ID is required',
        'id is required',
        'model is required',
      ]),
    )
  }
})
