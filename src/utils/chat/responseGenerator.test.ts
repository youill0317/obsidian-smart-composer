import { BaseLLMProvider } from '../../core/llm/base'
import { ToolManager } from '../../core/tools/toolManager'
import { ChatMessage } from '../../types/chat'
import { ChatModel } from '../../types/chat-model.types'
import { LLMResponseStreaming } from '../../types/llm/response'
import { LLMProvider } from '../../types/provider.types'
import { ToolCallResponseStatus } from '../../types/tool-call.types'

import * as fetchAnnotationTitlesModule from './fetch-annotation-titles'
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
