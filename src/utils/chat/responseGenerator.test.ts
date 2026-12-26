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

describe('ResponseGenerator built-in web search integration', () => {
  afterEach(() => {
    jest.restoreAllMocks()
  })

  const model = {
    id: 'test-model',
    providerId: 'openai',
    providerType: 'openai',
    model: 'gpt-4o',
  } as ChatModel

  const promptGenerator = {
    generateRequestMessages: jest.fn().mockResolvedValue({
      requestMessages: [{ role: 'user', content: 'latest news' }],
      requestStartId: 'msg-1',
      requestChars: 10,
    }),
  } as unknown as PromptGenerator

  it('runs web_search when tools and web search are enabled and only attaches url_citation annotations for cited links', async () => {
    const streamResponse = jest
      .fn()
      .mockResolvedValueOnce(
        (async function* () {
          yield {
            id: 'chunk-1',
            model: 'gpt-4o',
            object: 'chat.completion.chunk',
            choices: [
              {
                finish_reason: 'tool_calls',
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: 'tc-web-1',
                      type: 'function',
                      function: {
                        name: 'web_search',
                        arguments: JSON.stringify({ query: 'obsidian news' }),
                      },
                    },
                  ],
                },
              },
            ],
          } satisfies LLMResponseStreaming
        })(),
      )
      .mockResolvedValueOnce(
        (async function* () {
          yield {
            id: 'chunk-2',
            model: 'gpt-4o',
            object: 'chat.completion.chunk',
            choices: [
              {
                finish_reason: 'stop',
                delta: {
                  content:
                    'According to the [Obsidian Changelog](https://obsidian.md/changelog/), version 1.11 is out.',
                },
              },
            ],
          } satisfies LLMResponseStreaming
        })(),
      )

    const providerClient = {
      streamResponse,
      getContextWindow: jest.fn().mockResolvedValue(undefined),
    } as unknown as BaseLLMProvider<LLMProvider>

    const listAvailableTools = jest.fn().mockResolvedValue([
      {
        name: 'web_search',
        description: 'Search the web',
        inputSchema: {
          type: 'object',
          properties: { query: { type: 'string' } },
          required: ['query'],
        },
      },
    ])
    const prepareCall = jest.fn().mockResolvedValue({ status: 'running' })
    const callTool = jest.fn().mockResolvedValue({
      status: 'success',
      data: {
        type: 'text',
        text: JSON.stringify({
          query: 'obsidian news',
          provider: 'tavily',
          results: [
            {
              title: 'Obsidian Changelog',
              url: 'https://obsidian.md/changelog/',
              snippet: 'Version 1.11 released.',
            },
            {
              title: 'Uncited Result',
              url: 'https://example.com/uncited',
              snippet: 'Not referenced in the final answer.',
            },
            {
              title: 'Malicious',
              url: 'javascript:alert(1)',
              snippet: 'Should be ignored.',
            },
          ],
        }),
      },
    })
    const toolManager = {
      listAvailableTools,
      prepareCall,
      callTool,
    } as unknown as ToolManager

    const generator = new ResponseGenerator({
      providerClient,
      model,
      messages: [],
      conversationId: 'conv-web-1',
      enableTools: true,
      enableWebSearch: true,
      maxAutoIterations: 1,
      promptGenerator,
      toolManager,
    })

    let latestMessages: ChatMessage[] = []
    generator.subscribe((messages) => {
      latestMessages = messages
    })

    await generator.run()

    expect(listAvailableTools).toHaveBeenCalledWith({
      includeGeneralTools: true,
      includeWebSearch: true,
    })
    expect(prepareCall).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'web_search' }),
      'conv-web-1',
      { enableWebSearch: true },
    )
    expect(callTool).toHaveBeenCalledTimes(1)
    expect(streamResponse).toHaveBeenCalledTimes(2)
    expect(streamResponse.mock.calls[0][1].tools).toEqual([
      expect.objectContaining({
        type: 'function',
        function: expect.objectContaining({ name: 'web_search' }),
      }),
    ])

    const finalAssistant = [...latestMessages]
      .reverse()
      .find((m) => m.role === 'assistant')
    expect(finalAssistant?.role).toBe('assistant')
    if (finalAssistant?.role === 'assistant') {
      expect(finalAssistant.content).toContain('version 1.11')
      expect(finalAssistant.annotations).toEqual([
        {
          type: 'url_citation',
          url_citation: {
            url: 'https://obsidian.md/changelog/',
            title: 'Obsidian Changelog',
          },
        },
      ])
    }
  })

  it('does not label returned web_search links as annotations when the final answer cites none of them', async () => {
    const streamResponse = jest
      .fn()
      .mockResolvedValueOnce(
        (async function* () {
          yield {
            id: 'chunk-1',
            model: 'gpt-4o',
            object: 'chat.completion.chunk',
            choices: [
              {
                finish_reason: 'tool_calls',
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: 'tc-web-uncited',
                      type: 'function',
                      function: {
                        name: 'web_search',
                        arguments: JSON.stringify({ query: 'obscure topic' }),
                      },
                    },
                  ],
                },
              },
            ],
          } satisfies LLMResponseStreaming
        })(),
      )
      .mockResolvedValueOnce(
        (async function* () {
          yield {
            id: 'chunk-2',
            model: 'gpt-4o',
            object: 'chat.completion.chunk',
            choices: [
              {
                finish_reason: 'stop',
                delta: {
                  content: 'I could not find relevant information.',
                },
              },
            ],
          } satisfies LLMResponseStreaming
        })(),
      )

    const providerClient = {
      streamResponse,
      getContextWindow: jest.fn().mockResolvedValue(undefined),
    } as unknown as BaseLLMProvider<LLMProvider>

    const toolManager = {
      listAvailableTools: jest.fn().mockResolvedValue([
        {
          name: 'web_search',
          description: 'Search the web',
          inputSchema: {
            type: 'object',
            properties: { query: { type: 'string' } },
            required: ['query'],
          },
        },
      ]),
      prepareCall: jest.fn().mockResolvedValue({ status: 'running' }),
      callTool: jest.fn().mockResolvedValue({
        status: 'success',
        data: {
          type: 'text',
          text: JSON.stringify({
            query: 'obscure topic',
            provider: 'tavily',
            results: [
              {
                title: 'Unrelated Page',
                url: 'https://example.com/unrelated',
                snippet: 'Irrelevant snippet.',
              },
            ],
          }),
        },
      }),
    } as unknown as ToolManager

    const generator = new ResponseGenerator({
      providerClient,
      model,
      messages: [],
      conversationId: 'conv-web-uncited',
      enableTools: true,
      enableWebSearch: true,
      maxAutoIterations: 1,
      promptGenerator,
      toolManager,
    })

    let latestMessages: ChatMessage[] = []
    generator.subscribe((messages) => {
      latestMessages = messages
    })

    await generator.run()

    const finalAssistant = [...latestMessages]
      .reverse()
      .find((m) => m.role === 'assistant')
    expect(finalAssistant?.role).toBe('assistant')
    if (finalAssistant?.role === 'assistant') {
      expect(finalAssistant.annotations).toBeUndefined()
    }
  })

  it('omits web_search and executes zero external queries when global enableTools is false even if enableWebSearch is true', async () => {
    const streamResponse = jest.fn().mockResolvedValue(
      (async function* () {
        yield {
          id: 'chunk-1',
          model: 'gpt-4o',
          object: 'chat.completion.chunk',
          choices: [
            { finish_reason: 'stop', delta: { content: 'Private answer' } },
          ],
        } satisfies LLMResponseStreaming
      })(),
    )
    const providerClient = {
      streamResponse,
      getContextWindow: jest.fn().mockResolvedValue(undefined),
    } as unknown as BaseLLMProvider<LLMProvider>

    const listAvailableTools = jest.fn().mockResolvedValue([])
    const prepareCall = jest.fn()
    const callTool = jest.fn()
    const toolManager = {
      listAvailableTools,
      prepareCall,
      callTool,
    } as unknown as ToolManager

    const generator = new ResponseGenerator({
      providerClient,
      model,
      messages: [],
      conversationId: 'conv-tools-off',
      enableTools: false,
      enableWebSearch: true,
      maxAutoIterations: 1,
      promptGenerator,
      toolManager,
    })

    await generator.run()

    expect(listAvailableTools).not.toHaveBeenCalled()
    expect(prepareCall).not.toHaveBeenCalled()
    expect(callTool).not.toHaveBeenCalled()
    expect(streamResponse.mock.calls[0][1].tools).toBeUndefined()
  })

  it('omits web_search and makes zero tool list calls when both enableTools and enableWebSearch are false', async () => {
    const streamResponse = jest.fn().mockResolvedValue(
      (async function* () {
        yield {
          id: 'chunk-1',
          model: 'gpt-4o',
          object: 'chat.completion.chunk',
          choices: [
            { finish_reason: 'stop', delta: { content: 'Private answer' } },
          ],
        } satisfies LLMResponseStreaming
      })(),
    )
    const providerClient = {
      streamResponse,
      getContextWindow: jest.fn().mockResolvedValue(undefined),
    } as unknown as BaseLLMProvider<LLMProvider>

    const listAvailableTools = jest.fn().mockResolvedValue([])
    const toolManager = {
      listAvailableTools,
    } as unknown as ToolManager

    const generator = new ResponseGenerator({
      providerClient,
      model,
      messages: [],
      conversationId: 'conv-private',
      enableTools: false,
      enableWebSearch: false,
      maxAutoIterations: 1,
      promptGenerator,
      toolManager,
    })

    await generator.run()

    expect(listAvailableTools).not.toHaveBeenCalled()
    expect(streamResponse.mock.calls[0][1].tools).toBeUndefined()
  })
})
