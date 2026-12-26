import { Notice, TFile } from 'obsidian'
import { ReactNode, Ref, act, forwardRef } from 'react'
import { createRoot } from 'react-dom/client'

import {
  DarkModeProvider,
  useDarkModeContext,
} from '../../contexts/dark-mode-context'
import { ChatConversationMetadata } from '../../database/json/chat/types'
import {
  ChatAssistantMessage,
  ChatMessage,
  ChatToolMessage,
  ChatUserMessage,
} from '../../types/chat'
import { ToolCallResponseStatus } from '../../types/tool-call.types'
import {
  applyChangesToFile,
  resolveApplyTargetFile,
} from '../../utils/chat/apply'
import { readTFileContent } from '../../utils/obsidian'

import Chat from './Chat'
import { ToolCallUpdateHandler } from './ToolMessage'

// Minimal DOM shim so React 18 createRoot can run in Jest's node environment.
class NodeShim {
  nodeType: number
  nodeName: string
  tagName?: string
  nodeValue: string | null = null
  childNodes: NodeShim[] = []
  parentNode: NodeShim | null = null
  ownerDocument: DocumentShim | null = null
  style: Record<string, string> = {}
  attributes = new Map<string, string>()
  className = ''
  scrollTop = 0
  scrollHeight = 0
  clientHeight = 0
  classList = {
    contains: () => false,
  }
  _listeners: Record<string, ((...args: unknown[]) => void)[]> = {}
  _text = ''

  constructor(nodeType: number, nodeName: string) {
    this.nodeType = nodeType
    this.nodeName = nodeName
  }

  get firstChild() {
    return this.childNodes[0] ?? null
  }

  get nextSibling(): NodeShim | null {
    if (!this.parentNode) return null
    const i = this.parentNode.childNodes.indexOf(this)
    return this.parentNode.childNodes[i + 1] ?? null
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

  setAttribute(k: string, v: string) {
    this.attributes.set(k, String(v))
  }

  setAttributeNS(_ns: string | null, k: string, v: string) {
    this.attributes.set(k, String(v))
  }

  removeAttribute(k: string) {
    this.attributes.delete(k)
  }

  addEventListener(type: string, fn: (...args: unknown[]) => void) {
    ;(this._listeners[type] ||= []).push(fn)
  }

  removeEventListener(type: string, fn: (...args: unknown[]) => void) {
    if (!this._listeners[type]) return
    this._listeners[type] = this._listeners[type].filter((f) => f !== fn)
  }

  set textContent(v: string) {
    this.childNodes = []
    this._text = v
  }

  get textContent(): string {
    return (
      this._text ||
      this.childNodes
        .map((c) =>
          c.textContent !== '' ? c.textContent : (c.nodeValue ?? ''),
        )
        .join('')
    )
  }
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

  createDocumentFragment() {
    const frag = new NodeShim(11, '#document-fragment') as NodeShim & {
      appendText: (text: string) => void
      createEl: (
        tag: string,
        opts?: { text?: string; href?: string },
      ) => NodeShim
    }
    frag.ownerDocument = this
    frag.appendText = (text: string) => {
      frag.appendChild(this.createTextNode(text))
    }
    frag.createEl = (tag: string, opts?: { text?: string; href?: string }) => {
      const el = this.createElement(tag)
      if (opts?.text) el.textContent = opts.text
      if (opts?.href) el.setAttribute('href', opts.href)
      frag.appendChild(el)
      return el
    }
    return frag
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
  g.requestAnimationFrame = (cb: () => void) => {
    cb()
    return 0
  }
  return doc
}

const renderCounts = {
  userMessageItems: 0,
  historicalUserMessageItems: 0,
  assistantGroups: 0,
  historicalAssistantGroups: 0,
  assistantTextRenderers: 0,
  historicalAssistantTextRenderers: 0,
}

let activeAssistantId = ''
let streamSetChatMessages:
  | ((updater: (messages: ChatMessage[]) => ChatMessage[]) => void)
  | null = null
let composerOnChange: ((content: unknown) => void) | null = null
let isStreamPending = false
let chatDropdownOnSelect: ((conversationId: string) => Promise<void>) | null =
  null
let chatDropdownOnDelete:
  | ((conversationId: string) => Promise<boolean> | Promise<void>)
  | null = null
let mockChatList: ChatConversationMetadata[] = []
const applyHandlersByCode = new Map<
  string,
  (blockToApply: string, filename?: string) => void
>()
const toolCallUpdateHandlersByMessageId = new Map<
  string,
  ToolCallUpdateHandler
>()

const mockMutate = jest.fn()
const mockGetChatMessagesById = jest.fn<
  Promise<ChatMessage[] | null>,
  [string]
>()
const mockExportConversationToMarkdown = jest.fn<
  Promise<TFile | null>,
  [string, unknown?]
>()
const mockDeleteConversation = jest.fn<Promise<void>, [string]>()
const mockSaveConversation = jest.fn<Promise<void>, [string, ChatMessage[]]>()
const mockHandleToolMessage = jest.fn(() => false)
const mockSetViewState = jest.fn().mockResolvedValue(undefined)

jest.mock('../../contexts/app-context', () => {
  const app = {
    workspace: {
      getActiveFile: () => null,
      on: jest.fn(),
      off: jest.fn(),
      getLeaf: () => ({ setViewState: mockSetViewState }),
    },
  }
  return { useApp: () => app }
})

jest.mock('../../contexts/plugin-context', () => {
  const plugin = {
    manifest: { version: '1.0.0' },
    openSettings: jest.fn(),
  }
  return { usePlugin: () => plugin }
})

jest.mock('../../contexts/rag-context', () => {
  const rag = { getRAGEngine: jest.fn() }
  return { useRAG: () => rag }
})

jest.mock('../../contexts/settings-context', () => {
  const value = {
    settings: {
      chatModelId: 'test-model',
      applyModelId: 'test-model',
      embeddingModelId: 'test-embed',
      chatModels: [],
      embeddingModels: [],
      providers: [],
      chatOptions: {
        exportFolder: '',
        includeThinkingInExport: false,
      },
    },
    setSettings: jest.fn(),
  }
  return { useSettings: () => value }
})

jest.mock('../../core/llm/manager', () => ({
  getChatModelClient: jest.fn(() => ({
    providerClient: {},
    model: { id: 'test-model', providerType: 'openai' },
  })),
}))

jest.mock('../../utils/chat/apply', () => ({
  applyChangesToFile: jest.fn().mockResolvedValue({ content: 'updated' }),
  isAbortError: jest.fn(() => false),
  resolveApplyTargetFile: jest.fn().mockResolvedValue({
    path: 'note.md',
    stat: { mtime: 123 },
  }),
}))

jest.mock('../../utils/obsidian', () => ({
  openMarkdownFile: jest.fn(),
  readTFileContent: jest.fn().mockResolvedValue('original content'),
}))

jest.mock('../../hooks/useChatHistory', () => {
  return {
    useChatHistory: () => ({
      createOrUpdateConversation: jest.fn(),
      saveConversation: (id: string, messages: ChatMessage[]) =>
        mockSaveConversation(id, messages),
      deleteConversation: (id: string) => mockDeleteConversation(id),
      getChatMessagesById: (id: string) => mockGetChatMessagesById(id),
      updateConversationTitle: jest.fn().mockResolvedValue(undefined),
      togglePinConversation: jest.fn().mockResolvedValue(undefined),
      toggleArchiveConversation: jest.fn().mockResolvedValue(undefined),
      exportConversationToMarkdown: (id: string, options?: unknown) =>
        mockExportConversationToMarkdown(id, options),
      chatList: mockChatList,
    }),
  }
})

jest.mock('./useChatStreamManager', () => {
  const abortActiveStreams = jest.fn(() => 1)
  const stopActiveStreams = jest.fn()
  const isRequestCurrent = jest.fn(() => true)
  const isResponding = jest.fn(() => isStreamPending)
  return {
    useChatStreamManager: ({
      setChatMessages,
    }: {
      setChatMessages: (
        updater: (messages: ChatMessage[]) => ChatMessage[],
      ) => void
    }) => {
      streamSetChatMessages = setChatMessages
      return {
        abortActiveStreams,
        stopActiveStreams,
        isRequestCurrent,
        isResponding,
        submitChatMutation: {
          isPending: isStreamPending,
          submittedAt: 1000,
          mutate: mockMutate,
        },
      }
    },
  }
})

jest.mock('./useLiveVoice', () => {
  const end = jest.fn()
  const toggle = jest.fn()
  return {
    useLiveVoice: () => ({
      isActive: false,
      end,
      toggle,
      handleToolMessage: mockHandleToolMessage,
      panelProps: {},
    }),
  }
})

jest.mock('clsx', () => ({
  __esModule: true,
  default: (...args: unknown[]) => args.filter(Boolean).join(' '),
}))

jest.mock('../common/ReactModal', () => ({
  ReactModal: class {},
}))

jest.mock('./chat-input/LexicalContentEditable', () => ({
  __esModule: true,
  default: () => null,
}))

jest.mock('../modals/ConfirmModal', () => ({
  confirmAsync: jest.fn().mockResolvedValue(true),
}))

jest.mock('../modals/ErrorModal', () => ({
  ErrorModal: jest.fn().mockImplementation(() => ({ open: jest.fn() })),
}))

jest.mock('../modals/TemplateSectionModal', () => ({
  TemplateSectionModal: jest
    .fn()
    .mockImplementation(() => ({ open: jest.fn() })),
}))

jest.mock('./ChatListDropdown', () => ({
  ChatListDropdown: ({
    children,
    onSelect,
    onDelete,
  }: {
    children: ReactNode
    onSelect: (conversationId: string) => Promise<void>
    onDelete: (conversationId: string) => Promise<boolean> | Promise<void>
  }) => {
    chatDropdownOnSelect = onSelect
    chatDropdownOnDelete = onDelete
    return <div>{children}</div>
  },
}))

jest.mock('./QueryProgress', () => ({
  __esModule: true,
  default: () => null,
}))

jest.mock('./ChatErrorCard', () => ({
  __esModule: true,
  default: () => null,
}))

jest.mock('./LiveVoicePanel', () => ({
  LiveVoicePanel: () => null,
}))

jest.mock('./chat-input/ChatUserInput', () => {
  const MockChatUserInput = forwardRef(
    (props: { onChange: (content: unknown) => void }, _ref: Ref<unknown>) => {
      composerOnChange = props.onChange
      return <div />
    },
  )
  MockChatUserInput.displayName = 'MockChatUserInput'
  return {
    __esModule: true,
    default: MockChatUserInput,
  }
})

jest.mock('./chat-input/MentionableContentPreview', () => ({
  MentionableContentPreview: () => {
    renderCounts.userMessageItems++
    renderCounts.historicalUserMessageItems++
    return null
  },
}))

jest.mock('./AssistantToolMessageGroupActions', () => ({
  __esModule: true,
  default: ({ messages }: { messages: { id: string }[] }) => {
    renderCounts.assistantGroups++
    if (!messages.some((m) => m.id === activeAssistantId)) {
      renderCounts.historicalAssistantGroups++
    }
    return null
  },
}))

jest.mock('./ObsidianMarkdown', () => ({
  ObsidianMarkdown: ({ content }: { content: string }) => {
    renderCounts.assistantTextRenderers++
    if (!content.startsWith('active-')) {
      renderCounts.historicalAssistantTextRenderers++
    }
    return <div>{content}</div>
  },
}))

jest.mock('./MarkdownCodeComponent', () => ({
  __esModule: true,
  default: ({
    children,
    onApply,
  }: {
    children: string
    onApply: (blockToApply: string, filename?: string) => void
  }) => {
    applyHandlersByCode.set(children.trim(), onApply)
    return null
  },
}))

jest.mock('./ToolMessage', () => ({
  __esModule: true,
  default: ({
    message,
    onToolCallUpdate,
  }: {
    message: ChatToolMessage
    onToolCallUpdate: ToolCallUpdateHandler
  }) => {
    toolCallUpdateHandlersByMessageId.set(message.id, onToolCallUpdate)
    return null
  },
  getToolMessageContent: () => '',
}))

jest.mock('./AssistantMessageReasoning', () => ({
  __esModule: true,
  default: () => null,
}))

jest.mock('./MarkdownReferenceBlock', () => ({
  __esModule: true,
  default: () => null,
}))

jest.mock('./AssistantMessageAnnotations', () => ({
  __esModule: true,
  default: () => null,
}))

jest.mock('@radix-ui/react-tooltip', () => ({
  Provider: ({ children }: { children: ReactNode }) => <>{children}</>,
  Root: ({ children }: { children: ReactNode }) => <>{children}</>,
  Trigger: ({ children }: { children: ReactNode }) => <>{children}</>,
  Portal: ({ children }: { children: ReactNode }) => <>{children}</>,
  Content: ({ children }: { children: ReactNode }) => <>{children}</>,
}))

function buildConversation(turns: number): ChatMessage[] {
  const msgs: ChatMessage[] = []
  for (let i = 0; i < turns; i++) {
    const userMsg: ChatUserMessage = {
      role: 'user',
      id: `user-${i}`,
      content: null,
      promptContent: `User turn ${i}`,
      mentionables: [],
    }
    const assistantMsg: ChatAssistantMessage = {
      role: 'assistant',
      id: `assistant-${i}`,
      content:
        i === turns - 1 ? `active-turn-${i}-chunk-0` : `historical-turn-${i}`,
    }
    msgs.push(userMsg, assistantMsg)
  }
  return msgs
}

function resetRenderCounts() {
  renderCounts.userMessageItems = 0
  renderCounts.historicalUserMessageItems = 0
  renderCounts.assistantGroups = 0
  renderCounts.historicalAssistantGroups = 0
  renderCounts.assistantTextRenderers = 0
  renderCounts.historicalAssistantTextRenderers = 0
}

function runStreamingAndTypingSimulation(turns: number) {
  const doc = installDomShim()
  const container = doc.createElement('div')
  const root = createRoot(container as unknown as Element)

  const initialMessages = buildConversation(turns)
  activeAssistantId = `assistant-${turns - 1}`
  isStreamPending = true

  act(() => {
    root.render(<Chat />)
  })

  act(() => {
    streamSetChatMessages?.(() => initialMessages)
  })

  resetRenderCounts()

  // 200 streamed chunks updating only the last assistant message
  for (let chunk = 1; chunk <= 200; chunk++) {
    act(() => {
      streamSetChatMessages?.((prev) => {
        const next = prev.slice()
        const last = next[next.length - 1] as ChatAssistantMessage
        next[next.length - 1] = {
          ...last,
          content: `active-turn-${turns - 1}-chunk-${chunk}`,
        }
        return next
      })
    })
  }

  const streamingCounts = { ...renderCounts }

  // End streaming (single state transition), then measure 50 composer keystrokes
  isStreamPending = false
  act(() => {
    composerOnChange?.({
      root: {
        children: [],
        direction: null,
        format: '',
        indent: 0,
        type: 'root',
        version: 1,
      },
    })
  })
  resetRenderCounts()

  for (let k = 0; k < 50; k++) {
    act(() => {
      composerOnChange?.({
        root: {
          children: [],
          direction: null,
          format: '',
          indent: k,
          type: 'root',
          version: 1,
        },
      })
    })
  }

  const typingCounts = { ...renderCounts }

  act(() => {
    root.unmount()
  })

  return { streamingCounts, typingCounts }
}

describe('Chat memoization and callback stability', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    applyHandlersByCode.clear()
    toolCallUpdateHandlersByMessageId.clear()
    resetRenderCounts()
    mockChatList = []
    mockSaveConversation.mockResolvedValue(undefined)
    mockDeleteConversation.mockResolvedValue(undefined)
    mockExportConversationToMarkdown.mockResolvedValue(null)
  })

  it.each([20, 50])(
    'skips all historical message re-renders across 200 stream chunks and 50 keystrokes (%i turns)',
    (turns) => {
      const { streamingCounts, typingCounts } =
        runStreamingAndTypingSimulation(turns)

      expect(streamingCounts.historicalUserMessageItems).toBe(0)
      expect(streamingCounts.historicalAssistantGroups).toBe(0)
      expect(streamingCounts.historicalAssistantTextRenderers).toBe(0)
      expect(streamingCounts.assistantGroups).toBe(200)
      expect(streamingCounts.assistantTextRenderers).toBe(200)

      expect(typingCounts.historicalUserMessageItems).toBe(0)
      expect(typingCounts.historicalAssistantGroups).toBe(0)
      expect(typingCounts.historicalAssistantTextRenderers).toBe(0)
    },
  )

  it('lazily slices the exact message prefix when Apply is clicked on a historical or active block', async () => {
    const doc = installDomShim()
    const container = doc.createElement('div')
    const root = createRoot(container as unknown as Element)

    const u1: ChatUserMessage = {
      role: 'user',
      id: 'u1',
      content: null,
      promptContent: 'turn 1',
      mentionables: [],
    }
    const a1: ChatAssistantMessage = {
      role: 'assistant',
      id: 'a1',
      content: '<smtcmp_block filename="note.md">hist-code</smtcmp_block>',
    }
    const t1: ChatToolMessage = {
      role: 'tool',
      id: 't1',
      toolCalls: [],
    }
    const a1b: ChatAssistantMessage = {
      role: 'assistant',
      id: 'a1b',
      content: 'after tool',
    }
    const u2: ChatUserMessage = {
      role: 'user',
      id: 'u2',
      content: null,
      promptContent: 'turn 2',
      mentionables: [],
    }
    const a2: ChatAssistantMessage = {
      role: 'assistant',
      id: 'a2',
      content: '<smtcmp_block filename="note.md">active-code</smtcmp_block>',
    }
    const messages: ChatMessage[] = [u1, a1, t1, a1b, u2, a2]

    isStreamPending = false
    act(() => {
      root.render(<Chat />)
    })
    act(() => {
      streamSetChatMessages?.(() => messages)
    })

    const historicalApply = applyHandlersByCode.get('hist-code')
    expect(historicalApply).toBeDefined()
    await act(async () => {
      historicalApply?.('hist-code', 'note.md')
      await Promise.resolve()
    })

    expect(resolveApplyTargetFile).toHaveBeenCalledTimes(1)
    expect(readTFileContent).toHaveBeenCalledTimes(1)
    expect(applyChangesToFile).toHaveBeenCalledWith(
      expect.objectContaining({
        blockToApply: 'hist-code',
        chatMessages: [u1, a1, t1, a1b],
      }),
    )

    const activeApply = applyHandlersByCode.get('active-code')
    expect(activeApply).toBeDefined()
    await act(async () => {
      activeApply?.('active-code', 'note.md')
      await Promise.resolve()
    })

    expect(applyChangesToFile).toHaveBeenLastCalledWith(
      expect.objectContaining({
        blockToApply: 'active-code',
        chatMessages: messages,
      }),
    )

    act(() => {
      root.unmount()
    })
  })

  it('uses latest conversation ID and messages in stable handleToolCallUpdate after switching conversations', async () => {
    const doc = installDomShim()
    const container = doc.createElement('div')
    const root = createRoot(container as unknown as Element)

    const loadedConversation: ChatMessage[] = [
      {
        role: 'user',
        id: 'u-conv-2',
        content: null,
        promptContent: 'run tool',
        mentionables: [],
      },
      {
        role: 'tool',
        id: 'tool-conv-2',
        toolCalls: [
          {
            request: { id: 'tc-1', name: 'fs__read', arguments: '{}' },
            response: { status: ToolCallResponseStatus.PendingApproval },
          },
        ],
      },
    ]
    mockGetChatMessagesById.mockResolvedValue(loadedConversation)

    isStreamPending = false
    act(() => {
      root.render(<Chat />)
    })

    await act(async () => {
      await chatDropdownOnSelect?.('conv-2')
    })

    const handler = toolCallUpdateHandlersByMessageId.get('tool-conv-2')
    expect(handler).toBeDefined()

    act(() => {
      handler?.('tool-conv-2', 'tc-1', {
        status: ToolCallResponseStatus.Success,
        data: { type: 'text', text: 'ok' },
      })
    })

    expect(mockMutate).toHaveBeenCalledWith(
      expect.objectContaining({
        conversationId: 'conv-2',
      }),
    )

    act(() => {
      root.unmount()
    })
  })

  it('memoizes DarkModeProvider context value across parent re-renders', () => {
    const doc = installDomShim()
    const container = doc.createElement('div')
    const root = createRoot(container as unknown as Element)

    const seenValues: { isDarkMode: boolean }[] = []
    function Consumer() {
      seenValues.push(useDarkModeContext())
      return null
    }

    act(() => {
      root.render(
        <DarkModeProvider>
          <Consumer />
        </DarkModeProvider>,
      )
    })
    act(() => {
      root.render(
        <DarkModeProvider>
          <Consumer />
        </DarkModeProvider>,
      )
    })

    expect(seenValues.length).toBeGreaterThanOrEqual(2)
    expect(seenValues[0]).toBe(seenValues[seenValues.length - 1])

    act(() => {
      root.unmount()
    })
  })

  it('guards rapid Export button clicks so exportConversationToMarkdown runs once and disables while in flight', async () => {
    const doc = installDomShim()
    const container = doc.createElement('div')
    const root = createRoot(container as unknown as Element)

    const findElementByAriaLabel = (
      node: NodeShim,
      label: string,
    ): NodeShim | null => {
      if (node.attributes.get('aria-label') === label) return node
      for (const child of node.childNodes) {
        const found = findElementByAriaLabel(child, label)
        if (found) return found
      }
      return null
    }

    const getReactProps = (node: NodeShim): Record<string, unknown> => {
      const entry = Object.entries(node).find(([k]) =>
        k.startsWith('__reactProps$'),
      )
      return (entry?.[1] as Record<string, unknown>) ?? {}
    }

    let resolveExport: ((file: TFile | null) => void) | null = null
    mockExportConversationToMarkdown.mockImplementation(
      () =>
        new Promise<TFile | null>((resolve) => {
          resolveExport = resolve
        }),
    )

    isStreamPending = false
    act(() => {
      root.render(<Chat />)
    })
    act(() => {
      streamSetChatMessages?.(() => buildConversation(1))
    })

    const exportButton = findElementByAriaLabel(container, 'Export to Markdown')
    expect(exportButton).not.toBeNull()
    if (!exportButton) {
      throw new Error('Expected Export to Markdown button')
    }
    expect(getReactProps(exportButton).disabled).toBe(false)

    // Click twice in rapid succession before the first export resolves
    await act(async () => {
      const onClick = getReactProps(exportButton).onClick as () => void
      onClick()
      onClick()
      await Promise.resolve()
    })

    expect(mockExportConversationToMarkdown).toHaveBeenCalledTimes(1)
    expect(getReactProps(exportButton).disabled).toBe(true)

    await act(async () => {
      resolveExport?.({ path: 'Chats/Exported.md' } as TFile)
      await Promise.resolve()
    })

    expect(getReactProps(exportButton).disabled).toBe(false)

    act(() => {
      root.unmount()
    })
  })

  it('displays the underlying error message in Notice when export fails or returns null', async () => {
    const noticeMock = Notice as unknown as jest.Mock
    noticeMock.mockClear()
    const consoleErrorSpy = jest
      .spyOn(console, 'error')
      .mockImplementation(() => {})

    const doc = installDomShim()
    const container = doc.createElement('div')
    const root = createRoot(container as unknown as Element)

    const findElementByAriaLabel = (
      node: NodeShim,
      label: string,
    ): NodeShim | null => {
      if (node.attributes.get('aria-label') === label) return node
      for (const child of node.childNodes) {
        const found = findElementByAriaLabel(child, label)
        if (found) return found
      }
      return null
    }

    const getReactProps = (node: NodeShim): Record<string, unknown> => {
      const entry = Object.entries(node).find(([k]) =>
        k.startsWith('__reactProps$'),
      )
      return (entry?.[1] as Record<string, unknown>) ?? {}
    }

    try {
      isStreamPending = false
      act(() => {
        root.render(<Chat />)
      })
      act(() => {
        streamSetChatMessages?.(() => buildConversation(1))
      })

      const exportButton = findElementByAriaLabel(
        container,
        'Export to Markdown',
      )
      expect(exportButton).not.toBeNull()
      if (!exportButton) {
        throw new Error('Expected Export to Markdown button')
      }

      mockExportConversationToMarkdown.mockRejectedValueOnce(
        new Error('Vault folder is read-only'),
      )
      await act(async () => {
        ;(getReactProps(exportButton).onClick as () => void)()
        await Promise.resolve()
        await Promise.resolve()
      })
      expect(noticeMock).toHaveBeenLastCalledWith(
        'Failed to export conversation: Vault folder is read-only',
      )

      mockExportConversationToMarkdown.mockResolvedValueOnce(null)
      await act(async () => {
        ;(getReactProps(exportButton).onClick as () => void)()
        await Promise.resolve()
        await Promise.resolve()
      })
      expect(noticeMock).toHaveBeenLastCalledWith(
        'Failed to export conversation: Conversation not found',
      )
    } finally {
      consoleErrorSpy.mockRestore()
      act(() => {
        root.unmount()
      })
    }
  })

  it('starts a new empty chat instead of loading an archived chat when deleting the active conversation', async () => {
    const doc = installDomShim()
    const container = doc.createElement('div')
    const root = createRoot(container as unknown as Element)

    mockChatList = [
      {
        id: 'archived-chat',
        title: 'Archived chat',
        updatedAt: 200,
        schemaVersion: 1,
        archived: true,
      },
      {
        id: 'active-chat',
        title: 'Active chat',
        updatedAt: 100,
        schemaVersion: 1,
      },
    ]
    mockGetChatMessagesById.mockResolvedValue(buildConversation(1))

    isStreamPending = false
    act(() => {
      root.render(<Chat />)
    })

    // Load active-chat so it becomes the current conversation
    await act(async () => {
      await chatDropdownOnSelect?.('active-chat')
    })
    mockGetChatMessagesById.mockClear()

    // Delete active-chat when only archived-chat remains
    await act(async () => {
      await chatDropdownOnDelete?.('active-chat')
    })

    expect(mockDeleteConversation).toHaveBeenCalledWith('active-chat')
    expect(mockGetChatMessagesById).not.toHaveBeenCalledWith('archived-chat')

    act(() => {
      root.unmount()
    })
  })
})
