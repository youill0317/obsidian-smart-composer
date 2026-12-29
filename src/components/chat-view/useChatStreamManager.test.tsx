import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act } from 'react'
import { createRoot } from 'react-dom/client'

import { ChatMessage } from '../../types/chat'
import { ToolCallResponseStatus } from '../../types/tool-call.types'
import { PromptGenerator } from '../../utils/chat/promptGenerator'
import { ResponseGenerator } from '../../utils/chat/responseGenerator'

import {
  StoppedStreamInfo,
  UseChatStreamManager,
  useChatStreamManager,
} from './useChatStreamManager'

class MinimalNode {
  nodeType: number
  nodeName: string
  tagName?: string
  nodeValue: string | null = null
  childNodes: MinimalNode[] = []
  parentNode: MinimalNode | null = null
  ownerDocument: MinimalDocument | null = null

  constructor(nodeType: number, nodeName: string) {
    this.nodeType = nodeType
    this.nodeName = nodeName
  }

  get firstChild() {
    return this.childNodes[0] ?? null
  }

  get nextSibling(): MinimalNode | null {
    if (!this.parentNode) return null
    const i = this.parentNode.childNodes.indexOf(this)
    return this.parentNode.childNodes[i + 1] ?? null
  }

  appendChild(child: MinimalNode) {
    if (child.parentNode) child.parentNode.removeChild(child)
    child.parentNode = this
    this.childNodes.push(child)
    return child
  }

  insertBefore(child: MinimalNode, before: MinimalNode | null) {
    if (child.parentNode) child.parentNode.removeChild(child)
    child.parentNode = this
    const idx = before ? this.childNodes.indexOf(before) : -1
    if (idx === -1) this.childNodes.push(child)
    else this.childNodes.splice(idx, 0, child)
    return child
  }

  removeChild(child: MinimalNode) {
    const idx = this.childNodes.indexOf(child)
    if (idx !== -1) this.childNodes.splice(idx, 1)
    child.parentNode = null
    return child
  }

  addEventListener() {}

  removeEventListener() {}
}

class MinimalDocument extends MinimalNode {
  documentElement = new MinimalNode(1, 'HTML')
  body = new MinimalNode(1, 'BODY')
  activeElement: MinimalNode
  defaultView = globalThis

  constructor() {
    super(9, '#document')
    this.documentElement.ownerDocument = this
    this.body.ownerDocument = this
    this.activeElement = this.body
  }

  createElement(tag: string) {
    const el = new MinimalNode(1, tag.toUpperCase())
    el.ownerDocument = this
    el.tagName = tag.toUpperCase()
    return el
  }

  createTextNode(text: string) {
    const t = new MinimalNode(3, '#text')
    t.nodeValue = text
    t.ownerDocument = this
    return t
  }

  createComment(text: string) {
    const c = new MinimalNode(8, '#comment')
    c.nodeValue = text
    c.ownerDocument = this
    return c
  }
}

function installDomShim() {
  const doc = new MinimalDocument()
  const g = globalThis as Record<string, unknown>
  g.window = globalThis
  g.document = doc
  g.HTMLElement = MinimalNode
  g.Element = MinimalNode
  g.Node = MinimalNode
  g.HTMLIFrameElement = class HTMLIFrameElement extends MinimalNode {}
  g.IS_REACT_ACT_ENVIRONMENT = true
  return doc
}

jest.mock('../../contexts/app-context', () => {
  const app = {}
  return { useApp: () => app }
})

jest.mock('../../contexts/settings-context', () => {
  const value = {
    settings: {
      chatModelId: 'test-model',
      chatModels: [
        { id: 'test-model', providerType: 'openai', model: 'gpt-4o' },
      ],
      chatOptions: {
        enableTools: false,
        enableAutoCompaction: false,
        maxAutoIterations: 1,
      },
    },
    setSettings: jest.fn(),
  }
  return { useSettings: () => value }
})

jest.mock('../../contexts/tools-context', () => {
  const toolManager = {
    abortToolCall: jest.fn(),
  }
  return { useTools: () => toolManager }
})

jest.mock('../../core/llm/manager', () => ({
  getChatModelClient: () => ({
    providerClient: {},
    model: { id: 'test-model', providerType: 'openai', model: 'gpt-4o' },
  }),
}))

jest.mock('../../utils/chat/responseGenerator', () => ({
  ResponseGenerator: jest.fn(),
}))

jest.mock('./chatErrorReporting', () => ({
  reportChatError: jest.fn(),
}))

const MockedResponseGenerator = ResponseGenerator as unknown as jest.Mock

describe('useChatStreamManager onStreamStopped reporting', () => {
  afterEach(() => {
    jest.clearAllMocks()
  })

  function mountHook(initialMessages: ChatMessage[]) {
    const doc = installDomShim()
    const container = doc.createElement('div')
    const root = createRoot(container as unknown as Element)
    const queryClient = new QueryClient({
      defaultOptions: { mutations: { retry: false } },
    })

    const onStreamStopped = jest.fn((_info: StoppedStreamInfo) => {})
    const latestMessages = { current: [...initialMessages] }
    const autoScrollToBottom = jest.fn()
    const promptGenerator = {} as PromptGenerator
    let manager: UseChatStreamManager | null = null
    const setChatMessages = (
      updater: (messages: ChatMessage[]) => ChatMessage[],
    ) => {
      latestMessages.current = updater(latestMessages.current)
    }

    function Harness() {
      manager = useChatStreamManager({
        setChatMessages,
        latestChatMessagesRef: latestMessages,
        autoScrollToBottom,
        promptGenerator,
        onStreamStopped,
      })
      return null
    }

    act(() => {
      root.render(
        <QueryClientProvider client={queryClient}>
          <Harness />
        </QueryClientProvider>,
      )
    })

    return {
      getManager: (): UseChatStreamManager => {
        if (!manager) {
          throw new Error('useChatStreamManager did not initialize')
        }
        return manager
      },
      latestMessages,
      onStreamStopped,
      unmount: () => {
        act(() => {
          root.unmount()
        })
        queryClient.clear()
      },
    }
  }

  it('reports before-response when stopActiveStreams aborts before any assistant message is emitted', async () => {
    const userMessage: ChatMessage = {
      role: 'user',
      id: 'u-1',
      content: null,
      promptContent: 'Hello',
      mentionables: [],
    }

    let capturedSignal: AbortSignal | undefined
    MockedResponseGenerator.mockImplementation(
      (params: { abortSignal?: AbortSignal }) => {
        capturedSignal = params.abortSignal
        return {
          subscribe: () => () => {},
          run: () =>
            new Promise<void>((_resolve, reject) => {
              capturedSignal?.addEventListener('abort', () => {
                const err = new Error('Aborted')
                err.name = 'AbortError'
                reject(err)
              })
            }),
        }
      },
    )

    const { getManager, onStreamStopped, unmount } = mountHook([userMessage])

    let mutationPromise: Promise<ChatMessage[]> | null = null
    await act(async () => {
      mutationPromise = getManager().submitChatMutation.mutateAsync({
        chatMessages: [userMessage],
        conversationId: 'conv-1',
      })
      await Promise.resolve()
    })

    act(() => {
      getManager().stopActiveStreams()
    })

    await act(async () => {
      await mutationPromise
    })

    expect(onStreamStopped).toHaveBeenCalledTimes(1)
    expect(onStreamStopped).toHaveBeenCalledWith({
      conversationId: 'conv-1',
      lastMessageId: 'u-1',
      kind: 'before-response',
    })

    unmount()
  })

  it('reports partial-response when stopActiveStreams aborts after partial assistant text is emitted', async () => {
    const userMessage: ChatMessage = {
      role: 'user',
      id: 'u-1',
      content: null,
      promptContent: 'Hello',
      mentionables: [],
    }

    MockedResponseGenerator.mockImplementation(
      (params: { abortSignal?: AbortSignal }) => {
        let subscriber: ((messages: ChatMessage[]) => void) | null = null
        return {
          subscribe: (cb: (messages: ChatMessage[]) => void) => {
            subscriber = cb
            return () => {
              subscriber = null
            }
          },
          run: () =>
            new Promise<void>((resolve) => {
              subscriber?.([
                { role: 'assistant', id: 'a-1', content: 'Partial reply' },
              ])
              params.abortSignal?.addEventListener('abort', () => {
                resolve()
              })
            }),
        }
      },
    )

    const { getManager, onStreamStopped, unmount } = mountHook([userMessage])

    let mutationPromise: Promise<ChatMessage[]> | null = null
    await act(async () => {
      mutationPromise = getManager().submitChatMutation.mutateAsync({
        chatMessages: [userMessage],
        conversationId: 'conv-2',
      })
      await Promise.resolve()
    })

    act(() => {
      getManager().stopActiveStreams()
    })

    await act(async () => {
      await mutationPromise
    })

    expect(onStreamStopped).toHaveBeenCalledTimes(1)
    expect(onStreamStopped).toHaveBeenCalledWith({
      conversationId: 'conv-2',
      lastMessageId: 'a-1',
      kind: 'partial-response',
    })

    unmount()
  })

  it('does not invoke onStreamStopped when abortActiveStreams supersedes the stream or when ending on a tool message', async () => {
    const userMessage: ChatMessage = {
      role: 'user',
      id: 'u-1',
      content: null,
      promptContent: 'Hello',
      mentionables: [],
    }

    // Case 1: abortActiveStreams (e.g. conversation switch / new chat / unmount)
    MockedResponseGenerator.mockImplementationOnce(
      (params: { abortSignal?: AbortSignal }) => ({
        subscribe: () => () => {},
        run: () =>
          new Promise<void>((resolve) => {
            params.abortSignal?.addEventListener('abort', () => resolve())
          }),
      }),
    )

    const harness1 = mountHook([userMessage])
    let p1: Promise<ChatMessage[]> | null = null
    await act(async () => {
      p1 = harness1.getManager().submitChatMutation.mutateAsync({
        chatMessages: [userMessage],
        conversationId: 'conv-3',
      })
      await Promise.resolve()
    })
    act(() => {
      harness1.getManager().abortActiveStreams()
    })
    await act(async () => {
      await p1
    })
    expect(harness1.onStreamStopped).not.toHaveBeenCalled()
    harness1.unmount()

    // Case 2: stopActiveStreams when last message is a tool message
    MockedResponseGenerator.mockImplementationOnce(
      (params: { abortSignal?: AbortSignal }) => {
        let subscriber: ((messages: ChatMessage[]) => void) | null = null
        return {
          subscribe: (cb: (messages: ChatMessage[]) => void) => {
            subscriber = cb
            return () => {
              subscriber = null
            }
          },
          run: () =>
            new Promise<void>((resolve) => {
              subscriber?.([
                {
                  role: 'tool',
                  id: 't-1',
                  toolCalls: [
                    {
                      request: { id: 'tc-1', name: 'search' },
                      response: { status: ToolCallResponseStatus.Running },
                    },
                  ],
                },
              ])
              params.abortSignal?.addEventListener('abort', () => resolve())
            }),
        }
      },
    )

    const harness2 = mountHook([userMessage])
    let p2: Promise<ChatMessage[]> | null = null
    await act(async () => {
      p2 = harness2.getManager().submitChatMutation.mutateAsync({
        chatMessages: [userMessage],
        conversationId: 'conv-4',
      })
      await Promise.resolve()
    })
    act(() => {
      harness2.getManager().stopActiveStreams()
    })
    await act(async () => {
      await p2
    })
    expect(harness2.onStreamStopped).not.toHaveBeenCalled()
    harness2.unmount()
  })
})
