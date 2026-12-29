import { BaseLLMProvider } from '../../core/llm/base'
import { GeminiProvider } from '../../core/llm/gemini'
import { ToolManager } from '../../core/tools/toolManager'
import { ChatMessage } from '../../types/chat'
import { ChatModel } from '../../types/chat-model.types'
import { RequestMessage } from '../../types/llm/request'
import { LLMResponseStreaming } from '../../types/llm/response'
import { LLMProvider } from '../../types/provider.types'
import { ToolCallResponseStatus } from '../../types/tool-call.types'

import * as fetchAnnotationTitlesModule from './fetch-annotation-titles'
import { mergeResponseMessages } from './merge-response-messages'
import { parseTagContents } from './parse-tag-content'
import { PromptGenerator } from './promptGenerator'
import { ResponseGenerator } from './responseGenerator'

describe('ResponseGenerator citation URL filtering', () => {
  afterEach(() => {
    jest.restoreAllMocks()
  })

  const createGenerator = (chunks: LLMResponseStreaming[]) => {
    const providerClient = {
      streamResponse: jest.fn().mockResolvedValue(
        (async function* () {
          for (const chunk of chunks) {
            yield chunk
          }
        })(),
      ),
      getContextWindow: jest.fn().mockResolvedValue(undefined),
    } as unknown as BaseLLMProvider<LLMProvider>

    const promptGenerator = {
      generateRequestMessages: jest.fn().mockResolvedValue({
        requestMessages: [],
        requestStartId: 'msg-1',
        requestChars: 10,
      }),
    } as unknown as PromptGenerator

    const toolManager = {
      listAvailableTools: jest.fn().mockResolvedValue([]),
    } as unknown as ToolManager

    const model = {
      id: 'test-model',
      providerId: 'openai',
      providerType: 'openai',
      model: 'gpt-4o',
    } as ChatModel

    return new ResponseGenerator({
      providerClient,
      model,
      messages: [],
      conversationId: 'conv-1',
      enableTools: false,
      maxAutoIterations: 1,
      promptGenerator,
      toolManager,
    })
  }

  it('drops disallowed citation URLs and keeps valid http/https annotations', async () => {
    const fetchTitlesSpy = jest
      .spyOn(fetchAnnotationTitlesModule, 'fetchAnnotationTitles')
      .mockImplementation(() => {})

    const generator = createGenerator([
      {
        id: 'chunk-1',
        model: 'gpt-4o',
        object: 'chat.completion.chunk',
        choices: [
          {
            finish_reason: null,
            delta: {
              content: 'Hello',
              annotations: [
                {
                  type: 'url_citation',
                  url_citation: {
                    url: 'javascript:alert(1)',
                    title: 'Bad JS',
                  },
                },
                {
                  type: 'url_citation',
                  url_citation: {
                    url: 'file:///etc/passwd',
                  },
                },
                {
                  type: 'url_citation',
                  url_citation: {
                    url: 'https://example.com/good',
                  },
                },
              ],
            },
          },
        ],
      },
    ])

    let latestMessages: ChatMessage[] = []
    generator.subscribe((messages) => {
      latestMessages = messages
    })

    await generator.run()

    const assistantMessage = latestMessages.find((m) => m.role === 'assistant')
    expect(assistantMessage?.role).toBe('assistant')
    if (assistantMessage?.role === 'assistant') {
      expect(assistantMessage.annotations).toEqual([
        {
          type: 'url_citation',
          url_citation: { url: 'https://example.com/good' },
        },
      ])
    }
    expect(fetchTitlesSpy).toHaveBeenCalledTimes(1)
    expect(fetchTitlesSpy.mock.calls[0][0]).toEqual([
      {
        type: 'url_citation',
        url_citation: { url: 'https://example.com/good' },
      },
    ])
  })

  it('leaves message.annotations undefined when all incoming annotations are disallowed', async () => {
    const fetchTitlesSpy = jest
      .spyOn(fetchAnnotationTitlesModule, 'fetchAnnotationTitles')
      .mockImplementation(() => {})

    const generator = createGenerator([
      {
        id: 'chunk-1',
        model: 'gpt-4o',
        object: 'chat.completion.chunk',
        choices: [
          {
            finish_reason: null,
            delta: {
              content: 'Hello',
              annotations: [
                {
                  type: 'url_citation',
                  url_citation: { url: 'obsidian://open?vault=x' },
                },
                {
                  type: 'url_citation',
                  url_citation: { url: 'data:text/html,test' },
                },
              ],
            },
          },
        ],
      },
    ])

    let latestMessages: ChatMessage[] = []
    generator.subscribe((messages) => {
      latestMessages = messages
    })

    await generator.run()

    const assistantMessage = latestMessages.find((m) => m.role === 'assistant')
    expect(assistantMessage?.role).toBe('assistant')
    if (assistantMessage?.role === 'assistant') {
      expect(assistantMessage.annotations).toBeUndefined()
    }
    expect(fetchTitlesSpy).not.toHaveBeenCalled()
  })
})

describe('ResponseGenerator automatic client compaction', () => {
  const createStreamChunk = (content: string): LLMResponseStreaming => ({
    id: 'chunk-1',
    model: 'llama3',
    object: 'chat.completion.chunk',
    choices: [
      {
        finish_reason: 'stop',
        delta: { content },
      },
    ],
  })

  const buildLongHistory = (): ChatMessage[] => [
    {
      role: 'user',
      id: 'u1',
      content: null,
      promptContent: 'Old user turn',
      mentionables: [],
    },
    {
      role: 'assistant',
      id: 'a1',
      content: 'Old assistant turn',
    },
    {
      role: 'user',
      id: 'u2',
      content: null,
      promptContent: 'Current user turn',
      mentionables: [],
    },
  ]

  it('does not send automatic summarization requests when enableAutoCompaction is disabled (default)', async () => {
    const generateResponse = jest.fn()
    const streamResponse = jest.fn().mockResolvedValue(
      (async function* () {
        yield createStreamChunk('Cutoff answer')
      })(),
    )
    const providerClient = {
      generateResponse,
      streamResponse,
      getContextWindow: jest.fn().mockResolvedValue(4096),
    } as unknown as BaseLLMProvider<LLMProvider>

    const generateRequestMessages = jest.fn().mockResolvedValue({
      requestMessages: [{ role: 'user', content: 'Current user turn' }],
      requestStartId: 'u2',
      requestChars: 200,
      didAdvanceHistoryStart: true,
    })
    const promptGenerator = {
      generateRequestMessages,
      generateCompactionHistoryMessages: jest.fn(),
    } as unknown as PromptGenerator

    const toolManager = {
      listAvailableTools: jest.fn().mockResolvedValue([]),
    } as unknown as ToolManager

    const generator = new ResponseGenerator({
      providerClient,
      model: {
        id: 'ollama-llama3',
        providerId: 'ollama',
        providerType: 'ollama',
        model: 'llama3',
      },
      messages: buildLongHistory(),
      conversationId: 'conv-default-off',
      enableTools: false,
      maxAutoIterations: 1,
      promptGenerator,
      toolManager,
    })

    let emitted: ChatMessage[] = []
    generator.subscribe((messages) => {
      emitted = messages
    })

    await generator.run()

    expect(generateResponse).not.toHaveBeenCalled()
    expect(generateRequestMessages).toHaveBeenCalledTimes(1)
    expect(streamResponse).toHaveBeenCalledTimes(1)
    const reply = emitted.find((m) => m.role === 'assistant')
    expect(reply?.role).toBe('assistant')
    if (reply?.role === 'assistant') {
      expect(reply.content).toBe('Cutoff answer')
      expect(reply.requestStartId).toBe('u2')
    }
  })

  it('runs automatic client compaction when opted in, persists anchor, and rebuilds request', async () => {
    const generateResponse = jest.fn().mockResolvedValue({
      id: 'summary-1',
      model: 'llama3',
      object: 'chat.completion',
      choices: [
        {
          finish_reason: 'stop',
          message: { role: 'assistant', content: 'Auto summary of turn 1' },
        },
      ],
    })
    const streamResponse = jest.fn().mockResolvedValue(
      (async function* () {
        yield createStreamChunk('Final answer')
      })(),
    )
    const providerClient = {
      generateResponse,
      streamResponse,
      getContextWindow: jest.fn().mockResolvedValue(4096),
    } as unknown as BaseLLMProvider<LLMProvider>

    const generateRequestMessages = jest
      .fn()
      .mockResolvedValueOnce({
        requestMessages: [{ role: 'user', content: 'trimmed' }],
        requestStartId: 'u2',
        requestChars: 500,
        didAdvanceHistoryStart: true,
      })
      .mockResolvedValueOnce({
        requestMessages: [
          { role: 'user', content: 'Auto summary of turn 1' },
          { role: 'user', content: 'Current user turn' },
        ],
        requestStartId: undefined,
        requestChars: 120,
        didAdvanceHistoryStart: false,
      })
    const generateCompactionHistoryMessages = jest.fn().mockResolvedValue([
      { role: 'user', content: 'Old user turn' },
      { role: 'assistant', content: 'Old assistant turn' },
    ])
    const promptGenerator = {
      generateRequestMessages,
      generateCompactionHistoryMessages,
    } as unknown as PromptGenerator

    const toolManager = {
      listAvailableTools: jest.fn().mockResolvedValue([]),
    } as unknown as ToolManager

    const onCompactionStateChange = jest.fn()
    const onCompactionFallback = jest.fn()

    const generator = new ResponseGenerator({
      providerClient,
      model: {
        id: 'ollama-llama3',
        providerId: 'ollama',
        providerType: 'ollama',
        model: 'llama3',
      },
      messages: buildLongHistory(),
      conversationId: 'conv-auto',
      enableTools: false,
      enableAutoCompaction: true,
      maxAutoIterations: 1,
      promptGenerator,
      toolManager,
      onCompactionStateChange,
      onCompactionFallback,
    })

    let emitted: ChatMessage[] = []
    generator.subscribe((messages) => {
      emitted = messages
    })

    await generator.run()

    expect(generateResponse).toHaveBeenCalledTimes(1)
    expect(generateRequestMessages).toHaveBeenCalledTimes(2)
    expect(onCompactionStateChange).toHaveBeenNthCalledWith(1, {
      mode: 'auto',
      targetUserMessageId: 'u2',
    })
    expect(onCompactionStateChange).toHaveBeenLastCalledWith(null)
    expect(onCompactionFallback).not.toHaveBeenCalled()

    const compactedAnchor = emitted.find((m) => m.id === 'a1')
    expect(compactedAnchor?.role).toBe('assistant')
    if (compactedAnchor?.role === 'assistant') {
      expect(compactedAnchor.clientCompaction).toEqual({
        summary: 'Auto summary of turn 1',
        mode: 'auto',
      })
    }

    const newReply = emitted.find(
      (m) => m.role === 'assistant' && m.id !== 'a1',
    )
    expect(newReply?.role).toBe('assistant')
    if (newReply?.role === 'assistant') {
      expect(newReply.content).toBe('Final answer')
      expect(newReply.requestStartId).toBeUndefined()
    }
  })

  it('excludes turns before previousRequestStartId when auto-compacting', async () => {
    const generateResponse = jest.fn().mockResolvedValue({
      id: 'summary-2',
      model: 'llama3',
      object: 'chat.completion',
      choices: [
        {
          finish_reason: 'stop',
          message: { role: 'assistant', content: 'Summary of active turn 2' },
        },
      ],
    })
    const streamResponse = jest.fn().mockResolvedValue(
      (async function* () {
        yield createStreamChunk('Answer 3')
      })(),
    )
    const providerClient = {
      generateResponse,
      streamResponse,
      getContextWindow: jest.fn().mockResolvedValue(4096),
    } as unknown as BaseLLMProvider<LLMProvider>

    const historyWithPriorCutoff: ChatMessage[] = [
      {
        role: 'user',
        id: 'u1',
        content: null,
        promptContent: 'SECRET_EXCLUDED_VAULT_NOTE',
        mentionables: [],
      },
      {
        role: 'assistant',
        id: 'a1',
        content: 'Old reply 1',
      },
      {
        role: 'user',
        id: 'u2',
        content: null,
        promptContent: 'Active turn 2',
        mentionables: [],
      },
      {
        role: 'assistant',
        id: 'a2',
        content: 'Active reply 2',
        requestStartId: 'u2',
      },
      {
        role: 'user',
        id: 'u3',
        content: null,
        promptContent: 'Current turn 3',
        mentionables: [],
      },
    ]

    const generateRequestMessages = jest
      .fn()
      .mockResolvedValueOnce({
        requestMessages: [{ role: 'user', content: 'Current turn 3' }],
        requestStartId: 'u3',
        previousRequestStartId: 'u2',
        requestChars: 500,
        didAdvanceHistoryStart: true,
      })
      .mockResolvedValueOnce({
        requestMessages: [
          { role: 'user', content: 'Summary of active turn 2' },
          { role: 'user', content: 'Current turn 3' },
        ],
        requestStartId: undefined,
        previousRequestStartId: 'u2',
        requestChars: 120,
        didAdvanceHistoryStart: false,
      })

    const generateCompactionHistoryMessages = jest
      .fn()
      .mockImplementation(({ messages }: { messages: ChatMessage[] }) =>
        Promise.resolve(
          messages.map((m) => ({
            role: m.role === 'user' ? 'user' : 'assistant',
            content:
              m.role === 'user'
                ? typeof m.promptContent === 'string'
                  ? m.promptContent
                  : ''
                : m.role === 'assistant'
                  ? m.content
                  : '',
          })),
        ),
      )

    const promptGenerator = {
      generateRequestMessages,
      generateCompactionHistoryMessages,
    } as unknown as PromptGenerator

    const toolManager = {
      listAvailableTools: jest.fn().mockResolvedValue([]),
    } as unknown as ToolManager

    const generator = new ResponseGenerator({
      providerClient,
      model: {
        id: 'ollama-llama3',
        providerId: 'ollama',
        providerType: 'ollama',
        model: 'llama3',
      },
      messages: historyWithPriorCutoff,
      conversationId: 'conv-cutoff-respect',
      enableTools: false,
      enableAutoCompaction: true,
      maxAutoIterations: 1,
      promptGenerator,
      toolManager,
    })

    await generator.run()

    expect(generateCompactionHistoryMessages).toHaveBeenCalledTimes(1)
    const passedMessages =
      generateCompactionHistoryMessages.mock.calls[0][0].messages
    expect(passedMessages.map((m: ChatMessage) => m.id)).toEqual(['u2', 'a2'])
    expect(JSON.stringify(generateResponse.mock.calls[0][1])).not.toContain(
      'SECRET_EXCLUDED_VAULT_NOTE',
    )
  })

  it('falls back to requestStartId cutoff and sends main message when auto-compaction fails', async () => {
    const generateResponse = jest
      .fn()
      .mockRejectedValue(new Error('Local model overloaded'))
    const streamResponse = jest.fn().mockResolvedValue(
      (async function* () {
        yield createStreamChunk('Fallback answer')
      })(),
    )
    const providerClient = {
      generateResponse,
      streamResponse,
      getContextWindow: jest.fn().mockResolvedValue(4096),
    } as unknown as BaseLLMProvider<LLMProvider>

    const generateRequestMessages = jest.fn().mockResolvedValue({
      requestMessages: [{ role: 'user', content: 'Current user turn' }],
      requestStartId: 'u2',
      requestChars: 200,
      didAdvanceHistoryStart: true,
    })
    const promptGenerator = {
      generateRequestMessages,
      generateCompactionHistoryMessages: jest
        .fn()
        .mockResolvedValue([{ role: 'user', content: 'Old user turn' }]),
    } as unknown as PromptGenerator

    const toolManager = {
      listAvailableTools: jest.fn().mockResolvedValue([]),
    } as unknown as ToolManager

    const onCompactionFallback = jest.fn()
    const consoleErrorSpy = jest
      .spyOn(console, 'error')
      .mockImplementation(() => {})

    const generator = new ResponseGenerator({
      providerClient,
      model: {
        id: 'gemini-pro',
        providerId: 'gemini',
        providerType: 'gemini',
        model: 'gemini-2.5-pro',
      },
      messages: buildLongHistory(),
      conversationId: 'conv-fallback',
      enableTools: false,
      enableAutoCompaction: true,
      maxAutoIterations: 1,
      promptGenerator,
      toolManager,
      onCompactionFallback,
    })

    let emitted: ChatMessage[] = []
    generator.subscribe((messages) => {
      emitted = messages
    })

    await generator.run()

    consoleErrorSpy.mockRestore()
    expect(onCompactionFallback).toHaveBeenCalledTimes(1)
    expect(streamResponse).toHaveBeenCalledTimes(1)
    const reply = emitted.find((m) => m.role === 'assistant')
    expect(reply?.role).toBe('assistant')
    if (reply?.role === 'assistant') {
      expect(reply.content).toBe('Fallback answer')
      expect(reply.requestStartId).toBe('u2')
    }
  })

  it('cancels immediately when AbortSignal is aborted during auto-compaction', async () => {
    const controller = new AbortController()
    const abortError = new Error('Aborted')
    abortError.name = 'AbortError'

    const generateResponse = jest.fn().mockImplementation(async () => {
      controller.abort()
      throw abortError
    })
    const streamResponse = jest.fn()
    const providerClient = {
      generateResponse,
      streamResponse,
      getContextWindow: jest.fn().mockResolvedValue(4096),
    } as unknown as BaseLLMProvider<LLMProvider>

    const promptGenerator = {
      generateRequestMessages: jest.fn().mockResolvedValue({
        requestMessages: [{ role: 'user', content: 'Current user turn' }],
        requestStartId: 'u2',
        requestChars: 200,
        didAdvanceHistoryStart: true,
      }),
      generateCompactionHistoryMessages: jest
        .fn()
        .mockResolvedValue([{ role: 'user', content: 'Old user turn' }]),
    } as unknown as PromptGenerator

    const toolManager = {
      listAvailableTools: jest.fn().mockResolvedValue([]),
    } as unknown as ToolManager

    const generator = new ResponseGenerator({
      providerClient,
      model: {
        id: 'deepseek-chat',
        providerId: 'deepseek',
        providerType: 'deepseek',
        model: 'deepseek-chat',
      },
      messages: buildLongHistory(),
      conversationId: 'conv-abort',
      enableTools: false,
      enableAutoCompaction: true,
      maxAutoIterations: 1,
      promptGenerator,
      toolManager,
      abortSignal: controller.signal,
    })

    await expect(generator.run()).rejects.toThrow('Aborted')
    expect(streamResponse).not.toHaveBeenCalled()
  })
})

describe('ResponseGenerator frame batching and synchronous flushes', () => {
  const g = globalThis as Record<string, unknown>
  const originalRaf = globalThis.requestAnimationFrame
  const originalCancelRaf = globalThis.cancelAnimationFrame
  let nextFrameId = 1
  let pendingFrames: Map<number, FrameRequestCallback>
  let cancelledFrameIds: number[]

  beforeEach(() => {
    nextFrameId = 1
    pendingFrames = new Map()
    cancelledFrameIds = []
    g.requestAnimationFrame = jest.fn((cb: FrameRequestCallback) => {
      const id = nextFrameId++
      pendingFrames.set(id, cb)
      return id
    })
    g.cancelAnimationFrame = jest.fn((id: number) => {
      cancelledFrameIds.push(id)
      pendingFrames.delete(id)
    })
  })

  afterEach(() => {
    g.requestAnimationFrame = originalRaf
    g.cancelAnimationFrame = originalCancelRaf
    jest.restoreAllMocks()
  })

  function flushFrames() {
    const callbacks = Array.from(pendingFrames.values())
    pendingFrames.clear()
    for (const cb of callbacks) {
      cb(16)
    }
  }

  function makeChunk(
    index: number,
    delta: Partial<LLMResponseStreaming['choices'][0]['delta']>,
  ): LLMResponseStreaming {
    return {
      id: `chunk-${index}`,
      model: 'gpt-4o',
      object: 'chat.completion.chunk',
      choices: [
        {
          finish_reason: null,
          delta,
        },
      ],
    }
  }

  function createStreamingGenerator({
    streamFactory,
    enableTools = false,
    maxAutoIterations = 1,
    toolManager,
    abortSignal,
  }: {
    streamFactory: () => AsyncIterable<LLMResponseStreaming>
    enableTools?: boolean
    maxAutoIterations?: number
    toolManager?: ToolManager
    abortSignal?: AbortSignal
  }) {
    const providerClient = {
      streamResponse: jest.fn().mockImplementation(() => streamFactory()),
      getContextWindow: jest.fn().mockResolvedValue(undefined),
    } as unknown as BaseLLMProvider<LLMProvider>

    const promptGenerator = {
      generateRequestMessages: jest.fn().mockResolvedValue({
        requestMessages: [],
        requestStartId: 'msg-1',
        requestChars: 10,
      }),
    } as unknown as PromptGenerator

    const defaultToolManager = {
      listAvailableTools: jest.fn().mockResolvedValue([]),
      prepareCall: jest.fn(),
      callTool: jest.fn(),
    } as unknown as ToolManager

    const model = {
      id: 'test-model',
      providerId: 'openai',
      providerType: 'openai',
      model: 'gpt-4o',
    } as ChatModel

    return new ResponseGenerator({
      providerClient,
      model,
      messages: [],
      conversationId: 'conv-1',
      enableTools,
      maxAutoIterations,
      promptGenerator,
      toolManager: toolManager ?? defaultToolManager,
      abortSignal,
    })
  }

  it('batches a 500-chunk 1.1s stream to at most 68 notifications at 60 fps and preserves final message fields', async () => {
    jest
      .spyOn(fetchAnnotationTitlesModule, 'fetchAnnotationTitles')
      .mockImplementation(() => {})

    let now = 10_000
    jest.spyOn(Date, 'now').mockImplementation(() => now)

    const totalChunks = 500
    const totalDurationMs = 1100
    const frameIntervalMs = 1000 / 60
    let nextFrameAt = now + frameIntervalMs

    const generator = createStreamingGenerator({
      streamFactory: async function* () {
        for (let i = 0; i < totalChunks; i++) {
          now = 10_000 + (i * totalDurationMs) / totalChunks
          yield makeChunk(i, {
            content: `t${i} `,
            reasoning: i % 10 === 0 ? `r${i}` : undefined,
            annotations:
              i === 250
                ? [
                    {
                      type: 'url_citation',
                      url_citation: {
                        url: 'https://example.com/ref',
                        title: 'Example Ref',
                      },
                    },
                  ]
                : undefined,
          })
          if (now >= nextFrameAt) {
            flushFrames()
            while (nextFrameAt <= now) {
              nextFrameAt += frameIntervalMs
            }
          }
        }
        now = 10_000 + totalDurationMs
      },
    })

    let notificationCount = 0
    let latestMessages: ChatMessage[] = []
    generator.subscribe((messages) => {
      notificationCount += 1
      latestMessages = messages
    })

    await generator.run()

    expect(notificationCount).toBeLessThanOrEqual(68)
    expect(pendingFrames.size).toBe(0)

    const assistantMessage = latestMessages.find((m) => m.role === 'assistant')
    expect(assistantMessage?.role).toBe('assistant')
    if (assistantMessage?.role === 'assistant') {
      const expectedContent = Array.from(
        { length: totalChunks },
        (_, i) => `t${i} `,
      ).join('')
      const expectedReasoning = Array.from({ length: totalChunks }, (_, i) =>
        i % 10 === 0 ? `r${i}` : '',
      ).join('')

      expect(assistantMessage.content).toBe(expectedContent)
      expect(assistantMessage.reasoning).toBe(expectedReasoning)
      expect(assistantMessage.annotations).toEqual([
        {
          type: 'url_citation',
          url_citation: {
            url: 'https://example.com/ref',
            title: 'Example Ref',
          },
        },
      ])
      expect(assistantMessage.metadata?.durationMs).toBe(totalDurationMs)
    }
  })

  it('flushes synchronously before tool message creation and tool call updates with no pending frames', async () => {
    const toolManager = {
      listAvailableTools: jest.fn().mockResolvedValue([
        {
          name: 'search_notes',
          description: 'Search notes',
          inputSchema: { type: 'object', properties: {} },
        },
      ]),
      prepareCall: jest.fn().mockResolvedValue({
        status: ToolCallResponseStatus.Running,
      }),
      callTool: jest.fn().mockResolvedValue({
        status: ToolCallResponseStatus.Success,
        data: { type: 'text', text: 'found' },
      }),
    } as unknown as ToolManager

    let callIndex = 0
    const generator = createStreamingGenerator({
      enableTools: true,
      maxAutoIterations: 2,
      toolManager,
      streamFactory: async function* () {
        callIndex += 1
        if (callIndex === 1) {
          yield makeChunk(0, { content: 'Searching...' })
          yield makeChunk(1, {
            tool_calls: [
              {
                index: 0,
                id: 'tc-1',
                type: 'function',
                function: { name: 'search_notes', arguments: '{"q":"test"}' },
              },
            ],
          })
          return
        }
        yield makeChunk(2, { content: 'Done!' })
      },
    })

    const snapshots: ChatMessage[][] = []
    generator.subscribe((messages) => {
      snapshots.push(messages)
    })

    await generator.run()

    expect(pendingFrames.size).toBe(0)
    // Tool message creation and completion were delivered synchronously without waiting for rAF
    expect(
      snapshots.some((msgs) =>
        msgs.some(
          (m) =>
            m.role === 'tool' &&
            m.toolCalls[0]?.response.status === ToolCallResponseStatus.Running,
        ),
      ),
    ).toBe(true)
    expect(
      snapshots.some((msgs) =>
        msgs.some(
          (m) =>
            m.role === 'tool' &&
            m.toolCalls[0]?.response.status === ToolCallResponseStatus.Success,
        ),
      ),
    ).toBe(true)

    const finalMessages = snapshots[snapshots.length - 1]
    const lastAssistant = [...finalMessages]
      .reverse()
      .find((m) => m.role === 'assistant')
    expect(lastAssistant?.role).toBe('assistant')
    if (lastAssistant?.role === 'assistant') {
      expect(lastAssistant.content).toBe('Done!')
      expect(lastAssistant.metadata?.durationMs).toBeGreaterThanOrEqual(0)
    }
  })

  it('flushes pending chunks synchronously and cancels scheduled frames on abort', async () => {
    const abortController = new AbortController()
    const generator = createStreamingGenerator({
      abortSignal: abortController.signal,
      streamFactory: async function* () {
        yield makeChunk(0, { content: 'partial-' })
        yield makeChunk(1, { content: 'response' })
        abortController.abort()
        const abortError = new Error('Aborted')
        abortError.name = 'AbortError'
        throw abortError
      },
    })

    let latestMessages: ChatMessage[] = []
    let notificationCount = 0
    generator.subscribe((messages) => {
      notificationCount += 1
      latestMessages = messages
    })

    await expect(generator.run()).rejects.toThrow('Aborted')

    expect(notificationCount).toBe(1)
    expect(pendingFrames.size).toBe(0)
    expect(cancelledFrameIds.length).toBeGreaterThanOrEqual(1)
    const assistantMessage = latestMessages.find((m) => m.role === 'assistant')
    expect(assistantMessage?.role).toBe('assistant')
    if (assistantMessage?.role === 'assistant') {
      expect(assistantMessage.content).toBe('partial-response')
      expect(assistantMessage.metadata?.durationMs).toBeUndefined()
    }
  })

  it('flushes pending chunks synchronously and cancels scheduled frames on thrown stream errors', async () => {
    const generator = createStreamingGenerator({
      streamFactory: async function* () {
        yield makeChunk(0, { content: 'before-' })
        yield makeChunk(1, { content: 'error' })
        throw new Error('stream failure')
      },
    })

    let latestMessages: ChatMessage[] = []
    let notificationCount = 0
    generator.subscribe((messages) => {
      notificationCount += 1
      latestMessages = messages
    })

    await expect(generator.run()).rejects.toThrow('stream failure')

    expect(notificationCount).toBe(1)
    expect(pendingFrames.size).toBe(0)
    expect(cancelledFrameIds.length).toBeGreaterThanOrEqual(1)
    const assistantMessage = latestMessages.find((m) => m.role === 'assistant')
    expect(assistantMessage?.role).toBe('assistant')
    if (assistantMessage?.role === 'assistant') {
      expect(assistantMessage.content).toBe('before-error')
      expect(assistantMessage.metadata?.durationMs).toBeGreaterThanOrEqual(0)
    }
  })

  it('cancels pending scheduled frame when the last subscriber unsubscribes', async () => {
    let releaseStream: () => void = () => {}
    const streamGate = new Promise<void>((resolve) => {
      releaseStream = resolve
    })

    const generator = createStreamingGenerator({
      streamFactory: async function* () {
        yield makeChunk(0, { content: 'hello' })
        await streamGate
      },
    })

    const subscriber = jest.fn()
    const unsubscribe = generator.subscribe(subscriber)

    const runPromise = generator.run()
    // Wait for the first chunk to be processed and schedule a frame
    await new Promise((resolve) => setImmediate(resolve))

    expect(pendingFrames.size).toBe(1)
    const scheduledId = Array.from(pendingFrames.keys())[0]

    unsubscribe()

    expect(cancelledFrameIds).toContain(scheduledId)
    expect(pendingFrames.size).toBe(0)
    expect(subscriber).not.toHaveBeenCalled()

    releaseStream()
    await runPromise
  })
})

describe('ResponseGenerator pre-flight parallelization and context window lookup', () => {
  const createStreamChunk = (content: string): LLMResponseStreaming => ({
    id: 'chunk-1',
    model: 'llama3',
    object: 'chat.completion.chunk',
    choices: [
      {
        finish_reason: 'stop',
        delta: { content },
      },
    ],
  })

  const ollamaModel: ChatModel = {
    id: 'ollama-llama3',
    providerId: 'ollama',
    providerType: 'ollama',
    model: 'llama3',
  }

  it('skips getContextWindow on Turn 1 and uncalibrated turns while producing identical requestMessages', async () => {
    const getContextWindow = jest.fn().mockResolvedValue(32768)
    const streamResponse = jest.fn().mockResolvedValue(
      (async function* () {
        yield createStreamChunk('Hello')
      })(),
    )
    const providerClient = {
      getContextWindow,
      streamResponse,
    } as unknown as BaseLLMProvider<LLMProvider>

    const expectedRequestMessages = [
      { role: 'system' as const, content: 'sys' },
      { role: 'user' as const, content: 'Turn 1 message' },
    ]
    const generateRequestMessages = jest.fn().mockResolvedValue({
      requestMessages: expectedRequestMessages,
      requestChars: 100,
      didAdvanceHistoryStart: false,
    })
    const promptGenerator = {
      generateRequestMessages,
    } as unknown as PromptGenerator

    const toolManager = {
      listAvailableTools: jest.fn().mockResolvedValue([]),
    } as unknown as ToolManager

    const turn1Messages: ChatMessage[] = [
      {
        role: 'user',
        id: 'u1',
        content: null,
        promptContent: 'Turn 1 message',
        mentionables: [],
      },
    ]

    const generator = new ResponseGenerator({
      providerClient,
      model: ollamaModel,
      messages: turn1Messages,
      conversationId: 'conv-turn1',
      enableTools: false,
      maxAutoIterations: 1,
      promptGenerator,
      toolManager,
    })

    await generator.run()

    expect(getContextWindow).not.toHaveBeenCalled()
    expect(generateRequestMessages).toHaveBeenCalledWith({
      messages: turn1Messages,
      model: ollamaModel,
      contextWindow: undefined,
    })
    expect(streamResponse).toHaveBeenCalledWith(
      ollamaModel,
      expect.objectContaining({
        messages: expectedRequestMessages,
      }),
      expect.any(Object),
    )

    // Uncalibrated multi-turn (assistant missing prompt_tokens or requestChars) also skips lookup
    const uncalibratedMessages: ChatMessage[] = [
      ...turn1Messages,
      {
        role: 'assistant',
        id: 'a1',
        content: 'Reply without usage calibration',
        requestChars: 100,
      },
      {
        role: 'user',
        id: 'u2',
        content: null,
        promptContent: 'Turn 2 message',
        mentionables: [],
      },
    ]

    const generator2 = new ResponseGenerator({
      providerClient,
      model: ollamaModel,
      messages: uncalibratedMessages,
      conversationId: 'conv-uncalibrated',
      enableTools: false,
      maxAutoIterations: 1,
      promptGenerator,
      toolManager,
    })

    await generator2.run()
    expect(getContextWindow).not.toHaveBeenCalled()
  })

  it('starts listAvailableTools concurrently with prompt preparation on calibrated turns', async () => {
    const events: string[] = []
    let resolvePrompt: (value: {
      requestMessages: { role: 'user'; content: string }[]
      requestChars: number
      didAdvanceHistoryStart: boolean
    }) => void = () => {}

    const getContextWindow = jest.fn().mockImplementation(async () => {
      events.push('getContextWindow:start')
      return 32768
    })
    const streamResponse = jest.fn().mockResolvedValue(
      (async function* () {
        yield createStreamChunk('Done')
      })(),
    )
    const providerClient = {
      getContextWindow,
      streamResponse,
    } as unknown as BaseLLMProvider<LLMProvider>

    const generateRequestMessages = jest.fn().mockImplementation(
      () =>
        new Promise((resolve) => {
          events.push('generateRequestMessages:start')
          resolvePrompt = resolve
        }),
    )
    const promptGenerator = {
      generateRequestMessages,
    } as unknown as PromptGenerator

    const listAvailableTools = jest.fn().mockImplementation(async () => {
      events.push('listAvailableTools:start')
      return [
        {
          name: 'read_note',
          description: 'Read a note',
          inputSchema: { type: 'object', properties: {} },
        },
      ]
    })
    const toolManager = {
      listAvailableTools,
    } as unknown as ToolManager

    const calibratedMessages: ChatMessage[] = [
      {
        role: 'user',
        id: 'u1',
        content: null,
        promptContent: 'First turn',
        mentionables: [],
      },
      {
        role: 'assistant',
        id: 'a1',
        content: 'First reply',
        requestChars: 200,
        metadata: {
          usage: {
            prompt_tokens: 50,
            completion_tokens: 20,
            total_tokens: 70,
          },
        },
      },
      {
        role: 'user',
        id: 'u2',
        content: null,
        promptContent: 'Second turn',
        mentionables: [],
      },
    ]

    const generator = new ResponseGenerator({
      providerClient,
      model: ollamaModel,
      messages: calibratedMessages,
      conversationId: 'conv-parallel',
      enableTools: true,
      maxAutoIterations: 1,
      promptGenerator,
      toolManager,
    })

    const runPromise = generator.run()
    // Let microtasks flush so getContextWindow resolves and generateRequestMessages starts
    await new Promise((resolve) => setImmediate(resolve))

    expect(getContextWindow).toHaveBeenCalledTimes(1)
    expect(listAvailableTools).toHaveBeenCalledTimes(1)
    expect(generateRequestMessages).toHaveBeenCalledTimes(1)
    // listAvailableTools started before generateRequestMessages resolved
    expect(events).toContain('listAvailableTools:start')
    expect(events).toContain('generateRequestMessages:start')
    expect(streamResponse).not.toHaveBeenCalled()

    resolvePrompt({
      requestMessages: [{ role: 'user', content: 'Second turn' }],
      requestChars: 250,
      didAdvanceHistoryStart: false,
    })

    await runPromise

    expect(generateRequestMessages).toHaveBeenCalledTimes(1)
    expect(generateRequestMessages.mock.calls[0][0].messages).toEqual(
      calibratedMessages,
    )
    expect(generateRequestMessages.mock.calls[0][0].model).toEqual(ollamaModel)
    await expect(
      Promise.resolve(generateRequestMessages.mock.calls[0][0].contextWindow),
    ).resolves.toBe(32768)
    expect(streamResponse).toHaveBeenCalledTimes(1)
  })

  it('resolves run() immediately when aborted during a pending getContextWindow without calling streamResponse or canceling shared lookup', async () => {
    const controller = new AbortController()
    let resolveLookup: (value: number) => void = () => {}
    const sharedLookupPromise = new Promise<number>((resolve) => {
      resolveLookup = resolve
    })

    const getContextWindow = jest.fn().mockReturnValue(sharedLookupPromise)
    const streamResponse = jest.fn()
    const providerClient = {
      getContextWindow,
      streamResponse,
    } as unknown as BaseLLMProvider<LLMProvider>

    const generateRequestMessages = jest.fn().mockResolvedValue({
      requestMessages: [{ role: 'user', content: 'Second turn' }],
      requestChars: 250,
      didAdvanceHistoryStart: false,
    })
    const promptGenerator = {
      generateRequestMessages,
    } as unknown as PromptGenerator

    const toolManager = {
      listAvailableTools: jest.fn().mockResolvedValue([]),
    } as unknown as ToolManager

    const calibratedMessages: ChatMessage[] = [
      {
        role: 'user',
        id: 'u1',
        content: null,
        promptContent: 'First turn',
        mentionables: [],
      },
      {
        role: 'assistant',
        id: 'a1',
        content: 'First reply',
        requestChars: 200,
        metadata: {
          usage: {
            prompt_tokens: 50,
            completion_tokens: 20,
            total_tokens: 70,
          },
        },
      },
      {
        role: 'user',
        id: 'u2',
        content: null,
        promptContent: 'Second turn',
        mentionables: [],
      },
    ]

    const generator = new ResponseGenerator({
      providerClient,
      model: ollamaModel,
      messages: calibratedMessages,
      conversationId: 'conv-abort-lookup',
      enableTools: true,
      maxAutoIterations: 1,
      promptGenerator,
      toolManager,
      abortSignal: controller.signal,
    })

    const runPromise = generator.run()
    await new Promise((resolve) => setImmediate(resolve))

    expect(getContextWindow).toHaveBeenCalledTimes(1)
    controller.abort()

    await expect(runPromise).resolves.toBeUndefined()
    expect(streamResponse).not.toHaveBeenCalled()

    // Shared provider cache promise still resolves cleanly for other callers
    resolveLookup(65536)
    await expect(sharedLookupPromise).resolves.toBe(65536)
  })
})

describe('ResponseGenerator partial assistant continuation', () => {
  const model: ChatModel = {
    id: 'test-model',
    providerId: 'openai',
    providerType: 'openai',
    model: 'gpt-4o',
  }

  const createChunk = (
    content: string,
    toolCalls?: LLMResponseStreaming['choices'][0]['delta']['tool_calls'],
  ): LLMResponseStreaming => ({
    id: 'chunk-1',
    model: 'gpt-4o',
    object: 'chat.completion.chunk',
    choices: [
      {
        finish_reason: 'stop',
        delta: {
          content,
          ...(toolCalls ? { tool_calls: toolCalls } : {}),
        },
      },
    ],
  })

  it('appends a transient user continuation instruction on the first iteration without mutating chat history', async () => {
    const streamResponse = jest.fn().mockResolvedValue(
      (async function* () {
        yield createChunk('...and here is the rest.')
      })(),
    )
    const providerClient = {
      streamResponse,
      getContextWindow: jest.fn().mockResolvedValue(undefined),
    } as unknown as BaseLLMProvider<LLMProvider>

    const originalRequestMessages = [
      { role: 'user' as const, content: 'Write a story' },
      { role: 'assistant' as const, content: 'Once upon a time' },
    ]
    const promptGenerator = {
      generateRequestMessages: jest.fn().mockResolvedValue({
        requestMessages: originalRequestMessages,
        requestChars: 42,
        didAdvanceHistoryStart: false,
      }),
    } as unknown as PromptGenerator

    const toolManager = {
      listAvailableTools: jest.fn().mockResolvedValue([]),
    } as unknown as ToolManager

    const inputMessages: ChatMessage[] = [
      {
        role: 'user',
        id: 'u1',
        content: null,
        promptContent: 'Write a story',
        mentionables: [],
      },
      {
        role: 'assistant',
        id: 'a1',
        content: 'Once upon a time',
      },
    ]

    const generator = new ResponseGenerator({
      providerClient,
      model,
      messages: inputMessages,
      conversationId: 'conv-continue',
      enableTools: false,
      continueFromPartialAssistant: true,
      maxAutoIterations: 2,
      promptGenerator,
      toolManager,
    })

    let emittedResponses: ChatMessage[] = []
    generator.subscribe((messages) => {
      emittedResponses = messages
    })

    await generator.run()

    expect(streamResponse).toHaveBeenCalledTimes(1)
    const sentMessages = streamResponse.mock.calls[0][1].messages
    expect(sentMessages).toHaveLength(3)
    expect(sentMessages[0]).toEqual({ role: 'user', content: 'Write a story' })
    expect(sentMessages[1]).toEqual({
      role: 'assistant',
      content: 'Once upon a time',
    })
    expect(sentMessages[2].role).toBe('user')
    expect(sentMessages[2].content).toMatch(/continue/i)
    expect(sentMessages[2].content).toMatch(/without repeating/i)

    // Original requestMessages array and inputMessages must not be mutated
    expect(originalRequestMessages).toHaveLength(2)
    expect(inputMessages).toHaveLength(2)
    expect(
      inputMessages[1].role === 'assistant' && inputMessages[1].content,
    ).toBe('Once upon a time')
    // Emitted response extends the partial assistant message in place (no transient user message)
    expect(emittedResponses).toHaveLength(1)
    expect(emittedResponses[0].role).toBe('assistant')
    expect(emittedResponses[0].id).toBe('a1')
    if (emittedResponses[0].role === 'assistant') {
      expect(emittedResponses[0].content).toBe(
        'Once upon a time...and here is the rest.',
      )
    }
  })

  it('heals split <smtcmp_block> and <think> tags in place and merges metadata across repeated continuations', async () => {
    const nowSpy = jest.spyOn(Date, 'now')
    nowSpy
      .mockReturnValueOnce(1_000)
      .mockReturnValueOnce(1_250)
      .mockReturnValueOnce(2_000)
      .mockReturnValueOnce(2_400)

    const streamResponse = jest
      .fn()
      .mockResolvedValueOnce(
        (async function* () {
          yield {
            id: 'chunk-1',
            model: 'gpt-4o-mini',
            object: 'chat.completion.chunk' as const,
            choices: [
              {
                finish_reason: null,
                delta: {
                  reasoning: ' step 2',
                  content: 'line 2\n',
                  annotations: [
                    {
                      type: 'url_citation' as const,
                      url_citation: {
                        url: 'https://example.com/a',
                        title: 'Duplicate',
                      },
                    },
                    {
                      type: 'url_citation' as const,
                      url_citation: {
                        url: 'https://example.com/b',
                        title: 'Second',
                      },
                    },
                  ],
                  providerMetadata: {
                    deepseek: { reasoningContent: 'ds-thought' },
                  },
                },
              },
            ],
          }
        })(),
      )
      .mockResolvedValueOnce(
        (async function* () {
          yield {
            id: 'chunk-2',
            model: 'gpt-4o-mini',
            object: 'chat.completion.chunk' as const,
            usage: {
              prompt_tokens: 150,
              completion_tokens: 40,
              total_tokens: 190,
            },
            choices: [
              {
                finish_reason: 'stop',
                delta: {
                  content: 'line 3\n</smtcmp_block>',
                },
              },
            ],
          }
        })(),
      )
    const providerClient = {
      streamResponse,
      getContextWindow: jest.fn().mockResolvedValue(undefined),
    } as unknown as BaseLLMProvider<LLMProvider>

    const promptGenerator = {
      generateRequestMessages: jest.fn().mockResolvedValue({
        requestMessages: [
          { role: 'user' as const, content: 'Edit note.md' },
          { role: 'assistant' as const, content: 'partial' },
        ],
        requestChars: 80,
        didAdvanceHistoryStart: false,
      }),
    } as unknown as PromptGenerator

    const toolManager = {
      listAvailableTools: jest.fn().mockResolvedValue([]),
    } as unknown as ToolManager

    let chatMessages: ChatMessage[] = [
      {
        role: 'user',
        id: 'u1',
        content: null,
        promptContent: 'Edit note.md',
        mentionables: [],
      },
      {
        role: 'assistant',
        id: 'a1',
        content:
          '<think>planning</think><smtcmp_block filename="note.md" language="markdown">\nline 1\n',
        reasoning: 'step 1',
        annotations: [
          {
            type: 'url_citation',
            url_citation: { url: 'https://example.com/a', title: 'First' },
          },
        ],
        providerMetadata: {
          gemini: { thoughtSignature: 'sig-1' },
          anthropic: {
            compaction: { type: 'compaction', content: 'compacted-summary' },
          },
          xai: {
            compaction: {
              type: 'compaction',
              encrypted_content: 'enc-xai',
            },
            tailLength: 2,
            contextTokens: 4000,
          },
        },
        metadata: {
          model,
          durationMs: 500,
          usage: {
            prompt_tokens: 100,
            completion_tokens: 20,
            total_tokens: 120,
          },
        },
      },
    ]

    const firstContinue = new ResponseGenerator({
      providerClient,
      model,
      messages: chatMessages,
      conversationId: 'conv-repeat',
      enableTools: false,
      continueFromPartialAssistant: true,
      maxAutoIterations: 1,
      promptGenerator,
      toolManager,
    })
    firstContinue.subscribe((responseMessages) => {
      const merged = mergeResponseMessages(chatMessages, 'a1', responseMessages)
      if (merged) chatMessages = merged
    })
    await firstContinue.run()

    expect(chatMessages).toHaveLength(2)
    expect(chatMessages[1].id).toBe('a1')
    if (chatMessages[1].role === 'assistant') {
      expect(chatMessages[1].reasoning).toBe('step 1 step 2')
      expect(chatMessages[1].metadata?.durationMs).toBe(750)
      expect(chatMessages[1].metadata?.usage).toEqual({
        prompt_tokens: 100,
        completion_tokens: 20,
        total_tokens: 120,
      })
      expect(chatMessages[1].annotations).toEqual([
        {
          type: 'url_citation',
          url_citation: { url: 'https://example.com/a', title: 'First' },
        },
        {
          type: 'url_citation',
          url_citation: { url: 'https://example.com/b', title: 'Second' },
        },
      ])
      expect(chatMessages[1].providerMetadata).toEqual({
        anthropic: {
          compaction: { type: 'compaction', content: 'compacted-summary' },
        },
        xai: {
          compaction: {
            type: 'compaction',
            encrypted_content: 'enc-xai',
          },
          tailLength: 2,
        },
        deepseek: { reasoningContent: 'ds-thought' },
      })
    }

    const secondContinue = new ResponseGenerator({
      providerClient,
      model,
      messages: chatMessages,
      conversationId: 'conv-repeat',
      enableTools: false,
      continueFromPartialAssistant: true,
      maxAutoIterations: 1,
      promptGenerator,
      toolManager,
    })
    secondContinue.subscribe((responseMessages) => {
      const merged = mergeResponseMessages(chatMessages, 'a1', responseMessages)
      if (merged) chatMessages = merged
    })
    await secondContinue.run()

    expect(chatMessages).toHaveLength(2)
    expect(chatMessages[1].id).toBe('a1')
    if (chatMessages[1].role === 'assistant') {
      expect(chatMessages[1].metadata?.durationMs).toBe(1150)
      expect(chatMessages[1].metadata?.usage).toEqual({
        prompt_tokens: 150,
        completion_tokens: 40,
        total_tokens: 190,
      })
      const parsed = parseTagContents(chatMessages[1].content)
      expect(parsed).toEqual([
        { type: 'think', content: 'planning' },
        {
          type: 'smtcmp_block',
          filename: 'note.md',
          language: 'markdown',
          startLine: undefined,
          endLine: undefined,
          content: 'line 1\nline 2\nline 3',
        },
      ])
    }
  })

  it('replaces unexecuted partial toolCallRequests with the continuation tool calls', async () => {
    const streamResponse = jest
      .fn()
      .mockResolvedValueOnce(
        (async function* () {
          yield createChunk(' and more', [
            {
              index: 0,
              id: 'call-1',
              type: 'function',
              function: {
                name: 'vault__read',
                arguments: '{"path":"updated.md"}',
              },
            },
            {
              index: 1,
              id: 'call-2',
              type: 'function',
              function: { name: 'vault__read', arguments: '{"path":"b.md"}' },
            },
          ])
        })(),
      )
      .mockResolvedValueOnce(
        (async function* () {
          yield createChunk('All done.')
        })(),
      )
    const providerClient = {
      streamResponse,
      getContextWindow: jest.fn().mockResolvedValue(undefined),
    } as unknown as BaseLLMProvider<LLMProvider>

    const promptGenerator = {
      generateRequestMessages: jest.fn().mockResolvedValue({
        requestMessages: [
          { role: 'user' as const, content: 'Read files' },
          { role: 'assistant' as const, content: 'Reading' },
        ],
        requestChars: 50,
        didAdvanceHistoryStart: false,
      }),
    } as unknown as PromptGenerator

    const toolManager = {
      listAvailableTools: jest.fn().mockResolvedValue([
        {
          name: 'vault__read',
          description: 'Read a note',
          inputSchema: { type: 'object', properties: {} },
        },
      ]),
      prepareCall: jest.fn().mockResolvedValue({
        status: ToolCallResponseStatus.Running,
      }),
      callTool: jest.fn().mockResolvedValue({
        status: ToolCallResponseStatus.Success,
        data: { type: 'text', text: 'ok' },
      }),
    } as unknown as ToolManager

    const generator = new ResponseGenerator({
      providerClient,
      model,
      messages: [
        {
          role: 'user',
          id: 'u1',
          content: null,
          promptContent: 'Read files',
          mentionables: [],
        },
        {
          role: 'assistant',
          id: 'a1',
          content: 'Reading',
          toolCallRequests: [
            {
              id: 'call-stale',
              name: 'vault__read',
              arguments: '{"path":"stale.md"}',
            },
            {
              id: 'call-1',
              name: 'vault__read',
              arguments: '{"path":"old.md"}',
            },
          ],
        },
      ],
      conversationId: 'conv-replace-tc',
      enableTools: true,
      continueFromPartialAssistant: true,
      maxAutoIterations: 2,
      promptGenerator,
      toolManager,
    })

    let emittedResponses: ChatMessage[] = []
    generator.subscribe((messages) => {
      emittedResponses = messages
    })
    await generator.run()

    expect(emittedResponses[0].id).toBe('a1')
    if (emittedResponses[0].role === 'assistant') {
      expect(emittedResponses[0].toolCallRequests).toEqual([
        {
          id: 'call-1',
          name: 'vault__read',
          arguments: '{"path":"updated.md"}',
        },
        { id: 'call-2', name: 'vault__read', arguments: '{"path":"b.md"}' },
      ])
    }
  })

  it('attaches the new response thoughtSignature to new tool calls in mock Gemini requests (same model and model change)', async () => {
    const geminiModelA: ChatModel = {
      providerType: 'gemini',
      providerId: 'gemini',
      id: 'gemini-a',
      model: 'gemini-2.5-pro',
    }
    const geminiModelB: ChatModel = {
      providerType: 'gemini',
      providerId: 'gemini',
      id: 'gemini-b',
      model: 'gemini-2.5-flash',
    }
    const openaiModel: ChatModel = {
      providerType: 'openai',
      providerId: 'openai',
      id: 'openai-b',
      model: 'gpt-4o-mini',
    }

    const createGeminiToolChunk = (
      text: string,
      toolCallId: string,
      thoughtSignature?: string,
    ): LLMResponseStreaming => ({
      id: `chunk-${toolCallId}`,
      model: 'gemini-2.5-pro',
      object: 'chat.completion.chunk',
      choices: [
        {
          finish_reason: null,
          delta: {
            content: text,
            tool_calls: [
              {
                index: 0,
                id: toolCallId,
                type: 'function',
                function: {
                  name: 'vault__read',
                  arguments: '{"path":"note.md"}',
                },
              },
            ],
            ...(thoughtSignature && {
              providerMetadata: { gemini: { thoughtSignature } },
            }),
          },
        },
      ],
    })

    const runContinuation = async ({
      continueModel,
      continuationThoughtSignature,
    }: {
      continueModel: ChatModel
      continuationThoughtSignature?: string
    }) => {
      const capturedRequests: RequestMessage[][] = []

      const streamResponse = jest
        .fn()
        .mockImplementationOnce((_m, req: { messages: RequestMessage[] }) => {
          capturedRequests.push(req.messages)
          return Promise.resolve(
            (async function* () {
              yield createGeminiToolChunk(
                ' checking note.',
                'call-new',
                continuationThoughtSignature,
              )
            })(),
          )
        })
        .mockImplementationOnce((_m, req: { messages: RequestMessage[] }) => {
          capturedRequests.push(req.messages)
          return Promise.resolve(
            (async function* () {
              yield createChunk('Finished.')
            })(),
          )
        })

      const providerClient = {
        streamResponse,
        getContextWindow: jest.fn().mockResolvedValue(undefined),
      } as unknown as BaseLLMProvider<LLMProvider>

      const generateRequestMessages = jest
        .fn()
        .mockImplementation(({ messages }: { messages: ChatMessage[] }) =>
          Promise.resolve({
            requestMessages: messages.flatMap((msg): RequestMessage[] => {
              if (msg.role === 'user') {
                return [
                  {
                    role: 'user',
                    content:
                      typeof msg.promptContent === 'string'
                        ? msg.promptContent
                        : '',
                  },
                ]
              }
              if (msg.role === 'assistant') {
                return [
                  {
                    role: 'assistant',
                    content: msg.content,
                    tool_calls: msg.toolCallRequests,
                    providerMetadata: msg.providerMetadata,
                  },
                ]
              }
              return msg.toolCalls.map((tc) => ({
                role: 'tool',
                tool_call: tc.request,
                content:
                  tc.response.status === ToolCallResponseStatus.Success
                    ? tc.response.data.text
                    : '',
              }))
            }),
            requestChars: 100,
            didAdvanceHistoryStart: false,
          }),
        )

      const promptGenerator = {
        generateRequestMessages,
      } as unknown as PromptGenerator

      const toolManager = {
        listAvailableTools: jest.fn().mockResolvedValue([
          {
            name: 'vault__read',
            description: 'Read a note',
            inputSchema: { type: 'object', properties: {} },
          },
        ]),
        prepareCall: jest.fn().mockResolvedValue({
          status: ToolCallResponseStatus.Running,
        }),
        callTool: jest.fn().mockResolvedValue({
          status: ToolCallResponseStatus.Success,
          data: { type: 'text', text: 'note body' },
        }),
      } as unknown as ToolManager

      let chatMessages: ChatMessage[] = [
        {
          role: 'user',
          id: 'u1',
          content: null,
          promptContent: 'Read note.md',
          mentionables: [],
        },
        {
          role: 'assistant',
          id: 'a1',
          content: 'Partial answer',
          providerMetadata: {
            gemini: { thoughtSignature: 'sig-old' },
          },
          metadata: { model: geminiModelA },
        },
      ]

      const generator = new ResponseGenerator({
        providerClient,
        model: continueModel,
        messages: chatMessages,
        conversationId: 'conv-gemini-meta',
        enableTools: true,
        continueFromPartialAssistant: true,
        maxAutoIterations: 2,
        promptGenerator,
        toolManager,
      })
      generator.subscribe((responseMessages) => {
        const merged = mergeResponseMessages(
          chatMessages,
          'a1',
          responseMessages,
        )
        if (merged) chatMessages = merged
      })
      await generator.run()

      return { capturedRequests, chatMessages }
    }

    // 1. Same model (Gemini -> Gemini): new tool call gets sig-new, not sig-old
    const sameModel = await runContinuation({
      continueModel: geminiModelA,
      continuationThoughtSignature: 'sig-new',
    })
    // Initial continuation request still carried the previous answer's signature
    const firstReqAssistant = sameModel.capturedRequests[0][1]
    expect(firstReqAssistant.role).toBe('assistant')
    if (firstReqAssistant.role === 'assistant') {
      expect(firstReqAssistant.providerMetadata).toEqual({
        gemini: { thoughtSignature: 'sig-old' },
      })
    }
    // Follow-up request after tool execution attaches sig-new to the new tool call
    expect(
      GeminiProvider.parseRequestMessage(sameModel.capturedRequests[1][1]),
    ).toEqual({
      role: 'model',
      parts: [
        { text: 'Partial answer checking note.' },
        {
          functionCall: {
            name: 'vault__read',
            args: { path: 'note.md' },
          },
          thoughtSignature: 'sig-new',
        },
      ],
    })

    // 2. Model change (Gemini A -> Gemini B with new signature)
    const switchedGemini = await runContinuation({
      continueModel: geminiModelB,
      continuationThoughtSignature: 'sig-model-b',
    })
    expect(
      GeminiProvider.parseRequestMessage(switchedGemini.capturedRequests[1][1]),
    ).toEqual({
      role: 'model',
      parts: [
        { text: 'Partial answer checking note.' },
        {
          functionCall: {
            name: 'vault__read',
            args: { path: 'note.md' },
          },
          thoughtSignature: 'sig-model-b',
        },
      ],
    })

    // 3. Model change (Gemini A -> OpenAI with no Gemini signature): stale sig-old must NOT attach
    const switchedOpenAI = await runContinuation({
      continueModel: openaiModel,
      continuationThoughtSignature: undefined,
    })
    expect(
      GeminiProvider.parseRequestMessage(switchedOpenAI.capturedRequests[1][1]),
    ).toEqual({
      role: 'model',
      parts: [
        { text: 'Partial answer checking note.' },
        {
          functionCall: {
            name: 'vault__read',
            args: { path: 'note.md' },
          },
        },
      ],
    })
  })

  it('heals split <think> tags in place across continuation', async () => {
    const streamResponse = jest.fn().mockResolvedValue(
      (async function* () {
        yield createChunk(' and step 2</think>Final answer.')
      })(),
    )
    const providerClient = {
      streamResponse,
      getContextWindow: jest.fn().mockResolvedValue(undefined),
    } as unknown as BaseLLMProvider<LLMProvider>

    const promptGenerator = {
      generateRequestMessages: jest.fn().mockResolvedValue({
        requestMessages: [
          { role: 'user' as const, content: 'Think carefully' },
          { role: 'assistant' as const, content: '<think>step 1' },
        ],
        requestChars: 40,
        didAdvanceHistoryStart: false,
      }),
    } as unknown as PromptGenerator

    const toolManager = {
      listAvailableTools: jest.fn().mockResolvedValue([]),
    } as unknown as ToolManager

    const generator = new ResponseGenerator({
      providerClient,
      model,
      messages: [
        {
          role: 'user',
          id: 'u1',
          content: null,
          promptContent: 'Think carefully',
          mentionables: [],
        },
        {
          role: 'assistant',
          id: 'a1',
          content: '<think>step 1',
        },
      ],
      conversationId: 'conv-think',
      enableTools: false,
      continueFromPartialAssistant: true,
      maxAutoIterations: 1,
      promptGenerator,
      toolManager,
    })

    let emittedResponses: ChatMessage[] = []
    generator.subscribe((messages) => {
      emittedResponses = messages
    })
    await generator.run()

    expect(emittedResponses).toHaveLength(1)
    expect(emittedResponses[0].id).toBe('a1')
    if (emittedResponses[0].role === 'assistant') {
      expect(parseTagContents(emittedResponses[0].content)).toEqual([
        { type: 'think', content: 'step 1 and step 2' },
        { type: 'string', content: 'Final answer.' },
      ])
    }
  })

  it('splices tool and follow-up assistant messages without duplicating the continued assistant in subsequent iterations', async () => {
    const streamResponse = jest
      .fn()
      .mockResolvedValueOnce(
        (async function* () {
          yield createChunk('the note.', [
            {
              index: 0,
              id: 'call-1',
              type: 'function',
              function: { name: 'vault__read', arguments: '{"path":"a.md"}' },
            },
          ])
        })(),
      )
      .mockResolvedValueOnce(
        (async function* () {
          yield createChunk('Done reading.')
        })(),
      )
    const providerClient = {
      streamResponse,
      getContextWindow: jest.fn().mockResolvedValue(undefined),
    } as unknown as BaseLLMProvider<LLMProvider>

    const generateRequestMessages = jest
      .fn()
      .mockImplementation(({ messages }: { messages: ChatMessage[] }) => {
        const last = messages[messages.length - 1]
        return Promise.resolve({
          requestMessages:
            last?.role === 'assistant'
              ? [
                  { role: 'user' as const, content: 'Read a.md' },
                  { role: 'assistant' as const, content: last.content },
                ]
              : [
                  { role: 'user' as const, content: 'Read a.md' },
                  {
                    role: 'assistant' as const,
                    content: 'Let me check the note.',
                  },
                  {
                    role: 'tool' as const,
                    tool_call: {
                      id: 'call-1',
                      name: 'vault__read',
                      arguments: '{"path":"a.md"}',
                    },
                    content: 'note contents',
                  },
                ],
          requestChars: 100,
          didAdvanceHistoryStart: false,
        })
      })
    const promptGenerator = {
      generateRequestMessages,
    } as unknown as PromptGenerator

    const toolManager = {
      listAvailableTools: jest.fn().mockResolvedValue([
        {
          name: 'vault__read',
          description: 'Read a note',
          inputSchema: { type: 'object', properties: {} },
        },
      ]),
      prepareCall: jest.fn().mockResolvedValue({
        status: ToolCallResponseStatus.Running,
      }),
      callTool: jest.fn().mockResolvedValue({
        status: ToolCallResponseStatus.Success,
        data: { type: 'text', text: 'note contents' },
      }),
    } as unknown as ToolManager

    let chatMessages: ChatMessage[] = [
      {
        role: 'user',
        id: 'u1',
        content: null,
        promptContent: 'Read a.md',
        mentionables: [],
      },
      {
        role: 'assistant',
        id: 'a1',
        content: 'Let me check ',
      },
    ]

    const generator = new ResponseGenerator({
      providerClient,
      model,
      messages: chatMessages,
      conversationId: 'conv-tools',
      enableTools: true,
      continueFromPartialAssistant: true,
      maxAutoIterations: 3,
      promptGenerator,
      toolManager,
    })
    generator.subscribe((responseMessages) => {
      const merged = mergeResponseMessages(chatMessages, 'a1', responseMessages)
      if (merged) chatMessages = merged
    })

    await generator.run()

    // Iteration 2 must receive [u1, a1 (extended), tool] with NO duplicate a1
    expect(generateRequestMessages).toHaveBeenCalledTimes(2)
    const secondIterMessages = generateRequestMessages.mock.calls[1][0]
      .messages as ChatMessage[]
    expect(secondIterMessages.map((m) => m.role)).toEqual([
      'user',
      'assistant',
      'tool',
    ])
    expect(secondIterMessages.filter((m) => m.id === 'a1')).toHaveLength(1)
    if (secondIterMessages[1].role === 'assistant') {
      expect(secondIterMessages[1].content).toBe('Let me check the note.')
    }

    // Final chat history has [u1, a1 (extended), tool, a2]
    expect(chatMessages).toHaveLength(4)
    expect(chatMessages.map((m) => m.role)).toEqual([
      'user',
      'assistant',
      'tool',
      'assistant',
    ])
    expect(chatMessages[1].id).toBe('a1')
    expect(chatMessages[3].id).not.toBe('a1')
    if (chatMessages[3].role === 'assistant') {
      expect(chatMessages[3].content).toBe('Done reading.')
    }
  })

  it('does not extend clientCompaction or liveVoice assistant messages in place', async () => {
    const streamResponse = jest
      .fn()
      .mockResolvedValueOnce(
        (async function* () {
          yield createChunk('After compaction')
        })(),
      )
      .mockResolvedValueOnce(
        (async function* () {
          yield createChunk('After voice')
        })(),
      )
    const providerClient = {
      streamResponse,
      getContextWindow: jest.fn().mockResolvedValue(undefined),
    } as unknown as BaseLLMProvider<LLMProvider>

    const promptGenerator = {
      generateRequestMessages: jest.fn().mockResolvedValue({
        requestMessages: [
          { role: 'user' as const, content: 'Hi' },
          { role: 'assistant' as const, content: 'Existing' },
        ],
        requestChars: 20,
        didAdvanceHistoryStart: false,
      }),
    } as unknown as PromptGenerator

    const toolManager = {
      listAvailableTools: jest.fn().mockResolvedValue([]),
    } as unknown as ToolManager

    const compactedGen = new ResponseGenerator({
      providerClient,
      model,
      messages: [
        {
          role: 'assistant',
          id: 'a-compact',
          content: 'Existing',
          clientCompaction: { summary: 'Summary', mode: 'manual' },
        },
      ],
      conversationId: 'conv-compact',
      enableTools: false,
      continueFromPartialAssistant: true,
      maxAutoIterations: 1,
      promptGenerator,
      toolManager,
    })
    let compactedOut: ChatMessage[] = []
    compactedGen.subscribe((msgs) => {
      compactedOut = msgs
    })
    await compactedGen.run()

    expect(compactedOut).toHaveLength(1)
    expect(compactedOut[0].id).not.toBe('a-compact')
    if (compactedOut[0].role === 'assistant') {
      expect(compactedOut[0].content).toBe('After compaction')
    }

    const voiceGen = new ResponseGenerator({
      providerClient,
      model,
      messages: [
        {
          role: 'assistant',
          id: 'a-voice',
          content: 'Spoken reply',
          liveVoice: true,
        },
      ],
      conversationId: 'conv-voice',
      enableTools: false,
      continueFromPartialAssistant: true,
      maxAutoIterations: 1,
      promptGenerator,
      toolManager,
    })
    let voiceOut: ChatMessage[] = []
    voiceGen.subscribe((msgs) => {
      voiceOut = msgs
    })
    await voiceGen.run()

    expect(voiceOut).toHaveLength(1)
    expect(voiceOut[0].id).not.toBe('a-voice')
    if (voiceOut[0].role === 'assistant') {
      expect(voiceOut[0].content).toBe('After voice')
    }
  })

  it('leaves the original partial assistant message intact if continuation fails or aborts before any delta arrives', async () => {
    const providerClient = {
      streamResponse: jest
        .fn()
        .mockResolvedValueOnce(
          (async function* () {
            yield {
              id: 'empty-chunk',
              model: 'gpt-4o-mini',
              object: 'chat.completion.chunk' as const,
              choices: [{ finish_reason: null, delta: { role: 'assistant' } }],
            }
            throw new Error('Network failure before content')
          })(),
        )
        .mockResolvedValueOnce({
          [Symbol.asyncIterator]() {
            return {
              next() {
                const err = new Error('Aborted')
                err.name = 'AbortError'
                return Promise.reject(err)
              },
            }
          },
        }),
      getContextWindow: jest.fn().mockResolvedValue(undefined),
    } as unknown as BaseLLMProvider<LLMProvider>

    const promptGenerator = {
      generateRequestMessages: jest.fn().mockResolvedValue({
        requestMessages: [
          { role: 'user' as const, content: 'Write' },
          { role: 'assistant' as const, content: 'Partial text' },
        ],
        requestChars: 20,
        didAdvanceHistoryStart: false,
      }),
    } as unknown as PromptGenerator

    const toolManager = {
      listAvailableTools: jest.fn().mockResolvedValue([]),
    } as unknown as ToolManager

    const originalPartial: ChatMessage = {
      role: 'assistant',
      id: 'a1',
      content: 'Partial text',
      metadata: { model, durationMs: 300 },
    }

    const failingGen = new ResponseGenerator({
      providerClient,
      model,
      messages: [originalPartial],
      conversationId: 'conv-fail',
      enableTools: false,
      continueFromPartialAssistant: true,
      maxAutoIterations: 1,
      promptGenerator,
      toolManager,
    })
    const onFailUpdate = jest.fn()
    failingGen.subscribe(onFailUpdate)

    await expect(failingGen.run()).rejects.toThrow(
      'Network failure before content',
    )
    expect(onFailUpdate).not.toHaveBeenCalled()
    expect(originalPartial).toEqual({
      role: 'assistant',
      id: 'a1',
      content: 'Partial text',
      metadata: { model, durationMs: 300 },
    })

    const abortController = new AbortController()
    const abortingGen = new ResponseGenerator({
      providerClient,
      model,
      messages: [originalPartial],
      conversationId: 'conv-abort',
      enableTools: false,
      continueFromPartialAssistant: true,
      maxAutoIterations: 1,
      promptGenerator,
      toolManager,
      abortSignal: abortController.signal,
    })
    const onAbortUpdate = jest.fn()
    abortingGen.subscribe(onAbortUpdate)

    await expect(abortingGen.run()).rejects.toThrow('Aborted')
    expect(onAbortUpdate).not.toHaveBeenCalled()
  })

  it('does not append continuation instruction when flag is false or last request message is not assistant', async () => {
    const streamResponse = jest
      .fn()
      .mockResolvedValueOnce(
        (async function* () {
          yield createChunk('Reply 1')
        })(),
      )
      .mockResolvedValueOnce(
        (async function* () {
          yield createChunk('Reply 2')
        })(),
      )
    const providerClient = {
      streamResponse,
      getContextWindow: jest.fn().mockResolvedValue(undefined),
    } as unknown as BaseLLMProvider<LLMProvider>

    const promptGenerator = {
      generateRequestMessages: jest
        .fn()
        .mockResolvedValueOnce({
          requestMessages: [
            { role: 'user' as const, content: 'Hello' },
            { role: 'assistant' as const, content: 'Partial' },
          ],
          requestChars: 20,
          didAdvanceHistoryStart: false,
        })
        .mockResolvedValueOnce({
          requestMessages: [{ role: 'user' as const, content: 'Hello' }],
          requestChars: 10,
          didAdvanceHistoryStart: false,
        }),
    } as unknown as PromptGenerator

    const toolManager = {
      listAvailableTools: jest.fn().mockResolvedValue([]),
    } as unknown as ToolManager

    const withoutFlag = new ResponseGenerator({
      providerClient,
      model,
      messages: [
        {
          role: 'user',
          id: 'u1',
          content: null,
          promptContent: 'Hello',
          mentionables: [],
        },
        { role: 'assistant', id: 'a1', content: 'Partial' },
      ],
      conversationId: 'conv-no-flag',
      enableTools: false,
      maxAutoIterations: 1,
      promptGenerator,
      toolManager,
    })
    await withoutFlag.run()
    expect(streamResponse.mock.calls[0][1].messages).toHaveLength(2)

    const endingWithUser = new ResponseGenerator({
      providerClient,
      model,
      messages: [
        {
          role: 'user',
          id: 'u1',
          content: null,
          promptContent: 'Hello',
          mentionables: [],
        },
      ],
      conversationId: 'conv-user-end',
      enableTools: false,
      continueFromPartialAssistant: true,
      maxAutoIterations: 1,
      promptGenerator,
      toolManager,
    })
    await endingWithUser.run()
    expect(streamResponse.mock.calls[1][1].messages).toHaveLength(1)
  })
})
