import { MistralMessageAdapter } from './mistralMessageAdapter'
import type { OpenAIClient } from './openaiClient'

function createMockClient() {
  const create = jest.fn().mockResolvedValue({
    id: 'resp-1',
    created: 1,
    model: 'mistral-large-latest',
    choices: [
      {
        finish_reason: 'stop',
        message: { role: 'assistant', content: 'ok' },
      },
    ],
  })
  const client = {
    chat: {
      completions: {
        create,
      },
    },
  } as unknown as OpenAIClient

  return { client, create }
}

describe('MistralMessageAdapter', () => {
  it('omits stream_options when streaming and forwards prompt_cache_key and max_tokens', async () => {
    const adapter = new MistralMessageAdapter()
    const create = jest.fn().mockResolvedValue({
      [Symbol.asyncIterator]: async function* () {},
    })
    const client = {
      chat: {
        completions: {
          create,
        },
      },
    } as unknown as OpenAIClient

    await adapter.streamResponse(client, {
      model: 'mistral-large-latest',
      messages: [{ role: 'user', content: 'hello' }],
      stream: true,
      max_tokens: 512,
      prompt_cache_key: 'conversation-123',
    })

    expect(create).toHaveBeenCalledTimes(1)
    const sentParams = create.mock.calls[0][0] as Record<string, unknown>
    expect(sentParams.stream).toBe(true)
    expect('stream_options' in sentParams).toBe(false)
    expect(sentParams.prompt_cache_key).toBe('conversation-123')
    expect(sentParams.max_tokens).toBe(512)
  })

  it('forwards prompt_cache_key and max_tokens for non-streaming requests', async () => {
    const adapter = new MistralMessageAdapter()
    const { client, create } = createMockClient()

    await adapter.generateResponse(client, {
      model: 'mistral-large-latest',
      messages: [{ role: 'user', content: 'hello' }],
      stream: false,
      max_tokens: 256,
      prompt_cache_key: 'conversation-456',
    })

    expect(create).toHaveBeenCalledTimes(1)
    const sentParams = create.mock.calls[0][0] as Record<string, unknown>
    expect('stream' in sentParams).toBe(false)
    expect('stream_options' in sentParams).toBe(false)
    expect(sentParams.prompt_cache_key).toBe('conversation-456')
    expect(sentParams.max_tokens).toBe(256)
  })
})
