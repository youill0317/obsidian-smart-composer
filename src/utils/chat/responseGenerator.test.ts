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

describe('ResponseGenerator built-in vault tool gating', () => {
  const createToolTestSetup = (options: {
    enableTools: boolean
    streamResponses: LLMResponseStreaming[][]
    prepareCall?: jest.Mock
    callTool?: jest.Mock
  }) => {
    let callIndex = 0
    const streamResponse = jest.fn().mockImplementation(async () => {
      const chunks = options.streamResponses[callIndex] ?? []
      callIndex += 1
      return (async function* () {
        for (const chunk of chunks) {
          yield chunk
        }
      })()
    })

    const providerClient = {
      streamResponse,
      getContextWindow: jest.fn().mockResolvedValue(undefined),
    } as unknown as BaseLLMProvider<LLMProvider>

    const promptGenerator = {
      generateRequestMessages: jest.fn().mockResolvedValue({
        requestMessages: [],
        requestStartId: 'msg-1',
        requestChars: 10,
      }),
    } as unknown as PromptGenerator

    const listAvailableTools = jest.fn().mockResolvedValue([
      {
        name: 'vault_read_note',
        description: 'Read note',
        inputSchema: {
          type: 'object',
          properties: { path: { type: 'string' } },
        },
      },
      {
        name: 'vault_propose_edit',
        description: 'Propose edit',
        inputSchema: {
          type: 'object',
          properties: {
            path: { type: 'string' },
            newContent: { type: 'string' },
          },
        },
      },
    ])

    const prepareCall =
      options.prepareCall ??
      jest.fn(async (req: { name: string }) =>
        req.name === 'vault_read_note'
          ? { status: 'running' }
          : { status: 'pending_approval' },
      )

    const callTool =
      options.callTool ??
      jest.fn().mockResolvedValue({
        status: 'success',
        data: { type: 'text', text: '{"content":"note body"}' },
      })

    const toolManager = {
      listAvailableTools,
      prepareCall,
      callTool,
    } as unknown as ToolManager

    const model = {
      id: 'test-model',
      providerId: 'openai',
      providerType: 'openai',
      model: 'gpt-4o',
    } as ChatModel

    const generator = new ResponseGenerator({
      providerClient,
      model,
      messages: [],
      conversationId: 'conv-1',
      enableTools: options.enableTools,
      maxAutoIterations: 3,
      promptGenerator,
      toolManager,
    })

    return {
      generator,
      streamResponse,
      listAvailableTools,
      prepareCall,
      callTool,
    }
  }

  it('sends zero tools when enableTools is false', async () => {
    const { generator, streamResponse, listAvailableTools } =
      createToolTestSetup({
        enableTools: false,
        streamResponses: [
          [
            {
              id: 'c1',
              model: 'gpt-4o',
              object: 'chat.completion.chunk',
              choices: [{ finish_reason: 'stop', delta: { content: 'Done' } }],
            },
          ],
        ],
      })

    await generator.run()

    expect(listAvailableTools).not.toHaveBeenCalled()
    expect(streamResponse).toHaveBeenCalledTimes(1)
    const requestArg = (
      streamResponse.mock.calls[0] as [unknown, { tools?: unknown }]
    )[1]
    expect(requestArg.tools).toBeUndefined()
  })

  it('auto-executes read-only vault tools and pauses on PendingApproval for write vault tools', async () => {
    const { generator, streamResponse, callTool } = createToolTestSetup({
      enableTools: true,
      streamResponses: [
        [
          {
            id: 'c1',
            model: 'gpt-4o',
            object: 'chat.completion.chunk',
            choices: [
              {
                finish_reason: 'tool_calls',
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: 'tc-read',
                      type: 'function',
                      function: {
                        name: 'vault_read_note',
                        arguments: '{"path":"Notes/A.md"}',
                      },
                    },
                  ],
                },
              },
            ],
          },
        ],
        [
          {
            id: 'c2',
            model: 'gpt-4o',
            object: 'chat.completion.chunk',
            choices: [
              {
                finish_reason: 'tool_calls',
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: 'tc-edit',
                      type: 'function',
                      function: {
                        name: 'vault_propose_edit',
                        arguments: '{"path":"Notes/A.md","newContent":"New"}',
                      },
                    },
                  ],
                },
              },
            ],
          },
        ],
      ],
    })

    let latestMessages: ChatMessage[] = []
    generator.subscribe((messages) => {
      latestMessages = messages
    })

    await generator.run()

    expect(streamResponse).toHaveBeenCalledTimes(2)
    expect(callTool).toHaveBeenCalledTimes(1)
    expect(callTool).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'vault_read_note' }),
    )

    const toolMessages = latestMessages.filter((m) => m.role === 'tool')
    expect(toolMessages).toHaveLength(2)
    expect(toolMessages[0].toolCalls[0].response.status).toBe('success')
    expect(toolMessages[1].toolCalls[0].response.status).toBe(
      'pending_approval',
    )
  })
})
