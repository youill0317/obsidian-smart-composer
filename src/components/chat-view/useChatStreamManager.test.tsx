import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, useEffect, useRef } from 'react'
import { createRoot } from 'react-dom/client'

import { ChatAssistantMessage, ChatMessage } from '../../types/chat'
import { ToolCallResponseStatus } from '../../types/tool-call.types'
import { PromptGenerator } from '../../utils/chat/promptGenerator'
import { ResponseGenerator } from '../../utils/chat/responseGenerator'

import {
  STREAM_UPDATE_THROTTLE_MS,
  UseChatStreamManager,
  createStreamUpdateCoalescer,
  shouldFlushStreamUpdateImmediately,
  useChatStreamManager,
} from './useChatStreamManager'

type MockResponseGeneratorRun = (ctx: {
  emit: (messages: ChatMessage[]) => void
  abortSignal?: AbortSignal
  messages: ChatMessage[]
}) => Promise<void>

let mockRunImpl: MockResponseGeneratorRun = async () => {}

jest.mock('../../contexts/app-context', () => ({
  useApp: () => ({}),
}))

const mockSetSettings = jest.fn()
const mockSettings = {
  chatModelId: 'model-1',
  chatModels: [{ id: 'model-1', enable: true }],
  providers: [],
  mcp: { servers: [] },
  chatOptions: {
    enableTools: true,
    maxAutoIterations: 3,
  },
}
const mockSettingsContext = {
  settings: mockSettings,
  setSettings: mockSetSettings,
}
const mockToolManager = {
  abortToolCall: jest.fn(),
}

jest.mock('../../contexts/settings-context', () => ({
  useSettings: () => mockSettingsContext,
}))

jest.mock('../../contexts/tools-context', () => ({
  useTools: () => mockToolManager,
}))

jest.mock('../modals/ErrorModal', () => ({
  ErrorModal: jest.fn().mockImplementation(() => ({
    open: jest.fn(),
  })),
}))

jest.mock('../../core/llm/manager', () => ({
  getChatModelClient: () => ({
    providerClient: {},
    model: {
      id: 'model-1',
      providerType: 'openai',
      model: 'gpt-4o',
    },
  }),
}))

jest.mock('../../utils/chat/responseGenerator', () => ({
  ResponseGenerator: jest
    .fn()
    .mockImplementation(
      (params: { messages: ChatMessage[]; abortSignal?: AbortSignal }) => {
        const subscribers: ((messages: ChatMessage[]) => void)[] = []
        return {
          subscribe: (cb: (messages: ChatMessage[]) => void) => {
            subscribers.push(cb)
            return () => {
              const idx = subscribers.indexOf(cb)
              if (idx !== -1) subscribers.splice(idx, 1)
            }
          },
          run: async () => {
            await mockRunImpl({
              emit: (messages: ChatMessage[]) => {
                for (const cb of [...subscribers]) {
                  cb(messages)
                }
              },
              abortSignal: params.abortSignal,
              messages: params.messages,
            })
          },
        }
      },
    ),
}))

class NodeShim {
  nodeType: number
  nodeName: string
  tagName?: string
  nodeValue: string | null = null
  childNodes: NodeShim[] = []
  parentNode: NodeShim | null = null
  ownerDocument: DocumentShim | null = null

  constructor(nodeType: number, nodeName: string) {
    this.nodeType = nodeType
    this.nodeName = nodeName
  }

  appendChild(child: NodeShim) {
    if (child.parentNode) child.parentNode.removeChild(child)
    child.parentNode = this
    this.childNodes.push(child)
    return child
  }

  insertBefore(child: NodeShim, before: NodeShim | null) {
    if (child.parentNode) child.parentNode.removeChild(child)
    child.parentNode = this
    const idx = before ? this.childNodes.indexOf(before) : -1
    if (idx === -1) this.childNodes.push(child)
    else this.childNodes.splice(idx, 0, child)
    return child
  }

  removeChild(child: NodeShim) {
    const idx = this.childNodes.indexOf(child)
    if (idx !== -1) this.childNodes.splice(idx, 1)
    child.parentNode = null
    return child
  }

  addEventListener() {}
  removeEventListener() {}
}

class DocumentShim extends NodeShim {
  documentElement: NodeShim
  body: NodeShim
  activeElement: NodeShim
  defaultView: typeof globalThis

  constructor() {
    super(9, '#document')
    this.documentElement = new NodeShim(1, 'HTML')
    this.body = new NodeShim(1, 'BODY')
    this.documentElement.ownerDocument = this
    this.body.ownerDocument = this
    this.activeElement = this.body
    this.defaultView = globalThis
  }

  createElement(tag: string) {
    const el = new NodeShim(1, tag.toUpperCase())
    el.ownerDocument = this
    el.tagName = tag.toUpperCase()
    return el
  }

  createTextNode(text: string) {
    const t = new NodeShim(3, '#text')
    t.nodeValue = String(text)
    t.ownerDocument = this
    return t
  }

  createComment(text: string) {
    const c = new NodeShim(8, '#comment')
    c.nodeValue = String(text)
    c.ownerDocument = this
    return c
  }
}

function installDomShim() {
  const doc = new DocumentShim()
  const g = globalThis as Record<string, unknown>
  g.window = globalThis
  g.document = doc
  g.HTMLElement = NodeShim
  g.Element = NodeShim
  g.Node = NodeShim
  g.HTMLIFrameElement = class HTMLIFrameElement extends NodeShim {}
  g.IS_REACT_ACT_ENVIRONMENT = true
  return doc
}

function makeAssistantMessage(
  id: string,
  content: string,
  extra?: Partial<ChatAssistantMessage>,
): ChatAssistantMessage {
  return {
    role: 'assistant',
    id,
    content,
    ...extra,
  }
}

describe('createStreamUpdateCoalescer', () => {
  beforeEach(() => {
    jest.useFakeTimers()
  })

  afterEach(() => {
    jest.useRealTimers()
  })

  it('coalesces rapid bursts into a single trailing-edge flush aligned with requestAnimationFrame', () => {
    const flushed: string[] = []
    let nextFrameId = 1
    const pendingFrames = new Map<number, () => void>()

    const coalescer = createStreamUpdateCoalescer<string>({
      throttleMs: 60,
      onFlush: (value) => flushed.push(value),
      scheduleFrame: (cb) => {
        const id = nextFrameId++
        pendingFrames.set(id, cb)
        return id
      },
      cancelFrame: (id) => {
        pendingFrames.delete(id)
      },
    })

    for (let i = 1; i <= 100; i++) {
      coalescer.schedule(`chunk-${i}`)
    }

    expect(flushed).toEqual([])

    jest.advanceTimersByTime(59)
    expect(flushed).toEqual([])
    expect(pendingFrames.size).toBe(0)

    jest.advanceTimersByTime(1)
    expect(flushed).toEqual([])
    expect(pendingFrames.size).toBe(1)

    // Another chunk arriving while waiting for rAF is still coalesced into the frame.
    coalescer.schedule('chunk-101')
    const [frameCb] = Array.from(pendingFrames.values())
    pendingFrames.clear()
    frameCb()

    expect(flushed).toEqual(['chunk-101'])
  })

  it('flushes synchronously and cancels pending timers and animation frames', () => {
    const flushed: string[] = []
    const cancelFrame = jest.fn()
    const coalescer = createStreamUpdateCoalescer<string>({
      throttleMs: 60,
      onFlush: (value) => flushed.push(value),
      scheduleFrame: () => 42,
      cancelFrame,
    })

    coalescer.schedule('partial')
    jest.advanceTimersByTime(60)
    expect(flushed).toEqual([])

    coalescer.flush()
    expect(flushed).toEqual(['partial'])
    expect(cancelFrame).toHaveBeenCalledWith(42)

    // Subsequent flush is a no-op.
    coalescer.flush()
    expect(flushed).toEqual(['partial'])
  })

  it('immediately flushes tool transitions and cancels pending timers', () => {
    const flushed: ChatMessage[][] = []
    const coalescer = createStreamUpdateCoalescer<ChatMessage[]>({
      throttleMs: STREAM_UPDATE_THROTTLE_MS,
      onFlush: (value) => flushed.push(value),
      shouldFlushImmediately: shouldFlushStreamUpdateImmediately,
    })

    coalescer.schedule([makeAssistantMessage('a1', 'thinking...')])
    expect(flushed).toHaveLength(0)

    const toolTransition: ChatMessage[] = [
      makeAssistantMessage('a1', 'running tool', {
        toolCallRequests: [{ id: 'tc-1', name: 'read_file' }],
      }),
    ]
    coalescer.schedule(toolTransition)
    expect(flushed).toHaveLength(1)
    expect(flushed[0]).toBe(toolTransition)

    jest.advanceTimersByTime(200)
    expect(flushed).toHaveLength(1)
  })
})

describe('useChatStreamManager', () => {
  beforeEach(() => {
    jest.useFakeTimers()
    jest.clearAllMocks()
    mockRunImpl = async () => {}
  })

  afterEach(() => {
    jest.useRealTimers()
  })

  function mountStreamManager(initialMessages: ChatMessage[]) {
    const doc = installDomShim()
    const container = doc.createElement('div')
    doc.body.appendChild(container)
    const root = createRoot(container as unknown as HTMLElement)
    const queryClient = new QueryClient({
      defaultOptions: {
        mutations: { retry: false },
      },
    })

    const latestChatMessagesRef = { current: initialMessages }
    const setChatMessagesCalls: ChatMessage[][] = []
    const setChatMessages = jest.fn(
      (updater: (messages: ChatMessage[]) => ChatMessage[]) => {
        latestChatMessagesRef.current = updater(latestChatMessagesRef.current)
        setChatMessagesCalls.push(latestChatMessagesRef.current)
      },
    )
    const autoScrollToBottom = jest.fn()
    const managerRef: { current: UseChatStreamManager | null } = {
      current: null,
    }

    function Harness() {
      const ref = useRef(latestChatMessagesRef.current)
      useEffect(() => {
        ref.current = latestChatMessagesRef.current
      })
      const manager = useChatStreamManager({
        setChatMessages,
        latestChatMessagesRef,
        autoScrollToBottom,
        promptGenerator: {} as PromptGenerator,
      })
      managerRef.current = manager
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
      getManager: () => {
        if (!managerRef.current) throw new Error('Manager not mounted')
        return managerRef.current
      },
      latestChatMessagesRef,
      setChatMessages,
      setChatMessagesCalls,
      autoScrollToBottom,
      unmount: () => {
        act(() => {
          root.unmount()
        })
      },
    }
  }

  const userMessage: ChatMessage = {
    role: 'user',
    id: 'user-1',
    content: null,
    promptContent: 'hello',
    mentionables: [],
  }

  it('coalesces 500 rapid chunk callbacks and flushes trailing tokens synchronously on completion', async () => {
    const harness = mountStreamManager([userMessage])

    let accumulated = ''
    mockRunImpl = async ({ emit }) => {
      for (let i = 1; i <= 500; i++) {
        accumulated += `tok${i} `
        emit([makeAssistantMessage('assistant-1', accumulated)])
        if (i % 100 === 0) {
          jest.advanceTimersByTime(STREAM_UPDATE_THROTTLE_MS)
        }
      }
      // Emit trailing token right before completion without advancing timers
      accumulated += 'FINAL_TOKEN'
      emit([makeAssistantMessage('assistant-1', accumulated)])
    }

    await act(async () => {
      await harness.getManager().submitChatMutation.mutateAsync({
        chatMessages: [userMessage],
        conversationId: 'conv-1',
      })
    })

    // Far fewer than 500 React state updates (5 throttled intervals + 1 final flush)
    expect(harness.setChatMessages.mock.calls.length).toBeLessThanOrEqual(10)
    expect(harness.autoScrollToBottom.mock.calls.length).toBe(
      harness.setChatMessages.mock.calls.length,
    )

    const finalAssistant = harness.latestChatMessagesRef.current[1]
    expect(finalAssistant.role).toBe('assistant')
    if (finalAssistant.role === 'assistant') {
      expect(finalAssistant.content.endsWith('FINAL_TOKEN')).toBe(true)
    }

    harness.unmount()
  })

  it('flushes buffered chunks synchronously when stream is stopped/aborted mid-throttle', async () => {
    const harness = mountStreamManager([userMessage])
    let resolveWait!: () => void

    mockRunImpl = async ({ emit, abortSignal }) => {
      emit([makeAssistantMessage('assistant-1', 'partial before stop')])
      await new Promise<void>((resolve) => {
        resolveWait = resolve
        abortSignal?.addEventListener('abort', () => resolve(), { once: true })
      })
    }

    let mutationPromise!: Promise<ChatMessage[]>
    await act(async () => {
      mutationPromise = harness.getManager().submitChatMutation.mutateAsync({
        chatMessages: [userMessage],
        conversationId: 'conv-1',
      })
      await Promise.resolve()
    })

    // Chunk is buffered (not yet flushed before throttle window expires)
    expect(harness.latestChatMessagesRef.current).toHaveLength(1)

    // Stop stream mid-throttle: buffered text must flush synchronously
    await act(async () => {
      harness.getManager().stopActiveStreams()
      resolveWait()
      await mutationPromise
    })

    expect(harness.latestChatMessagesRef.current).toHaveLength(2)
    const stoppedAssistant = harness.latestChatMessagesRef.current[1]
    expect(stoppedAssistant.role).toBe('assistant')
    if (stoppedAssistant.role === 'assistant') {
      expect(stoppedAssistant.content).toBe('partial before stop')
    }

    harness.unmount()
  })

  it('flushes buffered chunks on error and cancels pending timers', async () => {
    const consoleErrorSpy = jest
      .spyOn(console, 'error')
      .mockImplementation(() => {})
    const harness = mountStreamManager([userMessage])

    mockRunImpl = async ({ emit }) => {
      emit([makeAssistantMessage('assistant-1', 'before failure')])
      throw new Error('stream boom')
    }

    await act(async () => {
      await expect(
        harness.getManager().submitChatMutation.mutateAsync({
          chatMessages: [userMessage],
          conversationId: 'conv-1',
        }),
      ).rejects.toThrow('stream boom')
    })

    expect(harness.latestChatMessagesRef.current).toHaveLength(2)
    const failedAssistant = harness.latestChatMessagesRef.current[1]
    expect(failedAssistant.role).toBe('assistant')
    if (failedAssistant.role === 'assistant') {
      expect(failedAssistant.content).toBe('before failure')
    }

    const callsAfterError = harness.setChatMessages.mock.calls.length
    jest.advanceTimersByTime(500)
    expect(harness.setChatMessages.mock.calls.length).toBe(callsAfterError)

    consoleErrorSpy.mockRestore()
    harness.unmount()
  })

  it('flushes immediately on tool transition so latestChatMessagesRef is accurate before getContinuation', async () => {
    const harness = mountStreamManager([userMessage])
    let runCount = 0

    mockRunImpl = async ({ emit }) => {
      runCount += 1
      if (runCount === 1) {
        emit([makeAssistantMessage('assistant-1', 'calling tool...')])
        // Transition to tool message with a tool call that has already been answered in latestChatMessagesRef
        const toolMsg: ChatMessage = {
          role: 'tool',
          id: 'tool-1',
          toolCalls: [
            {
              request: { id: 'req-1', name: 'read_file' },
              response: { status: ToolCallResponseStatus.PendingApproval },
            },
          ],
        }
        emit([
          makeAssistantMessage('assistant-1', 'calling tool...', {
            toolCallRequests: [{ id: 'req-1', name: 'read_file' }],
          }),
          toolMsg,
        ])
        // Tool transition flushed immediately without waiting for timers
        expect(harness.latestChatMessagesRef.current).toHaveLength(3)
        expect(harness.latestChatMessagesRef.current[2].role).toBe('tool')
      }
    }

    await act(async () => {
      await harness.getManager().submitChatMutation.mutateAsync({
        chatMessages: [userMessage],
        conversationId: 'conv-1',
      })
    })

    expect(ResponseGenerator).toHaveBeenCalledTimes(1)
    expect(harness.latestChatMessagesRef.current).toHaveLength(3)
    harness.unmount()
  })
})
