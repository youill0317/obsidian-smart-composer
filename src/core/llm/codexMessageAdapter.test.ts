import { LLMOptions, LLMRequestStreaming } from '../../types/llm/request'
import {
  LLMResponseNonStreaming,
  LLMResponseStreaming,
} from '../../types/llm/response'

import { CodexMessageAdapter, ResponseStreamError } from './codexMessageAdapter'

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
  }
}

function encodeSse(events: unknown[]): string {
  return events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join('')
}

async function collectStream(
  events: unknown[],
  config: { clientCompaction?: boolean } = {},
): Promise<LLMResponseStreaming[]> {
  const fetchFn = jest.fn(
    (): Promise<Response> =>
      Promise.resolve(
        new Response(encodeSse(events), {
          status: 200,
          headers: { 'Content-Type': 'text/event-stream' },
        }),
      ),
  )
  const adapter = new CodexMessageAdapter({
    endpoint,
    fetchFn: fetchFn as typeof fetch,
    clientCompaction: config.clientCompaction,
  })
  const stream = await adapter.streamResponse({
    model: 'fallback-model',
    stream: true,
    messages: [{ role: 'user', content: 'Hello' }],
  })
  const chunks: LLMResponseStreaming[] = []
  for await (const chunk of stream) {
    chunks.push(chunk)
  }
  return chunks
}

async function collectGenerate(
  events: unknown[],
  config: { clientCompaction?: boolean; options?: LLMOptions } = {},
): Promise<{
  response: LLMResponseNonStreaming
  fetchFn: jest.Mock
}> {
  const fetchFn = jest.fn(
    (): Promise<Response> =>
      Promise.resolve(
        new Response(encodeSse(events), {
          status: 200,
          headers: { 'Content-Type': 'text/event-stream' },
        }),
      ),
  )
  const adapter = new CodexMessageAdapter({
    endpoint,
    fetchFn: fetchFn as typeof fetch,
    clientCompaction: config.clientCompaction,
  })
  const response = await adapter.generateResponse(
    {
      model: 'fallback-model',
      stream: false,
      messages: [{ role: 'user', content: 'Hello' }],
    },
    config.options,
  )
  return { response, fetchFn }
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

describe('streamResponse', () => {
  const createdEvent = {
    type: 'response.created',
    response: {
      id: 'resp_123',
      created_at: 1700000000,
      model: 'gpt-5-codex',
    },
  }

  it('streams role, text, reasoning delta/done, and terminal usage chunks', async () => {
    const chunks = await collectStream([
      createdEvent,
      {
        type: 'response.output_item.added',
        output_index: 0,
        item: { type: 'message', role: 'assistant', content: [] },
      },
      {
        type: 'response.output_item.added',
        output_index: 1,
        item: { type: 'message', role: 'assistant', content: [] },
      },
      {
        type: 'response.reasoning_summary_text.delta',
        item_id: 'rs_1',
        summary_index: 0,
        delta: 'Thinking...',
      },
      {
        // Duplicate of rs_1/0 delta: must be skipped.
        type: 'response.reasoning_summary_text.done',
        item_id: 'rs_1',
        summary_index: 0,
        text: 'Thinking...',
      },
      {
        // No prior delta for rs_1/1: must be emitted.
        type: 'response.reasoning_summary_text.done',
        item_id: 'rs_1',
        summary_index: 1,
        text: 'Final summary',
      },
      {
        type: 'response.output_text.delta',
        item_id: 'msg_1',
        delta: 'Hello ',
      },
      {
        type: 'response.output_text.delta',
        item_id: 'msg_1',
        delta: 'world',
      },
      {
        type: 'response.completed',
        response: {
          output: [],
          usage: {
            input_tokens: 100,
            output_tokens: 25,
            total_tokens: 125,
            input_tokens_details: {
              cached_tokens: 40,
              cache_write_tokens: 10,
            },
          },
        },
      },
    ])

    expect(chunks).toEqual([
      {
        id: 'resp_123',
        created: 1700000000,
        model: 'gpt-5-codex',
        object: 'chat.completion.chunk',
        choices: [{ finish_reason: null, delta: { role: 'assistant' } }],
      },
      {
        id: 'resp_123',
        created: 1700000000,
        model: 'gpt-5-codex',
        object: 'chat.completion.chunk',
        choices: [{ finish_reason: null, delta: { reasoning: 'Thinking...' } }],
      },
      {
        id: 'resp_123',
        created: 1700000000,
        model: 'gpt-5-codex',
        object: 'chat.completion.chunk',
        choices: [
          { finish_reason: null, delta: { reasoning: 'Final summary' } },
        ],
      },
      {
        id: 'resp_123',
        created: 1700000000,
        model: 'gpt-5-codex',
        object: 'chat.completion.chunk',
        choices: [{ finish_reason: null, delta: { content: 'Hello ' } }],
      },
      {
        id: 'resp_123',
        created: 1700000000,
        model: 'gpt-5-codex',
        object: 'chat.completion.chunk',
        choices: [{ finish_reason: null, delta: { content: 'world' } }],
      },
      {
        id: 'resp_123',
        created: 1700000000,
        model: 'gpt-5-codex',
        object: 'chat.completion.chunk',
        choices: [{ finish_reason: 'stop', delta: {} }],
        usage: {
          prompt_tokens: 100,
          completion_tokens: 25,
          total_tokens: 125,
          cache_read_tokens: 40,
          cache_write_tokens: 10,
        },
      },
    ])

    for (const chunk of chunks.slice(0, -1)) {
      expect('usage' in chunk).toBe(false)
    }
  })

  it('infers assistant role on first text delta and falls back chunk IDs before response.created', async () => {
    const chunks = await collectStream([
      {
        type: 'response.output_text.delta',
        item_id: 'item_text_1',
        delta: 'Hi',
      },
      {
        type: 'response.output_text.delta',
        item_id: 'item_text_1',
        delta: '!',
      },
      {
        type: 'response.completed',
        response: { output: [] },
      },
    ])

    expect(chunks).toHaveLength(3)
    expect(chunks[0]).toMatchObject({
      id: 'item_text_1',
      model: 'fallback-model',
      object: 'chat.completion.chunk',
      choices: [
        { finish_reason: null, delta: { content: 'Hi', role: 'assistant' } },
      ],
    })
    expect(chunks[1]).toMatchObject({
      id: 'item_text_1',
      choices: [{ finish_reason: null, delta: { content: '!' } }],
    })
    expect('role' in chunks[1].choices[0].delta).toBe(false)
    expect(chunks[2]).toMatchObject({
      id: 'codex-response',
      choices: [{ finish_reason: 'stop', delta: {} }],
    })
    expect('usage' in chunks[2]).toBe(false)
  })

  it('streams tool-call added, argument deltas, and done fallback without duplicating deltas', async () => {
    const chunks = await collectStream([
      createdEvent,
      {
        type: 'response.output_item.added',
        output_index: 0,
        item: {
          type: 'function_call',
          call_id: 'call_1',
          name: 'read_file',
          arguments: '',
        },
      },
      {
        type: 'response.function_call_arguments.delta',
        item_id: 'fc_1',
        output_index: 0,
        delta: '{"path":',
      },
      {
        type: 'response.function_call_arguments.delta',
        item_id: 'fc_1',
        output_index: 0,
        delta: '"a.md"}',
      },
      {
        // Already received deltas for output_index 0: must be skipped.
        type: 'response.function_call_arguments.done',
        item_id: 'fc_1',
        output_index: 0,
        arguments: '{"path":"a.md"}',
      },
      {
        type: 'response.output_item.added',
        output_index: 1,
        item: {
          type: 'function_call',
          call_id: 'call_2',
          name: 'list_files',
          arguments: '{"dir":"."}',
        },
      },
      {
        // Initial arguments were already emitted on output_item.added: must be skipped.
        type: 'response.function_call_arguments.done',
        item_id: 'fc_2',
        output_index: 1,
        arguments: '{"dir":"."}',
      },
      {
        type: 'response.output_item.added',
        output_index: 2,
        item: {
          type: 'function_call',
          call_id: 'call_3',
          name: 'stat_file',
          arguments: '',
        },
      },
      {
        // No prior deltas or initial arguments for output_index 2: must be emitted.
        type: 'response.function_call_arguments.done',
        item_id: 'fc_3',
        output_index: 2,
        arguments: '{"path":"b.md"}',
      },
      {
        // Unknown output_index with no prior output_item.added metadata.
        type: 'response.function_call_arguments.done',
        item_id: 'fc_4',
        output_index: 3,
        arguments: '{}',
      },
      {
        type: 'response.completed',
        response: { output: [] },
      },
    ])

    expect(chunks.slice(0, -1).map((c) => c.choices[0].delta)).toEqual([
      {
        tool_calls: [
          {
            index: 0,
            id: 'call_1',
            type: 'function',
            function: { name: 'read_file' },
          },
        ],
      },
      {
        tool_calls: [
          {
            index: 0,
            id: 'call_1',
            type: 'function',
            function: { name: 'read_file', arguments: '{"path":' },
          },
        ],
      },
      {
        tool_calls: [
          {
            index: 0,
            id: 'call_1',
            type: 'function',
            function: { name: 'read_file', arguments: '"a.md"}' },
          },
        ],
      },
      {
        tool_calls: [
          {
            index: 1,
            id: 'call_2',
            type: 'function',
            function: { name: 'list_files', arguments: '{"dir":"."}' },
          },
        ],
      },
      {
        tool_calls: [
          {
            index: 2,
            id: 'call_3',
            type: 'function',
            function: { name: 'stat_file' },
          },
        ],
      },
      {
        tool_calls: [
          {
            index: 2,
            id: 'call_3',
            type: 'function',
            function: { name: 'stat_file', arguments: '{"path":"b.md"}' },
          },
        ],
      },
      {
        tool_calls: [
          {
            index: 3,
            id: undefined,
            type: 'function',
            function: { arguments: '{}' },
          },
        ],
      },
    ])
  })

  it('streams compaction from output_item.done and suppresses duplicate compaction on completed', async () => {
    const chunks = await collectStream([
      createdEvent,
      {
        type: 'response.output_item.done',
        item: { type: 'compaction', id: 'cmp_1', encrypted_content: 'enc_1' },
      },
      {
        type: 'response.completed',
        response: {
          output: [
            { type: 'compaction', id: 'cmp_1', encrypted_content: 'enc_1' },
          ],
        },
      },
    ])

    expect(chunks).toEqual([
      {
        id: 'resp_123',
        created: 1700000000,
        model: 'gpt-5-codex',
        object: 'chat.completion.chunk',
        choices: [
          {
            finish_reason: null,
            delta: {
              providerMetadata: {
                openai: {
                  compaction: {
                    type: 'compaction',
                    id: 'cmp_1',
                    encrypted_content: 'enc_1',
                  },
                  endpoint,
                },
              },
            },
          },
        ],
      },
      {
        id: 'resp_123',
        created: 1700000000,
        model: 'gpt-5-codex',
        object: 'chat.completion.chunk',
        choices: [{ finish_reason: 'stop', delta: {} }],
      },
    ])
  })

  it('extracts compaction on response.completed when not emitted earlier and respects clientCompaction', async () => {
    const serverChunks = await collectStream([
      createdEvent,
      {
        type: 'response.completed',
        response: {
          output: [{ type: 'compaction', encrypted_content: 'enc_2' }],
        },
      },
    ])

    expect(serverChunks).toEqual([
      {
        id: 'resp_123',
        created: 1700000000,
        model: 'gpt-5-codex',
        object: 'chat.completion.chunk',
        choices: [
          {
            finish_reason: 'stop',
            delta: {
              providerMetadata: {
                openai: {
                  compaction: {
                    type: 'compaction',
                    encrypted_content: 'enc_2',
                  },
                  endpoint,
                },
              },
            },
          },
        ],
      },
    ])

    const clientChunks = await collectStream(
      [
        createdEvent,
        {
          type: 'response.output_item.done',
          item: { type: 'compaction', encrypted_content: 'enc_3' },
        },
        {
          type: 'response.completed',
          response: {
            output: [{ type: 'compaction', encrypted_content: 'enc_3' }],
          },
        },
      ],
      { clientCompaction: true },
    )

    expect(clientChunks).toEqual([
      {
        id: 'resp_123',
        created: 1700000000,
        model: 'gpt-5-codex',
        object: 'chat.completion.chunk',
        choices: [{ finish_reason: 'stop', delta: {} }],
      },
    ])
  })

  it('emits finish_reason length and usage on response.incomplete', async () => {
    const chunks = await collectStream([
      createdEvent,
      {
        type: 'response.incomplete',
        response: {
          usage: {
            input_tokens: 50,
            output_tokens: 100,
            total_tokens: 150,
          },
        },
      },
    ])

    expect(chunks).toEqual([
      {
        id: 'resp_123',
        created: 1700000000,
        model: 'gpt-5-codex',
        object: 'chat.completion.chunk',
        choices: [{ finish_reason: 'length', delta: {} }],
        usage: {
          prompt_tokens: 50,
          completion_tokens: 100,
          total_tokens: 150,
        },
      },
    ])
  })

  it('completes partial initial tool-call arguments on function_call_arguments.done without duplicating prefix', async () => {
    const chunks = await collectStream([
      createdEvent,
      {
        type: 'response.output_item.added',
        output_index: 0,
        item: {
          type: 'function_call',
          call_id: 'call_partial',
          name: 'search_notes',
          arguments: '{"query":"obs',
        },
      },
      {
        type: 'response.function_call_arguments.done',
        item_id: 'fc_partial',
        output_index: 0,
        arguments: '{"query":"obsidian","limit":5}',
      },
      {
        type: 'response.completed',
        response: { output: [] },
      },
    ])

    expect(chunks.slice(0, -1).map((c) => c.choices[0].delta)).toEqual([
      {
        tool_calls: [
          {
            index: 0,
            id: 'call_partial',
            type: 'function',
            function: { name: 'search_notes', arguments: '{"query":"obs' },
          },
        ],
      },
      {
        tool_calls: [
          {
            index: 0,
            id: 'call_partial',
            type: 'function',
            function: {
              name: 'search_notes',
              arguments: 'idian","limit":5}',
            },
          },
        ],
      },
    ])

    const combinedArguments = chunks
      .flatMap((c) => c.choices[0].delta.tool_calls ?? [])
      .map((tc) => tc.function?.arguments ?? '')
      .join('')
    expect(combinedArguments).toBe('{"query":"obsidian","limit":5}')
  })

  it('recovers text, reasoning summary, and tool calls that only appear in terminal response snapshots', async () => {
    const completedChunks = await collectStream([
      createdEvent,
      {
        type: 'response.completed',
        response: {
          output: [
            {
              type: 'reasoning',
              id: 'rs_snap',
              summary: [{ type: 'summary_text', text: 'Snapshot summary' }],
            },
            {
              type: 'message',
              role: 'assistant',
              content: [{ type: 'output_text', text: 'Snapshot text' }],
            },
            {
              type: 'function_call',
              call_id: 'call_snap',
              name: 'read_file',
              arguments: '{"path":"note.md"}',
            },
          ],
        },
      },
    ])

    expect(completedChunks).toEqual([
      {
        id: 'resp_123',
        created: 1700000000,
        model: 'gpt-5-codex',
        object: 'chat.completion.chunk',
        choices: [
          {
            finish_reason: 'stop',
            delta: {
              role: 'assistant',
              content: 'Snapshot text',
              reasoning: 'Snapshot summary',
              tool_calls: [
                {
                  index: 2,
                  id: 'call_snap',
                  type: 'function',
                  function: {
                    name: 'read_file',
                    arguments: '{"path":"note.md"}',
                  },
                },
              ],
            },
          },
        ],
      },
    ])

    const incompleteChunks = await collectStream([
      createdEvent,
      {
        type: 'response.incomplete',
        response: {
          output_text: 'Incomplete snapshot text',
          output: [
            {
              type: 'function_call',
              call_id: 'call_inc',
              name: 'list_files',
              arguments: '{"dir":"."}',
            },
          ],
        },
      },
    ])

    expect(incompleteChunks).toEqual([
      {
        id: 'resp_123',
        created: 1700000000,
        model: 'gpt-5-codex',
        object: 'chat.completion.chunk',
        choices: [
          {
            finish_reason: 'length',
            delta: {
              role: 'assistant',
              content: 'Incomplete snapshot text',
              tool_calls: [
                {
                  index: 0,
                  id: 'call_inc',
                  type: 'function',
                  function: {
                    name: 'list_files',
                    arguments: '{"dir":"."}',
                  },
                },
              ],
            },
          },
        ],
      },
    ])
  })

  it('throws ResponseStreamError on error, response.failed, and premature stream end', async () => {
    await expect(
      collectStream([
        createdEvent,
        {
          type: 'error',
          message: 'Rate limited',
          code: 'rate_limit_exceeded',
          param: 'model',
        },
      ]),
    ).rejects.toMatchObject({
      name: 'ResponseStreamError',
      message: 'Rate limited',
      code: 'rate_limit_exceeded',
      param: 'model',
    })

    await expect(
      collectStream([
        createdEvent,
        {
          type: 'response.failed',
          response: {
            error: {
              message: 'Server failure',
              code: 'server_error',
            },
          },
        },
      ]),
    ).rejects.toMatchObject({
      name: 'ResponseStreamError',
      message: 'Server failure',
      code: 'server_error',
    })

    await expect(
      collectStream([
        createdEvent,
        {
          type: 'response.output_text.delta',
          item_id: 'msg_1',
          delta: 'partial',
        },
      ]),
    ).rejects.toThrow(
      new ResponseStreamError('Response stream ended before completion'),
    )
  })
})

describe('generateResponse', () => {
  const createdEvent = {
    type: 'response.created',
    response: {
      id: 'resp_456',
      created_at: 1700000100,
      model: 'gpt-5-codex',
    },
  }

  it('aggregates text deltas, multi-part reasoning summaries, and usage', async () => {
    const { response } = await collectGenerate([
      createdEvent,
      {
        type: 'response.output_item.added',
        output_index: 0,
        item: { type: 'message', role: 'assistant', content: [] },
      },
      {
        type: 'response.reasoning_summary_text.delta',
        item_id: 'rs_1',
        summary_index: 0,
        delta: 'Step 1. ',
      },
      {
        // Duplicate of rs_1/0 delta: must be skipped.
        type: 'response.reasoning_summary_text.done',
        item_id: 'rs_1',
        summary_index: 0,
        text: 'Step 1. ',
      },
      {
        // Second summary part with done-only text: must be appended.
        type: 'response.reasoning_summary_text.done',
        item_id: 'rs_1',
        summary_index: 1,
        text: 'Step 2.',
      },
      {
        type: 'response.output_text.delta',
        item_id: 'msg_1',
        delta: 'Hello ',
      },
      {
        type: 'response.output_text.delta',
        item_id: 'msg_1',
        delta: 'world',
      },
      {
        type: 'response.completed',
        response: {
          output: [],
          usage: {
            input_tokens: 100,
            output_tokens: 25,
            total_tokens: 125,
            input_tokens_details: {
              cached_tokens: 40,
              cache_write_tokens: 10,
            },
          },
        },
      },
    ])

    expect(response).toEqual({
      id: 'resp_456',
      created: 1700000100,
      model: 'gpt-5-codex',
      object: 'chat.completion',
      choices: [
        {
          finish_reason: 'stop',
          message: {
            role: 'assistant',
            content: 'Hello world',
            reasoning: 'Step 1. Step 2.',
          },
        },
      ],
      usage: {
        prompt_tokens: 100,
        completion_tokens: 25,
        total_tokens: 125,
        cache_read_tokens: 40,
        cache_write_tokens: 10,
      },
    })
  })

  it('tolerates response.reasoning_text.delta without content_part.added and keeps reasoning summary', async () => {
    const { response } = await collectGenerate([
      createdEvent,
      {
        type: 'response.output_item.added',
        output_index: 0,
        item: { type: 'reasoning', id: 'rs_1', summary: [] },
      },
      {
        type: 'response.reasoning_text.delta',
        item_id: 'rs_1',
        output_index: 0,
        content_index: 0,
        delta: 'internal chain of thought',
      },
      {
        type: 'response.reasoning_summary_text.delta',
        item_id: 'rs_1',
        summary_index: 0,
        delta: 'Concise summary',
      },
      {
        type: 'response.output_text.delta',
        item_id: 'msg_1',
        delta: 'Answer',
      },
      {
        type: 'response.completed',
        response: { output: [] },
      },
    ])

    expect(response).toEqual({
      id: 'resp_456',
      created: 1700000100,
      model: 'gpt-5-codex',
      object: 'chat.completion',
      choices: [
        {
          finish_reason: 'stop',
          message: {
            role: 'assistant',
            content: 'Answer',
            reasoning: 'Concise summary',
          },
        },
      ],
    })
  })

  it('aggregates tool calls ordered by numeric index without duplicating initial arguments', async () => {
    const { response } = await collectGenerate([
      createdEvent,
      {
        type: 'response.output_item.added',
        output_index: 2,
        item: {
          type: 'function_call',
          call_id: 'call_3',
          name: 'stat_file',
          arguments: '',
        },
      },
      {
        type: 'response.function_call_arguments.done',
        item_id: 'fc_3',
        output_index: 2,
        arguments: '{"path":"b.md"}',
      },
      {
        type: 'response.output_item.added',
        output_index: 0,
        item: {
          type: 'function_call',
          call_id: 'call_1',
          name: 'read_file',
          arguments: '',
        },
      },
      {
        type: 'response.function_call_arguments.delta',
        item_id: 'fc_1',
        output_index: 0,
        delta: '{"path":',
      },
      {
        type: 'response.function_call_arguments.delta',
        item_id: 'fc_1',
        output_index: 0,
        delta: '"a.md"}',
      },
      {
        type: 'response.function_call_arguments.done',
        item_id: 'fc_1',
        output_index: 0,
        arguments: '{"path":"a.md"}',
      },
      {
        type: 'response.output_item.added',
        output_index: 1,
        item: {
          type: 'function_call',
          call_id: 'call_2',
          name: 'list_files',
          arguments: '{"dir":"."}',
        },
      },
      {
        type: 'response.function_call_arguments.done',
        item_id: 'fc_2',
        output_index: 1,
        arguments: '{"dir":"."}',
      },
      {
        type: 'response.completed',
        response: { output: [] },
      },
    ])

    expect(response.choices[0].message.tool_calls).toEqual([
      {
        id: 'call_1',
        type: 'function',
        function: { name: 'read_file', arguments: '{"path":"a.md"}' },
      },
      {
        id: 'call_2',
        type: 'function',
        function: { name: 'list_files', arguments: '{"dir":"."}' },
      },
      {
        id: 'call_3',
        type: 'function',
        function: { name: 'stat_file', arguments: '{"path":"b.md"}' },
      },
    ])
  })

  it('captures server compaction from output_item.done or response.completed and suppresses it for clientCompaction', async () => {
    const { response: fromDone } = await collectGenerate([
      createdEvent,
      {
        type: 'response.output_item.done',
        item: { type: 'compaction', id: 'cmp_1', encrypted_content: 'enc_1' },
      },
      {
        type: 'response.completed',
        response: {
          output: [
            { type: 'compaction', id: 'cmp_2', encrypted_content: 'enc_2' },
          ],
        },
      },
    ])

    expect(fromDone.choices[0].message.providerMetadata).toEqual({
      openai: {
        compaction: {
          type: 'compaction',
          id: 'cmp_1',
          encrypted_content: 'enc_1',
        },
        endpoint,
      },
    })

    const { response: fromCompleted } = await collectGenerate([
      createdEvent,
      {
        type: 'response.completed',
        response: {
          output: [{ type: 'compaction', encrypted_content: 'enc_2' }],
        },
      },
    ])

    expect(fromCompleted.choices[0].message.providerMetadata).toEqual({
      openai: {
        compaction: {
          type: 'compaction',
          encrypted_content: 'enc_2',
        },
        endpoint,
      },
    })

    const { response: clientCompacted } = await collectGenerate(
      [
        createdEvent,
        {
          type: 'response.output_item.done',
          item: { type: 'compaction', encrypted_content: 'enc_3' },
        },
        {
          type: 'response.completed',
          response: {
            output: [{ type: 'compaction', encrypted_content: 'enc_3' }],
          },
        },
      ],
      { clientCompaction: true },
    )

    expect(clientCompacted.choices[0].message.providerMetadata).toBeUndefined()
  })

  it('returns finish_reason length and usage on response.incomplete', async () => {
    const { response } = await collectGenerate([
      createdEvent,
      {
        type: 'response.output_text.delta',
        item_id: 'msg_1',
        delta: 'Truncated',
      },
      {
        type: 'response.incomplete',
        response: {
          usage: {
            input_tokens: 50,
            output_tokens: 100,
            total_tokens: 150,
          },
        },
      },
    ])

    expect(response).toEqual({
      id: 'resp_456',
      created: 1700000100,
      model: 'gpt-5-codex',
      object: 'chat.completion',
      choices: [
        {
          finish_reason: 'length',
          message: {
            role: 'assistant',
            content: 'Truncated',
          },
        },
      ],
      usage: {
        prompt_tokens: 50,
        completion_tokens: 100,
        total_tokens: 150,
      },
    })
  })

  it('succeeds with fallback metadata when response.created is omitted', async () => {
    const { response } = await collectGenerate([
      {
        type: 'response.output_text.delta',
        item_id: 'item_text_1',
        delta: 'Hi!',
      },
      {
        type: 'response.completed',
        response: { output: [] },
      },
    ])

    expect(response).toMatchObject({
      id: 'codex-response',
      model: 'fallback-model',
      object: 'chat.completion',
      choices: [
        {
          finish_reason: 'stop',
          message: {
            role: 'assistant',
            content: 'Hi!',
          },
        },
      ],
    })
    expect(typeof response.created).toBe('number')
  })

  it('forwards AbortSignal to fetchFn', async () => {
    const controller = new AbortController()
    const { fetchFn } = await collectGenerate(
      [
        createdEvent,
        {
          type: 'response.completed',
          response: { output: [] },
        },
      ],
      { options: { signal: controller.signal } },
    )

    expect(fetchFn).toHaveBeenCalledWith(
      endpoint,
      expect.objectContaining({
        method: 'POST',
        signal: controller.signal,
      }),
    )
  })

  it('reconciles partial and mismatched initial tool-call arguments to exact completed arguments', async () => {
    const { response } = await collectGenerate([
      createdEvent,
      {
        // Partial initial arguments completed by function_call_arguments.done
        type: 'response.output_item.added',
        output_index: 0,
        item: {
          type: 'function_call',
          call_id: 'call_partial',
          name: 'search_notes',
          arguments: '{"query":"obs',
        },
      },
      {
        type: 'response.function_call_arguments.done',
        item_id: 'fc_0',
        output_index: 0,
        arguments: '{"query":"obsidian","limit":5}',
      },
      {
        // Partial initial arguments + intermediate delta + final done suffix
        type: 'response.output_item.added',
        output_index: 1,
        item: {
          type: 'function_call',
          call_id: 'call_mixed',
          name: 'edit_note',
          arguments: '{"path":"a.md",',
        },
      },
      {
        type: 'response.function_call_arguments.delta',
        item_id: 'fc_1',
        output_index: 1,
        delta: '"line":2',
      },
      {
        type: 'response.function_call_arguments.done',
        item_id: 'fc_1',
        output_index: 1,
        arguments: '{"path":"a.md","line":2,"text":"ok"}',
      },
      {
        // Non-prefix placeholder initial arguments overridden by done arguments
        type: 'response.output_item.added',
        output_index: 2,
        item: {
          type: 'function_call',
          call_id: 'call_override',
          name: 'read_file',
          arguments: '{}',
        },
      },
      {
        type: 'response.function_call_arguments.done',
        item_id: 'fc_2',
        output_index: 2,
        arguments: '{"path":"README.md"}',
      },
      {
        type: 'response.completed',
        response: { output: [] },
      },
    ])

    expect(response.choices[0].message.tool_calls).toEqual([
      {
        id: 'call_partial',
        type: 'function',
        function: {
          name: 'search_notes',
          arguments: '{"query":"obsidian","limit":5}',
        },
      },
      {
        id: 'call_mixed',
        type: 'function',
        function: {
          name: 'edit_note',
          arguments: '{"path":"a.md","line":2,"text":"ok"}',
        },
      },
      {
        id: 'call_override',
        type: 'function',
        function: {
          name: 'read_file',
          arguments: '{"path":"README.md"}',
        },
      },
    ])
  })

  it('recovers and finalizes text, reasoning summary, and tool calls from terminal completed/incomplete snapshots', async () => {
    const { response: completedSnapshotOnly } = await collectGenerate([
      {
        type: 'response.completed',
        response: {
          id: 'resp_snap_1',
          created_at: 1700000200,
          model: 'gpt-5-codex',
          output: [
            {
              type: 'reasoning',
              id: 'rs_snap',
              summary: [{ type: 'summary_text', text: 'Final reasoning' }],
            },
            {
              type: 'message',
              role: 'assistant',
              content: [{ type: 'output_text', text: 'Snapshot-only answer' }],
            },
            {
              type: 'function_call',
              call_id: 'call_snap',
              name: 'read_file',
              arguments: '{"path":"final.md"}',
            },
          ],
          usage: {
            input_tokens: 10,
            output_tokens: 20,
            total_tokens: 30,
          },
        },
      },
    ])

    expect(completedSnapshotOnly).toEqual({
      id: 'resp_snap_1',
      created: 1700000200,
      model: 'gpt-5-codex',
      object: 'chat.completion',
      choices: [
        {
          finish_reason: 'stop',
          message: {
            role: 'assistant',
            content: 'Snapshot-only answer',
            reasoning: 'Final reasoning',
            tool_calls: [
              {
                id: 'call_snap',
                type: 'function',
                function: {
                  name: 'read_file',
                  arguments: '{"path":"final.md"}',
                },
              },
            ],
          },
        },
      ],
      usage: {
        prompt_tokens: 10,
        completion_tokens: 20,
        total_tokens: 30,
      },
    })

    const { response: incompleteSnapshotOnly } = await collectGenerate([
      createdEvent,
      {
        type: 'response.incomplete',
        response: {
          output_text: 'Truncated snapshot text',
          output: [
            {
              type: 'function_call',
              call_id: 'call_inc',
              name: 'list_files',
              arguments: '{"dir":"notes"}',
            },
          ],
        },
      },
    ])

    expect(incompleteSnapshotOnly).toEqual({
      id: 'resp_456',
      created: 1700000100,
      model: 'gpt-5-codex',
      object: 'chat.completion',
      choices: [
        {
          finish_reason: 'length',
          message: {
            role: 'assistant',
            content: 'Truncated snapshot text',
            tool_calls: [
              {
                id: 'call_inc',
                type: 'function',
                function: {
                  name: 'list_files',
                  arguments: '{"dir":"notes"}',
                },
              },
            ],
          },
        },
      ],
    })

    // Terminal snapshot finalizes text and tool-call arguments even if earlier events were partial
    const { response: finalizedFromSnapshot } = await collectGenerate([
      createdEvent,
      {
        type: 'response.output_text.delta',
        item_id: 'msg_1',
        delta: 'Draft',
      },
      {
        type: 'response.output_item.added',
        output_index: 0,
        item: {
          type: 'function_call',
          call_id: 'call_final',
          name: 'read_file',
          arguments: '{"path":"par',
        },
      },
      {
        type: 'response.completed',
        response: {
          output: [
            {
              type: 'message',
              role: 'assistant',
              content: [{ type: 'output_text', text: 'Finalized text' }],
            },
            {
              type: 'function_call',
              call_id: 'call_final',
              name: 'read_file',
              arguments: '{"path":"partial-fixed.md"}',
            },
          ],
        },
      },
    ])

    expect(finalizedFromSnapshot.choices[0].message).toEqual({
      role: 'assistant',
      content: 'Finalized text',
      tool_calls: [
        {
          id: 'call_final',
          type: 'function',
          function: {
            name: 'read_file',
            arguments: '{"path":"partial-fixed.md"}',
          },
        },
      ],
    })
  })

  it('throws ResponseStreamError on error, response.failed, partial EOF, and empty EOF', async () => {
    await expect(
      collectGenerate([
        createdEvent,
        {
          type: 'error',
          message: 'Rate limited',
          code: 'rate_limit_exceeded',
          param: 'model',
        },
      ]),
    ).rejects.toMatchObject({
      name: 'ResponseStreamError',
      message: 'Rate limited',
      code: 'rate_limit_exceeded',
      param: 'model',
    })

    await expect(
      collectGenerate([
        createdEvent,
        {
          type: 'response.failed',
          response: {
            error: {
              message: 'Server failure',
              code: 'server_error',
            },
          },
        },
      ]),
    ).rejects.toMatchObject({
      name: 'ResponseStreamError',
      message: 'Server failure',
      code: 'server_error',
    })

    await expect(
      collectGenerate([
        createdEvent,
        {
          type: 'response.output_text.delta',
          item_id: 'msg_1',
          delta: 'partial',
        },
      ]),
    ).rejects.toThrow(
      new ResponseStreamError('Response stream ended before completion'),
    )

    await expect(collectGenerate([])).rejects.toThrow(
      new ResponseStreamError('Response stream ended before completion'),
    )
  })
})
