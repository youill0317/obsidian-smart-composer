import { BaseLLMProvider } from '../../core/llm/base'
import { ToolManager } from '../../core/tools/toolManager'
import { ChatMessage } from '../../types/chat'
import { ChatModel } from '../../types/chat-model.types'
import { LLMResponseStreaming } from '../../types/llm/response'
import { LLMProvider } from '../../types/provider.types'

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

  it('runs automatic client compaction on non-compacting providers, persists anchor, and rebuilds request', async () => {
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
      } as ChatModel,
      messages: buildLongHistory(),
      conversationId: 'conv-auto',
      enableTools: false,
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
      } as ChatModel,
      messages: buildLongHistory(),
      conversationId: 'conv-fallback',
      enableTools: false,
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
      } as ChatModel,
      messages: buildLongHistory(),
      conversationId: 'conv-abort',
      enableTools: false,
      maxAutoIterations: 1,
      promptGenerator,
      toolManager,
      abortSignal: controller.signal,
    })

    await expect(generator.run()).rejects.toThrow('Aborted')
    expect(streamResponse).not.toHaveBeenCalled()
  })
})
