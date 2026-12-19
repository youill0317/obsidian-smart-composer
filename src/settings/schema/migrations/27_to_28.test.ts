import { migrateFrom27To28 } from './27_to_28'

it('adds Microsoft AI once without replacing a custom provider with the same id', () => {
  const custom = {
    type: 'openai-compatible',
    id: 'microsoft-ai',
    baseUrl: 'https://gateway.example/v1',
  }
  const result = migrateFrom27To28({ version: 27, providers: [custom] })

  expect(result.providers).toEqual([
    custom,
    { type: 'microsoft-ai', id: 'microsoft-ai-2' },
  ])
  expect(migrateFrom27To28(result)).toEqual(result)
})
