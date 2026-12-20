import { migrateFrom28To29 } from './28_to_29'

const carbon = {
  providerType: 'gemini',
  providerId: 'gemini',
  id: 'gemini-4-carbon',
  model: 'gemini-4-carbon',
}
const neon = { ...carbon, id: 'gemini-4-neon', model: 'gemini-4-neon' }

it('moves a built-in Gemini 4 Carbon selection to Neon', () => {
  const result = migrateFrom28To29({
    version: 28,
    chatModels: [carbon],
    chatModelId: carbon.id,
    applyModelId: 'gpt-6.2-sol',
  })

  expect(result).toEqual({
    version: 29,
    chatModels: [neon, carbon],
    chatModelId: neon.id,
    applyModelId: 'gpt-6.2-sol',
  })
})

it('keeps custom models that reuse the built-in ids', () => {
  const customCarbon = { ...carbon, providerType: 'openai-compatible' }
  const customNeon = { ...neon, providerType: 'openai-compatible' }
  const result = migrateFrom28To29({
    version: 28,
    chatModels: [customCarbon, customNeon],
    chatModelId: carbon.id,
  })

  expect(result.chatModels).toEqual([
    { ...neon, id: 'gemini-4-neon-2' },
    customCarbon,
    customNeon,
  ])
  expect(result.chatModelId).toBe(carbon.id)
})

it('moves the GPT Live 1.1 selection to 1.2 and keeps its voice', () => {
  const result = migrateFrom28To29({
    version: 28,
    liveVoice: { providerId: 'openai', model: 'gpt-live-1.1', voice: 'noeul' },
  })

  expect(result.liveVoice).toEqual({
    providerId: 'openai',
    model: 'gpt-live-1.2',
    voice: 'noeul',
  })
})
