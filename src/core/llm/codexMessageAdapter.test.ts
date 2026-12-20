import { LLMRequestStreaming } from '../../types/llm/request'

import { CodexMessageAdapter } from './codexMessageAdapter'

const endpoint = 'https://api.example/v1/responses'
const compaction = { type: 'compaction' as const, encrypted_content: 'x' }

async function captureBody(request: LLMRequestStreaming) {
  const fetchFn = jest.fn(
    (_url: unknown, _init?: RequestInit): Promise<Response> =>
      Promise.resolve(new Response('')),
  )
  const adapter = new CodexMessageAdapter({
    endpoint,
    fetchFn: fetchFn as typeof fetch,
  })
  await adapter.streamResponse(request)
  return JSON.parse(fetchFn.mock.calls[0][1]?.body as string) as {
    input: unknown[]
    instructions?: string
  }
}

const request: LLMRequestStreaming = {
  model: 'model',
  stream: true,
  messages: [
    { role: 'system', content: 'System prompt' },
    { role: 'user', content: 'Old question' },
    {
      role: 'assistant',
      content: 'Answer',
      providerMetadata: { openai: { compaction, endpoint } },
    },
    { role: 'user', content: 'New question' },
  ],
}

it('keeps the OpenAI system prompt in the cacheable prefix after a compaction', async () => {
  const body = await captureBody(request)

  expect(body.instructions).toBeUndefined()
  expect(body.input[0]).toEqual({
    role: 'developer',
    content: 'System prompt',
  })
  expect(body.input[1]).toEqual(compaction)
})
