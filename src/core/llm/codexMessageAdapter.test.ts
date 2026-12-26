import { LLMRequestStreaming } from '../../types/llm/request'

import { CodexMessageAdapter } from './codexMessageAdapter'

const endpoint = 'https://api.example/v1/responses'
const compaction = { type: 'compaction' as const, encrypted_content: 'x' }

async function captureBody(
  request: LLMRequestStreaming,
  clientCompaction: boolean,
) {
  const fetchFn = jest.fn(
    (_url: unknown, _init?: RequestInit): Promise<Response> =>
      Promise.resolve(new Response('')),
  )
  const adapter = new CodexMessageAdapter({
    endpoint,
    fetchFn: fetchFn as typeof fetch,
    clientCompaction,
  })
  await adapter.streamResponse(request)
  return JSON.parse(fetchFn.mock.calls[0][1]?.body as string) as {
    input: unknown[]
    instructions?: string
    prompt_cache_key?: string
    temperature?: number
    top_p?: number
  }
}

const request: LLMRequestStreaming = {
  model: 'model',
  stream: true,
  prompt_cache_key: 'conversation',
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
  const body = await captureBody(request, false)

  expect(body.instructions).toBeUndefined()
  expect(body.input[0]).toEqual({
    role: 'developer',
    content: 'System prompt',
  })
  expect(body.input[1]).toEqual(compaction)
  expect(body).not.toHaveProperty('prompt_cache_key')
})

it('routes xAI requests by conversation', async () => {
  const body = await captureBody(request, true)

  expect(body.prompt_cache_key).toBe('conversation')
})

it('forwards temperature and top_p when configured', async () => {
  const body = await captureBody(
    {
      ...request,
      temperature: 0,
      top_p: 0.85,
    },
    false,
  )

  expect(body.temperature).toBe(0)
  expect(body.top_p).toBe(0.85)
})

it('omits temperature and top_p when unset', async () => {
  const body = await captureBody(request, false)

  expect(body).not.toHaveProperty('temperature')
  expect(body).not.toHaveProperty('top_p')
})
