import { act } from 'react'
import { Root, createRoot } from 'react-dom/client'

import { ChatMessage } from '../../types/chat'
import { PromptGenerator } from '../../utils/chat/promptGenerator'

import { reportChatError } from './chatErrorReporting'
import {
  SubmitChatVariables,
  UseChatStreamManager,
  useChatStreamManager,
} from './useChatStreamManager'

type MockResponseGeneratorRun = (params: {
  abortSignal?: AbortSignal
  emit: (messages: ChatMessage[]) => void
}) => Promise<void>

const mockRunQueue: MockResponseGeneratorRun[] = []
const mockReportChatError = reportChatError as jest.Mock

const mockApp = {}
const mockSettings = {
  chatModelId: 'openai/gpt-4o',
  chatModels: [{ id: 'openai/gpt-4o', providerType: 'openai' }],
  chatOptions: {
    enableTools: false,
    enableAutoCompaction: false,
    maxAutoIterations: 1,
  },
}
const mockSetSettings = jest.fn()
const mockToolManager = {
  abortToolCall: jest.fn(),
}
const mockProviderClient = {}
const mockModel = {
  id: 'openai/gpt-4o',
  providerType: 'openai',
}

jest.mock('../../contexts/app-context', () => ({
  useApp: () => mockApp,
}))

jest.mock('../../contexts/settings-context', () => ({
  useSettings: () => ({
    settings: mockSettings,
    setSettings: mockSetSettings,
  }),
}))

jest.mock('../../contexts/tools-context', () => ({
  useTools: () => mockToolManager,
}))

jest.mock('../../core/llm/manager', () => ({
  getChatModelClient: () => ({
    providerClient: mockProviderClient,
    model: mockModel,
  }),
}))

jest.mock('./chatErrorReporting', () => ({
  reportChatError: jest.fn(),
}))

jest.mock('../../utils/chat/responseGenerator', () => ({
  ResponseGenerator: class MockResponseGenerator {
    private subscriber: ((messages: ChatMessage[]) => void) | null = null
    private abortSignal?: AbortSignal

    constructor(params: { abortSignal?: AbortSignal }) {
      this.abortSignal = params.abortSignal
    }

    subscribe(cb: (messages: ChatMessage[]) => void) {
      this.subscriber = cb
      return () => {
        this.subscriber = null
      }
    }

    async run() {
      const nextRun = mockRunQueue.shift()
      if (!nextRun) {
        return
      }
      await nextRun({
        abortSignal: this.abortSignal,
        emit: (messages) => {
          this.subscriber?.(messages)
        },
      })
    }
  },
}))

class NodeShim {
  nodeType: number
  nodeName: string
  tagName?: string
  nodeValue: string | null = null
  childNodes: NodeShim[] = []
  parentNode: NodeShim | null = null
  ownerDocument: DocumentShim | null = null
  style: Record<string, string> = {}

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
  body: NodeShim
  activeElement: NodeShim
  defaultView: typeof globalThis

  constructor() {
    super(9, '#document')
    this.body = new NodeShim(1, 'BODY')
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

  createElementNS(_ns: string, tag: string) {
    return this.createElement(tag)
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

function createDeferred<T = void>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

const sampleVariables: SubmitChatVariables = {
  conversationId: 'conv-1',
  chatMessages: [
    {
      role: 'user',
      id: 'user-1',
      content: null,
      promptContent: 'Hello',
      mentionables: [],
    },
  ],
}

describe('useChatStreamManager', () => {
  let doc: DocumentShim
  let container: NodeShim
  let root: Root
  let latestManager: UseChatStreamManager
  let onStreamError: jest.Mock
  let setChatMessages: jest.Mock
  let autoScrollToBottom: jest.Mock
  let latestChatMessagesRef: { current: ChatMessage[] }
  let promptGenerator: PromptGenerator

  function Harness() {
    latestManager = useChatStreamManager({
      setChatMessages,
      latestChatMessagesRef,
      autoScrollToBottom,
      promptGenerator,
      onStreamError,
    })
    return null
  }

  beforeEach(() => {
    doc = new DocumentShim()
    const g = globalThis as Record<string, unknown>
    g.window = globalThis
    g.document = doc
    g.HTMLElement = NodeShim
    g.Element = NodeShim
    g.Node = NodeShim
    g.HTMLIFrameElement = class HTMLIFrameElement extends NodeShim {}
    g.IS_REACT_ACT_ENVIRONMENT = true

    mockRunQueue.length = 0
    mockReportChatError.mockReset()
    onStreamError = jest.fn()
    setChatMessages = jest.fn()
    autoScrollToBottom = jest.fn()
    latestChatMessagesRef = { current: sampleVariables.chatMessages }
    promptGenerator = {} as PromptGenerator

    container = doc.createElement('div')
    root = createRoot(container as unknown as HTMLElement)
    act(() => {
      root.render(<Harness />)
    })
  })

  afterEach(() => {
    act(() => {
      root.unmount()
    })
  })

  it('tracks isPending and submittedAt across a successful stream', async () => {
    const deferred = createDeferred()
    const nowSpy = jest.spyOn(Date, 'now').mockReturnValue(1_700_000_000_000)

    try {
      expect(latestManager.submitChatMutation.isPending).toBe(false)
      expect(latestManager.submitChatMutation.submittedAt).toBe(0)

      mockRunQueue.push(async ({ emit }) => {
        await deferred.promise
        emit([
          {
            role: 'assistant',
            id: 'assistant-1',
            content: 'Hi there',
          },
        ])
      })

      let resultPromise!: Promise<ChatMessage[]>
      act(() => {
        resultPromise =
          latestManager.submitChatMutation.mutateAsync(sampleVariables)
      })

      expect(latestManager.submitChatMutation.isPending).toBe(true)
      expect(latestManager.submitChatMutation.submittedAt).toBe(
        1_700_000_000_000,
      )

      await act(async () => {
        deferred.resolve()
        const response = await resultPromise
        expect(response).toHaveLength(1)
      })

      expect(latestManager.submitChatMutation.isPending).toBe(false)
    } finally {
      nowSpy.mockRestore()
    }
  })

  it('keeps isPending true while a newer overlapping submission is still running', async () => {
    const firstDeferred = createDeferred()
    const secondDeferred = createDeferred()

    mockRunQueue.push(
      async () => {
        await firstDeferred.promise
      },
      async () => {
        await secondDeferred.promise
      },
    )

    let firstPromise!: Promise<ChatMessage[]>
    let secondPromise!: Promise<ChatMessage[]>

    act(() => {
      firstPromise =
        latestManager.submitChatMutation.mutateAsync(sampleVariables)
    })
    expect(latestManager.submitChatMutation.isPending).toBe(true)

    act(() => {
      secondPromise =
        latestManager.submitChatMutation.mutateAsync(sampleVariables)
    })
    expect(latestManager.submitChatMutation.isPending).toBe(true)

    await act(async () => {
      firstDeferred.resolve()
      await firstPromise
    })
    // Superseded submission finishing must not clear isPending for the newer active stream
    expect(latestManager.submitChatMutation.isPending).toBe(true)

    await act(async () => {
      secondDeferred.resolve()
      await secondPromise
    })
    expect(latestManager.submitChatMutation.isPending).toBe(false)
  })

  it('reports errors and rethrows from mutateAsync', async () => {
    const streamError = new Error('Rate limit exceeded')
    mockRunQueue.push(async () => {
      throw streamError
    })

    await act(async () => {
      await expect(
        latestManager.submitChatMutation.mutateAsync(sampleVariables),
      ).rejects.toThrow('Rate limit exceeded')
    })

    expect(mockReportChatError).toHaveBeenCalledTimes(1)
    expect(mockReportChatError).toHaveBeenCalledWith(
      expect.objectContaining({
        error: streamError,
        source: 'chat',
        modelId: 'openai/gpt-4o',
        providerType: 'openai',
        logMessage: 'Failed to generate response',
      }),
    )
    expect(latestManager.submitChatMutation.isPending).toBe(false)
  })

  it('reports errors from mutate without producing unhandled rejections', async () => {
    const streamError = new Error('Network failure')
    mockRunQueue.push(async () => {
      throw streamError
    })

    const unhandledRejections: unknown[] = []
    const onUnhandledRejection = (reason: unknown) => {
      unhandledRejections.push(reason)
    }
    process.on('unhandledRejection', onUnhandledRejection)

    try {
      act(() => {
        latestManager.submitChatMutation.mutate(sampleVariables)
      })
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 10))
      })

      expect(mockReportChatError).toHaveBeenCalledTimes(1)
      expect(mockReportChatError).toHaveBeenCalledWith(
        expect.objectContaining({
          error: streamError,
        }),
      )
      expect(latestManager.submitChatMutation.isPending).toBe(false)
      expect(unhandledRejections).toHaveLength(0)
    } finally {
      process.off('unhandledRejection', onUnhandledRejection)
    }
  })

  it('ignores AbortError without invoking reportChatError', async () => {
    mockRunQueue.push(async () => {
      const abortError = new Error('Aborted')
      abortError.name = 'AbortError'
      throw abortError
    })

    await act(async () => {
      const result =
        await latestManager.submitChatMutation.mutateAsync(sampleVariables)
      expect(result).toEqual([])
    })

    expect(mockReportChatError).not.toHaveBeenCalled()
    expect(latestManager.submitChatMutation.isPending).toBe(false)
  })
})
