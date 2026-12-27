import Anthropic from '@anthropic-ai/sdk'
import OpenAI from 'openai'

import { ChatModel } from '../../types/chat-model.types'
import {
  LLMRequestNonStreaming,
  LLMRequestStreaming,
} from '../../types/llm/request'
import {
  LLMResponseNonStreaming,
  LLMResponseStreaming,
} from '../../types/llm/response'

import { AnthropicProvider } from './anthropic'
import { MODEL_LIMIT_NEGATIVE_CACHE_TTL_MS } from './base'
import { DeepSeekStudioProvider } from './deepseekStudioProvider'
import {
  LLMAPIKeyInvalidException,
  LLMAPIKeyNotSetException,
  LLMBaseUrlNotSetException,
} from './exception'
import { GeminiProvider } from './gemini'
import { OpenAIAuthenticatedProvider } from './openai'
import { OpenAICompatibleProvider } from './openaiCompatibleProvider'
import { PerplexityProvider } from './perplexityProvider'
import { XaiProvider } from './xaiProvider'

const nonStreamingRequest: LLMRequestNonStreaming = {
  model: 'test-model',
  messages: [
    { role: 'system', content: 'Be helpful.' },
    { role: 'user', content: 'Hello' },
  ],
  max_tokens: 256,
  temperature: 0.5,
}

const streamingRequest: LLMRequestStreaming = {
  ...nonStreamingRequest,
  stream: true,
}

const wrongModel: ChatModel = {
  providerType: 'ollama',
  providerId: 'ollama',
  id: 'ollama-model',
  model: 'llama3',
}

const mockNonStreamingResponse: LLMResponseNonStreaming = {
  id: 'resp-1',
  choices: [
    {
      finish_reason: 'stop',
      message: { role: 'assistant', content: 'Hi' },
    },
  ],
  created: 0,
  model: 'test-model',
  object: 'chat.completion',
}

async function* emptyStream(): AsyncIterable<LLMResponseStreaming> {
  // empty stream for adapter stubs
}

describe('AnthropicProvider', () => {
  const model: ChatModel = {
    providerType: 'anthropic',
    providerId: 'anthropic-test',
    id: 'claude-test',
    model: 'claude-sonnet-4-5',
  }

  const createProvider = (apiKey?: string) =>
    new AnthropicProvider({
      type: 'anthropic',
      id: 'anthropic-test',
      apiKey,
    })

  it('rejects non-anthropic models on both paths', async () => {
    const provider = createProvider('sk-ant-test')

    await expect(
      provider.generateResponse(wrongModel, nonStreamingRequest),
    ).rejects.toThrow('Model is not a Anthropic model')
    await expect(
      provider.streamResponse(wrongModel, streamingRequest),
    ).rejects.toThrow('Model is not a Anthropic model')
  })

  it('throws LLMAPIKeyNotSetException when API key is missing on both paths', async () => {
    const provider = createProvider('')

    await expect(
      provider.generateResponse(model, nonStreamingRequest),
    ).rejects.toThrow(LLMAPIKeyNotSetException)
    await expect(
      provider.generateResponse(model, nonStreamingRequest),
    ).rejects.toThrow(
      'Provider anthropic-test API key is missing. Please set it in settings menu.',
    )

    await expect(
      provider.streamResponse(model, streamingRequest),
    ).rejects.toThrow(LLMAPIKeyNotSetException)
    await expect(
      provider.streamResponse(model, streamingRequest),
    ).rejects.toThrow(
      'Provider anthropic-test API key is missing. Please set it in settings menu.',
    )
  })

  it('maps Anthropic.AuthenticationError on both generateResponse and streamResponse', async () => {
    const provider = createProvider('sk-ant-bad')
    const authError = new Anthropic.AuthenticationError(
      401,
      { error: { message: 'invalid x-api-key' } },
      'invalid x-api-key',
      new Headers(),
    )

    const client = (
      provider as unknown as {
        client: {
          beta: {
            messages: {
              stream: jest.Mock
              create: jest.Mock
            }
          }
        }
      }
    ).client
    client.beta.messages.stream = jest.fn(() => ({
      finalMessage: jest.fn().mockRejectedValue(authError),
    }))
    client.beta.messages.create = jest.fn().mockRejectedValue(authError)

    await expect(
      provider.generateResponse(model, nonStreamingRequest),
    ).rejects.toThrow(
      new LLMAPIKeyInvalidException(
        'Provider anthropic-test API key is invalid. Please update it in settings menu.',
        authError,
      ),
    )

    await expect(
      provider.streamResponse(model, streamingRequest),
    ).rejects.toThrow(
      new LLMAPIKeyInvalidException(
        'Provider anthropic-test API key is invalid. Please update it in settings menu.',
        authError,
      ),
    )
  })

  it('preserves CORS organization guidance on both generateResponse and streamResponse', async () => {
    const provider = createProvider('sk-ant-cors')
    const corsError = new Anthropic.AuthenticationError(
      401,
      {
        error: {
          message: 'CORS requests are not allowed for this Organization',
        },
      },
      'CORS requests are not allowed for this Organization',
      new Headers(),
    )

    const client = (
      provider as unknown as {
        client: {
          beta: {
            messages: {
              stream: jest.Mock
              create: jest.Mock
            }
          }
        }
      }
    ).client
    client.beta.messages.stream = jest.fn(() => ({
      finalMessage: jest.fn().mockRejectedValue(corsError),
    }))
    client.beta.messages.create = jest.fn().mockRejectedValue(corsError)

    for (const run of [
      () => provider.generateResponse(model, nonStreamingRequest),
      () => provider.streamResponse(model, streamingRequest),
    ]) {
      await expect(run()).rejects.toThrow(LLMAPIKeyInvalidException)
      await expect(run()).rejects.toThrow(
        'Provider anthropic-test is experiencing a CORS issue.',
      )
      await expect(run()).rejects.toThrow(
        'https://console.anthropic.com/settings/organization',
      )
    }
  })

  it('passes compaction=false for generateResponse and compaction=true for streamResponse', async () => {
    const provider = createProvider('sk-ant-valid')
    const buildRequestSpy = jest.spyOn(AnthropicProvider, 'buildRequest')
    const client = (
      provider as unknown as {
        client: {
          beta: {
            messages: {
              stream: jest.Mock
              create: jest.Mock
            }
          }
        }
      }
    ).client

    client.beta.messages.stream = jest.fn(() => ({
      finalMessage: jest.fn().mockResolvedValue({
        id: 'msg-1',
        model: 'claude-sonnet-4-5',
        role: 'assistant',
        content: [{ type: 'text', text: 'Hello!', citations: null }],
        stop_reason: 'end_turn',
        usage: {
          input_tokens: 10,
          output_tokens: 5,
          cache_creation_input_tokens: null,
          cache_read_input_tokens: null,
          iterations: null,
        },
      }),
    }))
    client.beta.messages.create = jest.fn().mockResolvedValue(
      (async function* () {
        // empty SDK stream
      })(),
    )

    await provider.generateResponse(model, nonStreamingRequest)
    await provider.streamResponse(model, streamingRequest)

    expect(buildRequestSpy).toHaveBeenNthCalledWith(
      1,
      model,
      nonStreamingRequest,
      expect.any(Number),
      false,
    )
    expect(buildRequestSpy).toHaveBeenNthCalledWith(
      2,
      model,
      streamingRequest,
      expect.any(Number),
      true,
    )
    expect(client.beta.messages.create).toHaveBeenCalledWith(
      expect.objectContaining({
        stream: true,
        context_management: {
          edits: [{ type: 'compact_20260112' }],
        },
      }),
      expect.objectContaining({
        headers: { 'anthropic-beta': 'compact-2026-01-12' },
      }),
    )

    buildRequestSpy.mockRestore()
  })

  it('serializes compaction blocks with cache breakpoints and omits earlier messages', () => {
    const anthropicModel: ChatModel & { providerType: 'anthropic' } = {
      providerType: 'anthropic',
      providerId: 'anthropic-test',
      id: 'claude-test',
      model: 'claude-sonnet-4-5',
      adaptive_thinking: { effort: 'high' },
    }

    const { body, headers } = AnthropicProvider.buildRequest(
      anthropicModel,
      {
        model: 'claude-sonnet-4-5',
        messages: [
          { role: 'user', content: 'Old turn before compaction' },
          {
            role: 'assistant',
            content: 'Continued after summary',
            providerMetadata: {
              anthropic: {
                compaction: {
                  type: 'compaction',
                  content: '<summary>Prior context</summary>',
                },
              },
            },
          },
          { role: 'user', content: 'Follow-up question' },
        ],
        tools: [
          {
            type: 'function',
            function: {
              name: 'lookup_note',
              description: 'Read a note',
              parameters: { type: 'object', properties: {} },
            },
          },
        ],
      },
      4096,
      true,
    )

    expect(headers).toEqual({ 'anthropic-beta': 'compact-2026-01-12' })
    expect(body.thinking).toEqual({ type: 'adaptive', display: 'summarized' })
    expect(body.output_config).toEqual({ effort: 'high' })
    expect(body.context_management).toEqual({
      edits: [
        {
          type: 'compact_20260112',
          instructions: expect.stringContaining('<summary></summary>'),
        },
      ],
    })
    expect(body.messages).toEqual([
      {
        role: 'assistant',
        content: [
          {
            type: 'compaction',
            content: '<summary>Prior context</summary>',
            cache_control: { type: 'ephemeral' },
          },
          {
            type: 'text',
            text: 'Continued after summary',
            cache_control: { type: 'ephemeral' },
          },
        ],
      },
      {
        role: 'user',
        content: [
          {
            type: 'text',
            text: 'Follow-up question',
            cache_control: { type: 'ephemeral' },
          },
        ],
      },
    ])
  })

  it('streams compaction deltas and aggregates BetaUsage.iterations', async () => {
    const provider = createProvider('sk-ant-valid')
    const client = (
      provider as unknown as {
        client: {
          beta: {
            messages: {
              create: jest.Mock
            }
          }
        }
      }
    ).client

    client.beta.messages.create = jest.fn().mockResolvedValue(
      (async function* () {
        yield {
          type: 'message_start',
          message: {
            id: 'msg-compact-1',
            model: 'claude-sonnet-4-5',
            role: 'assistant',
            content: [],
            stop_reason: null,
            stop_sequence: null,
            type: 'message',
            usage: {
              input_tokens: 100,
              output_tokens: 1,
              cache_creation_input_tokens: 20,
              cache_read_input_tokens: 30,
              iterations: null,
            },
          },
        }
        yield {
          type: 'content_block_start',
          index: 0,
          content_block: {
            type: 'compaction',
            content: null,
            encrypted_content: null,
          },
        }
        yield {
          type: 'content_block_delta',
          index: 0,
          delta: {
            type: 'compaction_delta',
            content: '<summary>Compacted history</summary>',
            encrypted_content: null,
          },
        }
        yield {
          type: 'content_block_stop',
          index: 0,
        }
        yield {
          type: 'content_block_delta',
          index: 1,
          delta: {
            type: 'text_delta',
            text: 'Answer',
          },
        }
        yield {
          type: 'message_delta',
          context_management: null,
          delta: {
            container: null,
            stop_details: null,
            stop_reason: 'end_turn',
            stop_sequence: null,
          },
          usage: {
            input_tokens: 100,
            output_tokens: 15,
            cache_creation_input_tokens: 20,
            cache_read_input_tokens: 30,
            fallback_credit: null,
            output_tokens_details: null,
            server_tool_use: null,
            iterations: [
              {
                type: 'compaction',
                input_tokens: 500,
                output_tokens: 40,
                cache_creation: null,
                cache_creation_input_tokens: 50,
                cache_read_input_tokens: 60,
              },
              {
                type: 'message',
                input_tokens: 100,
                output_tokens: 15,
                cache_creation: null,
                cache_creation_input_tokens: 20,
                cache_read_input_tokens: 30,
                model: 'claude-sonnet-4-5',
              },
            ],
          },
        }
      })(),
    )

    const stream = await provider.streamResponse(model, streamingRequest)
    const chunks: LLMResponseStreaming[] = []
    for await (const chunk of stream) {
      chunks.push(chunk)
    }

    expect(chunks).toEqual([
      {
        id: 'msg-compact-1',
        choices: [
          {
            finish_reason: null,
            delta: {
              providerMetadata: {
                anthropic: {
                  compaction: {
                    type: 'compaction',
                    content: '<summary>Compacted history</summary>',
                  },
                },
              },
            },
          },
        ],
        object: 'chat.completion.chunk',
        model: 'claude-sonnet-4-5',
      },
      {
        id: 'msg-compact-1',
        choices: [
          {
            finish_reason: null,
            delta: {
              content: 'Answer',
            },
          },
        ],
        object: 'chat.completion.chunk',
        model: 'claude-sonnet-4-5',
      },
      {
        id: 'msg-compact-1',
        choices: [],
        object: 'chat.completion.chunk',
        model: 'claude-sonnet-4-5',
        usage: {
          prompt_tokens: 760,
          completion_tokens: 55,
          total_tokens: 815,
          cache_read_tokens: 90,
          cache_write_tokens: 70,
        },
      },
    ])
  })

  it('reads ModelInfo.max_tokens via client.models.retrieve when max_tokens is omitted', async () => {
    const provider = createProvider('sk-ant-valid')
    const lookupModel: ChatModel = {
      providerType: 'anthropic',
      providerId: 'anthropic-test',
      id: 'claude-lookup',
      model: 'claude-custom-lookup-model',
    }
    const client = (
      provider as unknown as {
        client: {
          models: {
            retrieve: jest.Mock
          }
          beta: {
            messages: {
              stream: jest.Mock
            }
          }
        }
      }
    ).client

    client.models.retrieve = jest.fn().mockResolvedValue({
      id: 'claude-custom-lookup-model',
      max_tokens: 32768,
    })
    client.beta.messages.stream = jest.fn(() => ({
      finalMessage: jest.fn().mockResolvedValue({
        id: 'msg-2',
        model: 'claude-custom-lookup-model',
        role: 'assistant',
        content: [{ type: 'text', text: 'OK', citations: null }],
        stop_reason: 'end_turn',
        usage: {
          input_tokens: 5,
          output_tokens: 2,
          cache_creation_input_tokens: null,
          cache_read_input_tokens: null,
          iterations: null,
        },
      }),
    }))

    await provider.generateResponse(lookupModel, {
      model: 'claude-custom-lookup-model',
      messages: [{ role: 'user', content: 'Hi' }],
    })

    expect(client.models.retrieve).toHaveBeenCalledWith(
      'claude-custom-lookup-model',
      undefined,
      expect.objectContaining({
        timeout: 3000,
        maxRetries: 0,
      }),
    )
    expect(client.beta.messages.stream).toHaveBeenCalledWith(
      expect.objectContaining({ max_tokens: 32768 }),
      expect.any(Object),
    )
  })

  it('caches positive max_tokens lookups across requests', async () => {
    const provider = createProvider('sk-ant-valid')
    const lookupModel: ChatModel = {
      providerType: 'anthropic',
      providerId: 'anthropic-test',
      id: 'claude-cache-hit',
      model: 'claude-positive-cache-model',
    }
    const client = (
      provider as unknown as {
        client: {
          models: { retrieve: jest.Mock }
          beta: { messages: { stream: jest.Mock } }
        }
      }
    ).client

    client.models.retrieve = jest.fn().mockResolvedValue({
      id: 'claude-positive-cache-model',
      max_tokens: 32768,
    })
    client.beta.messages.stream = jest.fn(() => ({
      finalMessage: jest.fn().mockResolvedValue({
        id: 'msg-cache',
        model: 'claude-positive-cache-model',
        role: 'assistant',
        content: [{ type: 'text', text: 'OK', citations: null }],
        stop_reason: 'end_turn',
        usage: {
          input_tokens: 5,
          output_tokens: 2,
          cache_creation_input_tokens: null,
          cache_read_input_tokens: null,
          iterations: null,
        },
      }),
    }))

    const request = {
      model: 'claude-positive-cache-model',
      messages: [{ role: 'user' as const, content: 'Hi' }],
    }
    await provider.generateResponse(lookupModel, request)
    await provider.generateResponse(lookupModel, request)

    expect(client.models.retrieve).toHaveBeenCalledTimes(1)
    expect(client.beta.messages.stream).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ max_tokens: 32768 }),
      expect.any(Object),
    )
    expect(client.beta.messages.stream).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ max_tokens: 32768 }),
      expect.any(Object),
    )
  })

  it('falls back to DEFAULT_MAX_TOKENS on failure and retries after negative TTL', async () => {
    let now = 10_000_000
    jest.spyOn(Date, 'now').mockImplementation(() => now)

    const provider = createProvider('sk-ant-valid')
    const lookupModel: ChatModel = {
      providerType: 'anthropic',
      providerId: 'anthropic-test',
      id: 'claude-negative-ttl',
      model: 'claude-negative-ttl-model',
    }
    const client = (
      provider as unknown as {
        client: {
          models: { retrieve: jest.Mock }
          beta: { messages: { stream: jest.Mock } }
        }
      }
    ).client

    client.models.retrieve = jest
      .fn()
      .mockRejectedValueOnce(new Error('network error'))
      .mockResolvedValueOnce({
        id: 'claude-negative-ttl-model',
        max_tokens: 65536,
      })
    client.beta.messages.stream = jest.fn(() => ({
      finalMessage: jest.fn().mockResolvedValue({
        id: 'msg-ttl',
        model: 'claude-negative-ttl-model',
        role: 'assistant',
        content: [{ type: 'text', text: 'OK', citations: null }],
        stop_reason: 'end_turn',
        usage: {
          input_tokens: 5,
          output_tokens: 2,
          cache_creation_input_tokens: null,
          cache_read_input_tokens: null,
          iterations: null,
        },
      }),
    }))

    const request = {
      model: 'claude-negative-ttl-model',
      messages: [{ role: 'user' as const, content: 'Hi' }],
    }

    await provider.generateResponse(lookupModel, request)
    expect(client.models.retrieve).toHaveBeenCalledTimes(1)
    expect(client.beta.messages.stream).toHaveBeenLastCalledWith(
      expect.objectContaining({ max_tokens: 8192 }),
      expect.any(Object),
    )

    now += MODEL_LIMIT_NEGATIVE_CACHE_TTL_MS - 1
    await provider.generateResponse(lookupModel, request)
    expect(client.models.retrieve).toHaveBeenCalledTimes(1)
    expect(client.beta.messages.stream).toHaveBeenLastCalledWith(
      expect.objectContaining({ max_tokens: 8192 }),
      expect.any(Object),
    )

    now += 1
    await provider.generateResponse(lookupModel, request)
    expect(client.models.retrieve).toHaveBeenCalledTimes(2)
    expect(client.beta.messages.stream).toHaveBeenLastCalledWith(
      expect.objectContaining({ max_tokens: 65536 }),
      expect.any(Object),
    )

    jest.restoreAllMocks()
  })

  it('deduplicates concurrent max_tokens lookups for the same unknown model', async () => {
    const provider = createProvider('sk-ant-valid')
    const lookupModel: ChatModel = {
      providerType: 'anthropic',
      providerId: 'anthropic-test',
      id: 'claude-dedup',
      model: 'claude-dedup-model',
    }
    const client = (
      provider as unknown as {
        client: {
          models: { retrieve: jest.Mock }
          beta: { messages: { stream: jest.Mock } }
        }
      }
    ).client

    let resolveRetrieve: (value: {
      id: string
      max_tokens: number
    }) => void = () => {}
    client.models.retrieve = jest.fn(
      () =>
        new Promise<{ id: string; max_tokens: number }>((resolve) => {
          resolveRetrieve = resolve
        }),
    )
    client.beta.messages.stream = jest.fn(() => ({
      finalMessage: jest.fn().mockResolvedValue({
        id: 'msg-dedup',
        model: 'claude-dedup-model',
        role: 'assistant',
        content: [{ type: 'text', text: 'OK', citations: null }],
        stop_reason: 'end_turn',
        usage: {
          input_tokens: 5,
          output_tokens: 2,
          cache_creation_input_tokens: null,
          cache_read_input_tokens: null,
          iterations: null,
        },
      }),
    }))

    const request = {
      model: 'claude-dedup-model',
      messages: [{ role: 'user' as const, content: 'Hi' }],
    }
    const first = provider.generateResponse(lookupModel, request)
    const second = provider.generateResponse(lookupModel, request)

    expect(client.models.retrieve).toHaveBeenCalledTimes(1)
    resolveRetrieve({ id: 'claude-dedup-model', max_tokens: 16384 })
    await Promise.all([first, second])

    expect(client.beta.messages.stream).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ max_tokens: 16384 }),
      expect.any(Object),
    )
    expect(client.beta.messages.stream).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ max_tokens: 16384 }),
      expect.any(Object),
    )
  })

  it('preserves the real model limit for a surviving concurrent chat when the first chat aborts', async () => {
    const provider = createProvider('sk-ant-valid')
    const lookupModel: ChatModel = {
      providerType: 'anthropic',
      providerId: 'anthropic-test',
      id: 'claude-abort-surviving',
      model: 'claude-abort-surviving-model',
    }
    const client = (
      provider as unknown as {
        client: {
          models: { retrieve: jest.Mock }
          beta: { messages: { stream: jest.Mock } }
        }
      }
    ).client

    const controller1 = new AbortController()
    const controller2 = new AbortController()
    let resolveRetrieve: (value: {
      id: string
      max_tokens: number
    }) => void = () => {}
    let retrieveSignal: AbortSignal | undefined
    client.models.retrieve = jest.fn(
      (_id: string, _params: unknown, opts?: { signal?: AbortSignal }) => {
        retrieveSignal = opts?.signal
        return new Promise<{ id: string; max_tokens: number }>(
          (resolve, reject) => {
            resolveRetrieve = resolve
            opts?.signal?.addEventListener(
              'abort',
              () => reject(new Error('Aborted')),
              { once: true },
            )
          },
        )
      },
    )
    client.beta.messages.stream = jest.fn(
      (_body: unknown, opts?: { signal?: AbortSignal }) => ({
        finalMessage: jest.fn().mockImplementation(async () => {
          if (opts?.signal?.aborted) {
            throw new Error('Request aborted')
          }
          return {
            id: 'msg-surviving',
            model: 'claude-abort-surviving-model',
            role: 'assistant',
            content: [{ type: 'text', text: 'OK', citations: null }],
            stop_reason: 'end_turn',
            usage: {
              input_tokens: 5,
              output_tokens: 2,
              cache_creation_input_tokens: null,
              cache_read_input_tokens: null,
              iterations: null,
            },
          }
        }),
      }),
    )

    const request = {
      model: 'claude-abort-surviving-model',
      messages: [{ role: 'user' as const, content: 'Hi' }],
    }
    const firstChat = provider.generateResponse(lookupModel, request, {
      signal: controller1.signal,
    })
    const secondChat = provider.generateResponse(lookupModel, request, {
      signal: controller2.signal,
    })

    expect(client.models.retrieve).toHaveBeenCalledTimes(1)

    // Cancelling the first chat aborts it immediately without cancelling the
    // shared lookup for the still-running second chat.
    controller1.abort()
    await expect(firstChat).rejects.toThrow('Request aborted')
    expect(retrieveSignal?.aborted).toBe(false)

    resolveRetrieve({
      id: 'claude-abort-surviving-model',
      max_tokens: 49152,
    })
    await expect(secondChat).resolves.toMatchObject({ id: 'msg-surviving' })
    expect(client.beta.messages.stream).toHaveBeenLastCalledWith(
      expect.objectContaining({ max_tokens: 49152 }),
      { signal: controller2.signal },
    )
  })

  it('evicts the cache entry and retries immediately when a solo or all concurrent callers abort', async () => {
    const provider = createProvider('sk-ant-valid')
    const lookupModel: ChatModel = {
      providerType: 'anthropic',
      providerId: 'anthropic-test',
      id: 'claude-abort-all',
      model: 'claude-abort-all-model',
    }
    const client = (
      provider as unknown as {
        client: {
          models: { retrieve: jest.Mock }
          beta: { messages: { stream: jest.Mock } }
        }
      }
    ).client

    const controller1 = new AbortController()
    const controller2 = new AbortController()
    let retrieveSignal: AbortSignal | undefined
    client.models.retrieve = jest
      .fn()
      .mockImplementationOnce(
        (_id: string, _params: unknown, opts?: { signal?: AbortSignal }) => {
          retrieveSignal = opts?.signal
          return new Promise((_resolve, reject) => {
            opts?.signal?.addEventListener(
              'abort',
              () => reject(new Error('Aborted')),
              { once: true },
            )
          })
        },
      )
      .mockResolvedValueOnce({
        id: 'claude-abort-all-model',
        max_tokens: 49152,
      })
    client.beta.messages.stream = jest.fn(
      (_body: unknown, opts?: { signal?: AbortSignal }) => ({
        finalMessage: jest.fn().mockImplementation(async () => {
          if (opts?.signal?.aborted) {
            throw new Error('Request aborted')
          }
          return {
            id: 'msg-retry',
            model: 'claude-abort-all-model',
            role: 'assistant',
            content: [{ type: 'text', text: 'OK', citations: null }],
            stop_reason: 'end_turn',
            usage: {
              input_tokens: 5,
              output_tokens: 2,
              cache_creation_input_tokens: null,
              cache_read_input_tokens: null,
              iterations: null,
            },
          }
        }),
      }),
    )

    const request = {
      model: 'claude-abort-all-model',
      messages: [{ role: 'user' as const, content: 'Hi' }],
    }
    const firstChat = provider.generateResponse(lookupModel, request, {
      signal: controller1.signal,
    })
    const secondChat = provider.generateResponse(lookupModel, request, {
      signal: controller2.signal,
    })

    expect(client.models.retrieve).toHaveBeenCalledTimes(1)
    controller1.abort()
    await expect(firstChat).rejects.toThrow('Request aborted')
    expect(retrieveSignal?.aborted).toBe(false)

    controller2.abort()
    await expect(secondChat).rejects.toThrow('Request aborted')
    expect(retrieveSignal?.aborted).toBe(true)

    // Next request retries immediately without waiting for the 60s negative TTL
    await provider.generateResponse(lookupModel, request)
    expect(client.models.retrieve).toHaveBeenCalledTimes(2)
    expect(client.beta.messages.stream).toHaveBeenLastCalledWith(
      expect.objectContaining({ max_tokens: 49152 }),
      { signal: undefined },
    )
  })
})

describe('GeminiProvider', () => {
  const originalFetch = global.fetch

  afterEach(() => {
    global.fetch = originalFetch
  })

  const model: ChatModel = {
    providerType: 'gemini',
    providerId: 'gemini-test',
    id: 'gemini-model',
    model: 'gemini-2.5-flash',
  }

  const createProvider = (apiKey?: string) =>
    new GeminiProvider({
      type: 'gemini',
      id: 'gemini-test',
      apiKey,
    })

  it('rejects non-gemini models on both paths', async () => {
    const provider = createProvider('gem-key')

    await expect(
      provider.generateResponse(wrongModel, nonStreamingRequest),
    ).rejects.toThrow('Model is not a Gemini model')
    await expect(
      provider.streamResponse(wrongModel, streamingRequest),
    ).rejects.toThrow('Model is not a Gemini model')
  })

  it('throws LLMAPIKeyNotSetException when API key is missing on generateResponse, streamResponse, and getEmbedding', async () => {
    const provider = createProvider('')

    for (const run of [
      () => provider.generateResponse(model, nonStreamingRequest),
      () => provider.streamResponse(model, streamingRequest),
      () => provider.getEmbedding('text-embedding-004', 'hello'),
    ]) {
      await expect(run()).rejects.toThrow(LLMAPIKeyNotSetException)
      await expect(run()).rejects.toThrow(
        'Provider gemini-test API key is missing. Please set it in settings menu.',
      )
    }
  })

  it('assembles identical request bodies and forwards AbortSignal across generateResponse and streamResponse', async () => {
    const provider = createProvider('gem-key')
    const controller = new AbortController()
    const fetchMock = jest
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          candidates: [
            {
              content: { parts: [{ text: 'Hi' }] },
              finishReason: 'STOP',
            },
          ],
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        body: new ReadableStream({
          start(streamController) {
            streamController.close()
          },
        }),
      })
    global.fetch = fetchMock

    await provider.generateResponse(model, nonStreamingRequest, {
      signal: controller.signal,
    })
    await provider.streamResponse(model, streamingRequest, {
      signal: controller.signal,
    })

    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(fetchMock.mock.calls[0][0]).toBe(
      'https://generativelanguage.googleapis.com/v1beta/models/test-model:generateContent',
    )
    expect(fetchMock.mock.calls[1][0]).toBe(
      'https://generativelanguage.googleapis.com/v1beta/models/test-model:streamGenerateContent?alt=sse',
    )
    const nonStreamInit = fetchMock.mock.calls[0][1] as RequestInit
    const streamInit = fetchMock.mock.calls[1][1] as RequestInit
    expect(streamInit.body).toEqual(nonStreamInit.body)
    expect(nonStreamInit.signal).toBe(controller.signal)
    expect(streamInit.signal).toBe(controller.signal)
    expect(JSON.parse(nonStreamInit.body as string)).toMatchObject({
      contents: [{ role: 'user', parts: [{ text: 'Hello' }] }],
      systemInstruction: { parts: [{ text: 'Be helpful.' }] },
      generationConfig: {
        maxOutputTokens: 256,
        temperature: 0.5,
      },
    })
  })

  it('throws unified LLMAPIKeyInvalidException message on both generateResponse and streamResponse', async () => {
    const provider = createProvider('gem-bad')

    for (const rawMessage of [
      'Request failed: API_KEY_INVALID',
      'API key not valid. Please pass a valid API key.',
    ]) {
      global.fetch = jest.fn().mockResolvedValue({
        ok: false,
        status: 400,
        text: async () => rawMessage,
      })

      for (const run of [
        () => provider.generateResponse(model, nonStreamingRequest),
        () => provider.streamResponse(model, streamingRequest),
      ]) {
        await expect(run()).rejects.toThrow(LLMAPIKeyInvalidException)
        await expect(run()).rejects.toThrow(
          'Provider gemini-test API key is invalid. Please update it in settings menu.',
        )
      }
    }
  })

  it('keeps parseRequestMessage inside the try/catch flow on both paths', async () => {
    const provider = createProvider('gem-key')
    const parseSpy = jest
      .spyOn(GeminiProvider, 'parseRequestMessage')
      .mockImplementation(() => {
        throw new Error('API_KEY_INVALID during parse')
      })

    await expect(
      provider.generateResponse(model, nonStreamingRequest),
    ).rejects.toThrow(LLMAPIKeyInvalidException)
    await expect(
      provider.streamResponse(model, streamingRequest),
    ).rejects.toThrow(LLMAPIKeyInvalidException)

    parseSpy.mockRestore()
  })
})

describe('OpenAIAuthenticatedProvider', () => {
  const model: ChatModel = {
    providerType: 'openai',
    providerId: 'openai-test',
    id: 'gpt-test',
    model: 'gpt-5',
    reasoning: { reasoning_effort: 'high' },
  }

  const createProvider = (apiKey?: string) =>
    new OpenAIAuthenticatedProvider({
      type: 'openai',
      id: 'openai-test',
      apiKey,
    })

  it('rejects non-openai models on both paths', async () => {
    const provider = createProvider('sk-openai')

    await expect(
      provider.generateResponse(wrongModel, nonStreamingRequest),
    ).rejects.toThrow('Model is not an OpenAI model')
    await expect(
      provider.streamResponse(wrongModel, streamingRequest),
    ).rejects.toThrow('Model is not an OpenAI model')
  })

  it('throws LLMAPIKeyNotSetException when API key is missing on generateResponse, streamResponse, and getEmbedding', async () => {
    const provider = createProvider('')

    for (const run of [
      () => provider.generateResponse(model, nonStreamingRequest),
      () => provider.streamResponse(model, streamingRequest),
      () => provider.getEmbedding('text-embedding-3-small', 'hello'),
    ]) {
      await expect(run()).rejects.toThrow(LLMAPIKeyNotSetException)
      await expect(run()).rejects.toThrow(
        'Provider openai-test API key is missing. Please set it in settings menu.',
      )
    }
  })

  it('forwards reasoning options and Authorization header on both paths', async () => {
    const provider = createProvider('sk-openai')
    const adapter = (
      provider as unknown as {
        responsesAdapter: {
          generateResponse: jest.Mock
          streamResponse: jest.Mock
        }
      }
    ).responsesAdapter

    adapter.generateResponse = jest
      .fn()
      .mockResolvedValue(mockNonStreamingResponse)
    adapter.streamResponse = jest.fn().mockResolvedValue(emptyStream())

    await provider.generateResponse(model, nonStreamingRequest)
    await provider.streamResponse(model, streamingRequest)

    expect(adapter.generateResponse).toHaveBeenCalledWith(
      {
        ...nonStreamingRequest,
        reasoning_effort: 'high',
        reasoning_summary: 'auto',
      },
      undefined,
      { Authorization: 'Bearer sk-openai' },
    )
    expect(adapter.streamResponse).toHaveBeenCalledWith(
      {
        ...streamingRequest,
        reasoning_effort: 'high',
        reasoning_summary: 'auto',
      },
      undefined,
      { Authorization: 'Bearer sk-openai' },
    )
  })

  it('logs distinct method labels before mapping OpenAI.AuthenticationError', async () => {
    const provider = createProvider('sk-bad')
    const authError = new OpenAI.AuthenticationError(
      401,
      { error: { message: 'Incorrect API key' } },
      'Incorrect API key',
      new Headers(),
    )
    const adapter = (
      provider as unknown as {
        responsesAdapter: {
          generateResponse: jest.Mock
          streamResponse: jest.Mock
        }
      }
    ).responsesAdapter

    adapter.generateResponse = jest.fn().mockRejectedValue(authError)
    adapter.streamResponse = jest.fn().mockRejectedValue(authError)

    const consoleErrorSpy = jest
      .spyOn(console, 'error')
      .mockImplementation(() => {})

    await expect(
      provider.generateResponse(model, nonStreamingRequest),
    ).rejects.toThrow(
      new LLMAPIKeyInvalidException(
        'OpenAI API key is invalid. Please update it in settings menu.',
        authError,
      ),
    )
    expect(consoleErrorSpy).toHaveBeenCalledWith(
      'Error in generateResponse:',
      authError,
    )

    consoleErrorSpy.mockClear()

    await expect(
      provider.streamResponse(model, streamingRequest),
    ).rejects.toThrow(
      new LLMAPIKeyInvalidException(
        'OpenAI API key is invalid. Please update it in settings menu.',
        authError,
      ),
    )
    expect(consoleErrorSpy).toHaveBeenCalledWith(
      'Error in streamResponse:',
      authError,
    )

    consoleErrorSpy.mockRestore()
  })
})

describe('DeepSeekStudioProvider', () => {
  const model: ChatModel = {
    providerType: 'deepseek',
    providerId: 'deepseek-test',
    id: 'deepseek-chat',
    model: 'deepseek-reasoner',
    reasoning: { reasoning_effort: 'high' },
  }

  const createProvider = (apiKey?: string) =>
    new DeepSeekStudioProvider({
      type: 'deepseek',
      id: 'deepseek-test',
      apiKey,
    })

  it('validates model type and API key on both paths', async () => {
    const provider = createProvider('')

    await expect(
      provider.generateResponse(wrongModel, nonStreamingRequest),
    ).rejects.toThrow('Model is not a DeepSeek model')
    await expect(
      provider.streamResponse(wrongModel, streamingRequest),
    ).rejects.toThrow('Model is not a DeepSeek model')

    await expect(
      provider.generateResponse(model, nonStreamingRequest),
    ).rejects.toThrow(
      new LLMAPIKeyNotSetException(
        'Provider deepseek-test API key is missing. Please set it in settings menu.',
      ),
    )
    await expect(
      provider.streamResponse(model, streamingRequest),
    ).rejects.toThrow(
      new LLMAPIKeyNotSetException(
        'Provider deepseek-test API key is missing. Please set it in settings menu.',
      ),
    )
  })

  it('passes formatted requests with reasoning_effort on both paths', async () => {
    const provider = createProvider('ds-key')
    const adapter = (
      provider as unknown as {
        adapter: {
          generateResponse: jest.Mock
          streamResponse: jest.Mock
        }
      }
    ).adapter

    adapter.generateResponse = jest
      .fn()
      .mockResolvedValue(mockNonStreamingResponse)
    adapter.streamResponse = jest.fn().mockResolvedValue(emptyStream())

    await provider.generateResponse(model, nonStreamingRequest)
    await provider.streamResponse(model, streamingRequest)

    expect(adapter.generateResponse).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        model: 'test-model',
        reasoning_effort: 'high',
      }),
      undefined,
    )
    expect(adapter.streamResponse).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        model: 'test-model',
        stream: true,
        reasoning_effort: 'high',
      }),
      undefined,
    )
  })
})

describe('OpenAICompatibleProvider', () => {
  const model: ChatModel = {
    providerType: 'openai-compatible',
    providerId: 'compat-test',
    id: 'compat-model',
    model: 'custom-model',
  }

  const createProvider = (baseUrl: string) =>
    new OpenAICompatibleProvider({
      type: 'openai-compatible',
      id: 'compat-test',
      baseUrl,
    })

  it('validates model type and baseUrl on both paths', async () => {
    const provider = createProvider('')

    await expect(
      provider.generateResponse(wrongModel, nonStreamingRequest),
    ).rejects.toThrow('Model is not an OpenAI Compatible model')
    await expect(
      provider.streamResponse(wrongModel, streamingRequest),
    ).rejects.toThrow('Model is not an OpenAI Compatible model')

    await expect(
      provider.generateResponse(model, nonStreamingRequest),
    ).rejects.toThrow(
      new LLMBaseUrlNotSetException(
        'Provider compat-test base URL is missing. Please set it in settings menu.',
      ),
    )
    await expect(
      provider.streamResponse(model, streamingRequest),
    ).rejects.toThrow(
      new LLMBaseUrlNotSetException(
        'Provider compat-test base URL is missing. Please set it in settings menu.',
      ),
    )
  })

  it('passes formatted requests on both paths', async () => {
    const provider = createProvider('https://compat.example/v1')
    const adapter = (
      provider as unknown as {
        adapter: {
          generateResponse: jest.Mock
          streamResponse: jest.Mock
        }
      }
    ).adapter

    adapter.generateResponse = jest
      .fn()
      .mockResolvedValue(mockNonStreamingResponse)
    adapter.streamResponse = jest.fn().mockResolvedValue(emptyStream())

    await provider.generateResponse(model, nonStreamingRequest)
    await provider.streamResponse(model, streamingRequest)

    expect(adapter.generateResponse).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        model: 'test-model',
        messages: nonStreamingRequest.messages,
      }),
      undefined,
    )
    expect(adapter.streamResponse).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        model: 'test-model',
        stream: true,
        messages: streamingRequest.messages,
      }),
      undefined,
    )
  })
})

describe('PerplexityProvider', () => {
  const model: ChatModel = {
    providerType: 'perplexity',
    providerId: 'perplexity-test',
    id: 'sonar-test',
    model: 'sonar-pro',
    web_search_options: { search_context_size: 'medium' },
  }

  const createProvider = (apiKey?: string) =>
    new PerplexityProvider({
      type: 'perplexity',
      id: 'perplexity-test',
      apiKey,
    })

  it('validates model type and API key on both paths', async () => {
    const provider = createProvider('')

    await expect(
      provider.generateResponse(wrongModel, nonStreamingRequest),
    ).rejects.toThrow('Model is not a Perplexity model')
    await expect(
      provider.streamResponse(wrongModel, streamingRequest),
    ).rejects.toThrow('Model is not a Perplexity model')

    await expect(
      provider.generateResponse(model, nonStreamingRequest),
    ).rejects.toThrow(
      new LLMAPIKeyNotSetException(
        'Provider perplexity-test API key is missing. Please set it in settings menu.',
      ),
    )
    await expect(
      provider.streamResponse(model, streamingRequest),
    ).rejects.toThrow(
      new LLMAPIKeyNotSetException(
        'Provider perplexity-test API key is missing. Please set it in settings menu.',
      ),
    )
  })

  it('passes web_search_options on both paths', async () => {
    const provider = createProvider('pplx-key')
    const adapter = (
      provider as unknown as {
        adapter: {
          generateResponse: jest.Mock
          streamResponse: jest.Mock
        }
      }
    ).adapter

    adapter.generateResponse = jest
      .fn()
      .mockResolvedValue(mockNonStreamingResponse)
    adapter.streamResponse = jest.fn().mockResolvedValue(emptyStream())

    await provider.generateResponse(model, nonStreamingRequest)
    await provider.streamResponse(model, streamingRequest)

    expect(adapter.generateResponse).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        model: 'test-model',
        web_search_options: { search_context_size: 'medium' },
      }),
      undefined,
    )
    expect(adapter.streamResponse).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        model: 'test-model',
        stream: true,
        web_search_options: { search_context_size: 'medium' },
      }),
      undefined,
    )
  })
})

describe('XaiProvider', () => {
  const originalFetch = global.fetch

  afterEach(() => {
    global.fetch = originalFetch
    jest.restoreAllMocks()
  })

  const createProvider = (id: string) => {
    const provider = new XaiProvider({
      type: 'xai',
      id,
      apiKey: 'xai-test-key',
    })
    const internals = provider as unknown as {
      adapter: { streamResponse: jest.Mock }
      fetchFn: jest.Mock
    }
    internals.adapter.streamResponse = jest
      .fn()
      .mockResolvedValue(emptyStream())
    internals.fetchFn = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        output: [{ type: 'compaction', encrypted_content: 'compacted' }],
      }),
    })
    return { provider, internals }
  }

  const buildRequest = (
    modelName: string,
    reportedContextTokens: number,
  ): LLMRequestStreaming => ({
    model: modelName,
    stream: true,
    messages: [
      { role: 'user', content: 'Earlier turn' },
      {
        role: 'assistant',
        content: 'Earlier reply',
        providerMetadata: { xai: { contextTokens: reportedContextTokens } },
      },
      { role: 'user', content: 'Latest turn' },
    ],
  })

  const buildModel = (providerId: string, modelName: string): ChatModel => ({
    providerType: 'xai',
    providerId,
    id: `${providerId}-${modelName}`,
    model: modelName,
  })

  it('caches positive context_length lookups from /models across requests', async () => {
    const { provider, internals } = createProvider('xai-positive-cache')
    const fetchMock = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        data: [{ id: 'grok-custom-cached', context_length: 100_000 }],
      }),
    })
    global.fetch = fetchMock

    const model = buildModel('xai-positive-cache', 'grok-custom-cached')
    await provider.streamResponse(
      model,
      buildRequest('grok-custom-cached', 150_000),
    )
    await provider.streamResponse(
      model,
      buildRequest('grok-custom-cached', 150_000),
    )

    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(internals.fetchFn).toHaveBeenCalledTimes(2)
  })

  it('falls back to XAI_DEFAULT_CONTEXT_WINDOW on lookup failure and retries after negative TTL', async () => {
    let now = 20_000_000
    jest.spyOn(Date, 'now').mockImplementation(() => now)

    const { provider, internals } = createProvider('xai-negative-ttl')
    const fetchMock = jest
      .fn()
      .mockRejectedValueOnce(new Error('network timeout'))
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          data: [{ id: 'grok-transient', context_length: 100_000 }],
        }),
      })
    global.fetch = fetchMock

    const model = buildModel('xai-negative-ttl', 'grok-transient')

    // Initial lookup fails -> falls back to 272,000, so 150,000 does not compact
    await provider.streamResponse(
      model,
      buildRequest('grok-transient', 150_000),
    )
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(internals.fetchFn).not.toHaveBeenCalled()

    // Within 60s cooldown: cached negative result still uses 272,000 fallback
    now += MODEL_LIMIT_NEGATIVE_CACHE_TTL_MS - 1
    await provider.streamResponse(
      model,
      buildRequest('grok-transient', 272_000),
    )
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(internals.fetchFn).toHaveBeenCalledTimes(1)

    // After 60s cooldown: retries /models, recovers 100,000, compacts at 150,000
    now += 1
    await provider.streamResponse(
      model,
      buildRequest('grok-transient', 150_000),
    )
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(internals.fetchFn).toHaveBeenCalledTimes(2)
  })

  it('deduplicates concurrent /models lookups for the same unknown model', async () => {
    const { provider, internals } = createProvider('xai-concurrent-dedup')
    let resolveFetch: (value: Response) => void = () => {}
    const fetchMock = jest.fn(
      () =>
        new Promise<Response>((resolve) => {
          resolveFetch = resolve
        }),
    )
    global.fetch = fetchMock

    const model = buildModel('xai-concurrent-dedup', 'grok-concurrent')
    const first = provider.streamResponse(
      model,
      buildRequest('grok-concurrent', 150_000),
    )
    const second = provider.streamResponse(
      model,
      buildRequest('grok-concurrent', 150_000),
    )

    expect(fetchMock).toHaveBeenCalledTimes(1)
    resolveFetch({
      ok: true,
      status: 200,
      json: async () => ({
        data: [{ id: 'grok-concurrent', context_length: 100_000 }],
      }),
    } as Response)

    await Promise.all([first, second])
    expect(internals.fetchFn).toHaveBeenCalledTimes(2)
  })
})
