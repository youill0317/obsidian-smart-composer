import { chatModelSchema } from '../../types/chat-model.types'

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

describe('chat model optional sampling parameters', () => {
  it('parses valid temperature, top_p, and max_tokens values including boundaries', () => {
    const settings = parseSmartComposerSettings({
      version: SETTINGS_SCHEMA_VERSION,
      chatModels: [
        {
          id: 'custom-zero-temp',
          providerId: 'openai',
          providerType: 'openai',
          model: 'gpt-4o',
          temperature: 0,
          top_p: 1,
          max_tokens: 4096,
        },
        {
          id: 'custom-max-temp',
          providerId: 'openrouter',
          providerType: 'openrouter',
          model: 'anthropic/claude-3.5-sonnet',
          temperature: 2,
          top_p: 0.5,
          max_tokens: 1,
        },
      ],
    })

    expect(
      settings.chatModels.find((m) => m.id === 'custom-zero-temp'),
    ).toMatchObject({
      temperature: 0,
      top_p: 1,
      max_tokens: 4096,
    })
    expect(
      settings.chatModels.find((m) => m.id === 'custom-max-temp'),
    ).toMatchObject({
      temperature: 2,
      top_p: 0.5,
      max_tokens: 1,
    })
  })

  it('preserves backward compatibility when stored chat models omit sampling fields', () => {
    const settings = parseSmartComposerSettings({
      version: SETTINGS_SCHEMA_VERSION,
      chatModels: [
        {
          id: 'legacy-custom',
          providerId: 'mistral',
          providerType: 'mistral',
          model: 'mistral-large-latest',
        },
      ],
    })

    const model = settings.chatModels.find((m) => m.id === 'legacy-custom')
    expect(model).toBeDefined()
    expect(model?.temperature).toBeUndefined()
    expect(model?.top_p).toBeUndefined()
    expect(model?.max_tokens).toBeUndefined()
  })

  it('rejects out-of-range temperature, top_p, and non-positive or fractional max_tokens', () => {
    const base = {
      id: 'custom-1',
      providerId: 'openai',
      providerType: 'openai',
      model: 'gpt-4o',
    }

    expect(
      chatModelSchema.safeParse({ ...base, temperature: -0.1 }).success,
    ).toBe(false)
    expect(
      chatModelSchema.safeParse({ ...base, temperature: 2.1 }).success,
    ).toBe(false)
    expect(chatModelSchema.safeParse({ ...base, top_p: 0 }).success).toBe(false)
    expect(chatModelSchema.safeParse({ ...base, top_p: 1.1 }).success).toBe(
      false,
    )
    expect(chatModelSchema.safeParse({ ...base, max_tokens: 0 }).success).toBe(
      false,
    )
    expect(
      chatModelSchema.safeParse({ ...base, max_tokens: -10 }).success,
    ).toBe(false)
    expect(
      chatModelSchema.safeParse({ ...base, max_tokens: 12.5 }).success,
    ).toBe(false)
  })
})
