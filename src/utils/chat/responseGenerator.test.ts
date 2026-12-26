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

describe('ResponseGenerator systemPromptConfig forwarding', () => {
  it('forwards per-chat systemPromptConfig to promptGenerator.generateRequestMessages', async () => {
    const providerClient = {
      streamResponse: jest.fn().mockResolvedValue(
        (async function* () {
          yield {
            id: 'chunk-1',
            model: 'gpt-4o',
            object: 'chat.completion.chunk',
            choices: [{ finish_reason: 'stop', delta: { content: 'Done' } }],
          } as LLMResponseStreaming
        })(),
      ),
      getContextWindow: jest.fn().mockResolvedValue(undefined),
    } as unknown as BaseLLMProvider<LLMProvider>

    const generateRequestMessages = jest.fn().mockResolvedValue({
      requestMessages: [],
      requestStartId: 'msg-1',
      requestChars: 10,
    })
    const promptGenerator = {
      generateRequestMessages,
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

    const systemPromptConfig = {
      mode: 'preset' as const,
      presetPath: 'Prompts/Editor.md',
      disableBuiltInPrompt: true,
    }

    const generator = new ResponseGenerator({
      providerClient,
      model,
      messages: [],
      conversationId: 'conv-1',
      enableTools: false,
      maxAutoIterations: 1,
      promptGenerator,
      toolManager,
      systemPromptConfig,
    })

    await generator.run()

    expect(generateRequestMessages).toHaveBeenCalledWith(
      expect.objectContaining({
        systemPromptConfig,
      }),
    )
  })
})
