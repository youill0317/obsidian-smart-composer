import { MarkdownView, Notice, TFile, WorkspaceLeaf } from 'obsidian'
import { ReactNode, Ref, act, forwardRef } from 'react'
import { createRoot } from 'react-dom/client'

import { CHAT_VIEW_TYPE } from '../../constants'
import { ChatAssistantMessage, ChatMessage } from '../../types/chat'
import { applyChangesToFile } from '../../utils/chat/apply'

import Chat from './Chat'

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
  classList = { contains: () => false }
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

  addEventListener() {}
  removeEventListener() {}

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

const workspaceListeners = new Map<string, ((...args: unknown[]) => void)[]>()
let activeMarkdownView: MarkdownView | null = null
let openMarkdownLeaves: WorkspaceLeaf[] = []
const mockOpenFile = jest.fn().mockResolvedValue(undefined)
const mockVaultCreate = jest.fn(async (filePath: string, _content: string) => {
  return { path: filePath } as TFile
})

let streamSetChatMessages:
  | ((updater: (messages: ChatMessage[]) => ChatMessage[]) => void)
  | null = null
let capturedInsertHandler:
  | ((content: string) => boolean | Promise<boolean>)
  | null = null
let capturedCreateNoteHandler:
  | ((content: string, filename?: string) => boolean | Promise<boolean>)
  | null = null

jest.mock('../../contexts/app-context', () => {
  const app = {
    vault: {
      getFileByPath: () => null,
      getAbstractFileByPath: () => null,
      createFolder: jest.fn().mockResolvedValue(undefined),
      create: (filePath: string, content: string) =>
        mockVaultCreate(filePath, content),
      adapter: {
        exists: jest.fn().mockResolvedValue(false),
      },
    },
    workspace: {
      getActiveFile: () => null,
      getActiveViewOfType: () => activeMarkdownView,
      getLeavesOfType: () => openMarkdownLeaves,
      getLeaf: () => ({ openFile: mockOpenFile }),
      on: (event: string, cb: (...args: unknown[]) => void) => {
        const list = workspaceListeners.get(event) ?? []
        list.push(cb)
        workspaceListeners.set(event, list)
      },
      off: (event: string, cb: (...args: unknown[]) => void) => {
        const list = workspaceListeners.get(event) ?? []
        workspaceListeners.set(
          event,
          list.filter((fn) => fn !== cb),
        )
      },
    },
  }
  return { useApp: () => app }
})

jest.mock('../../contexts/plugin-context', () => ({
  usePlugin: () => ({
    manifest: { version: '1.0.0' },
    openSettings: jest.fn(),
  }),
}))

jest.mock('../../contexts/rag-context', () => ({
  useRAG: () => ({ getRAGEngine: jest.fn() }),
}))

jest.mock('../../contexts/settings-context', () => ({
  useSettings: () => ({
    settings: {
      chatModelId: 'test-model',
      applyModelId: 'test-model',
      embeddingModelId: 'test-embed',
      chatModels: [],
      embeddingModels: [],
      providers: [],
      chatOptions: {
        exportFolder: 'Exports',
        includeThinkingInExport: false,
      },
    },
    setSettings: jest.fn(),
  }),
}))

jest.mock('../../utils/chat/apply', () => ({
  applyChangesToFile: jest.fn(),
  isAbortError: jest.fn(() => false),
  resolveApplyTargetFile: jest.fn(),
}))

jest.mock('../../utils/obsidian', () => ({
  openMarkdownFile: jest.fn(),
  readTFileContent: jest.fn(),
}))

jest.mock('../../hooks/useChatHistory', () => ({
  useChatHistory: () => ({
    createOrUpdateConversation: jest.fn(),
    saveConversation: jest.fn().mockResolvedValue(undefined),
    deleteConversation: jest.fn().mockResolvedValue(undefined),
    getChatMessagesById: jest.fn().mockResolvedValue(null),
    updateConversationTitle: jest.fn().mockResolvedValue(undefined),
    togglePinConversation: jest.fn().mockResolvedValue(undefined),
    toggleArchiveConversation: jest.fn().mockResolvedValue(undefined),
    exportConversationToMarkdown: jest.fn().mockResolvedValue(null),
    chatList: [],
  }),
}))

jest.mock('./useChatStreamManager', () => ({
  useChatStreamManager: ({
    setChatMessages,
  }: {
    setChatMessages: (
      updater: (messages: ChatMessage[]) => ChatMessage[],
    ) => void
  }) => {
    streamSetChatMessages = setChatMessages
    return {
      abortActiveStreams: jest.fn(() => 1),
      stopActiveStreams: jest.fn(),
      isRequestCurrent: jest.fn(() => true),
      isResponding: jest.fn(() => false),
      submitChatMutation: {
        isPending: false,
        submittedAt: 1000,
        mutate: jest.fn(),
      },
    }
  },
}))

jest.mock('./useLiveVoice', () => ({
  useLiveVoice: () => ({
    isActive: false,
    end: jest.fn(),
    toggle: jest.fn(),
    handleToolMessage: jest.fn(() => false),
    panelProps: {},
  }),
}))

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
  ChatListDropdown: ({ children }: { children: ReactNode }) => (
    <div>{children}</div>
  ),
}))

jest.mock('./QueryProgress', () => ({ __esModule: true, default: () => null }))
jest.mock('./ChatErrorCard', () => ({ __esModule: true, default: () => null }))
jest.mock('./LiveVoicePanel', () => ({ LiveVoicePanel: () => null }))

jest.mock('./chat-input/ChatUserInput', () => {
  const MockChatUserInput = forwardRef(
    (_props: unknown, _ref: Ref<unknown>) => <div />,
  )
  MockChatUserInput.displayName = 'MockChatUserInput'
  return { __esModule: true, default: MockChatUserInput }
})

jest.mock('./AssistantToolMessageGroupActions', () => ({
  __esModule: true,
  default: ({
    onInsertAtCursor,
    onCreateNote,
  }: {
    onInsertAtCursor?: (content: string) => boolean | Promise<boolean>
    onCreateNote?: (content: string) => boolean | Promise<boolean>
  }) => {
    capturedInsertHandler = onInsertAtCursor ?? null
    capturedCreateNoteHandler = onCreateNote ?? null
    return null
  },
}))

jest.mock('./ObsidianMarkdown', () => ({
  ObsidianMarkdown: ({ content }: { content: string }) => <div>{content}</div>,
}))

jest.mock('./MarkdownCodeComponent', () => ({
  __esModule: true,
  default: () => null,
}))

jest.mock('./ToolMessage', () => ({
  __esModule: true,
  default: () => null,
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

describe('Chat leaf tracking for direct insert and create-note', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    workspaceListeners.clear()
    activeMarkdownView = null
    openMarkdownLeaves = []
    capturedInsertHandler = null
    capturedCreateNoteHandler = null
  })

  it('retains the last active MarkdownView when focus shifts to Chat, clears on Canvas, and never invokes Apply model', async () => {
    const doc = installDomShim()
    const container = doc.createElement('div')
    const root = createRoot(container as unknown as Element)

    const replaceSelection = jest.fn()
    const mdView = Object.create(MarkdownView.prototype) as MarkdownView
    Object.assign(mdView, {
      editor: { replaceSelection },
      getMode: () => 'source',
      getViewType: () => 'markdown',
    })
    const mdLeaf = { view: mdView } as unknown as WorkspaceLeaf
    ;(mdView as unknown as { leaf: WorkspaceLeaf }).leaf = mdLeaf
    openMarkdownLeaves = [mdLeaf]

    const chatLeaf = {
      view: { getViewType: () => CHAT_VIEW_TYPE },
    } as unknown as WorkspaceLeaf
    const canvasLeaf = {
      view: { getViewType: () => 'canvas' },
    } as unknown as WorkspaceLeaf

    act(() => {
      root.render(<Chat />)
    })

    const msg: ChatAssistantMessage = {
      role: 'assistant',
      id: 'a-1',
      content: '# Note Heading\nBody text',
    }
    act(() => {
      streamSetChatMessages?.(() => [msg])
    })

    const emitLeafChange = (leaf: WorkspaceLeaf | null) => {
      for (const listener of workspaceListeners.get('active-leaf-change') ??
        []) {
        listener(leaf)
      }
    }

    // 1. User focuses MarkdownView, then clicks into Chat sidebar
    act(() => {
      activeMarkdownView = mdView
      emitLeafChange(mdLeaf)
      activeMarkdownView = null
      emitLeafChange(chatLeaf)
    })

    expect(capturedInsertHandler?.('Hello cursor')).toBe(true)
    expect(replaceSelection).toHaveBeenCalledWith('Hello cursor')
    expect(applyChangesToFile).not.toHaveBeenCalled()

    // 2. User switches to a Canvas leaf, then clicks back into Chat sidebar
    act(() => {
      activeMarkdownView = null
      emitLeafChange(canvasLeaf)
      emitLeafChange(chatLeaf)
    })

    expect(capturedInsertHandler?.('Should not insert')).toBe(false)
    expect(replaceSelection).toHaveBeenCalledTimes(1)
    expect(Notice).toHaveBeenCalled()

    // 3. User clicks Create new note
    const created = await capturedCreateNoteHandler?.(
      '# Note Heading\nBody text',
    )
    expect(created).toBe(true)
    expect(mockVaultCreate).toHaveBeenCalledWith(
      'Exports/Note Heading.md',
      '# Note Heading\nBody text',
    )
    expect(mockOpenFile).toHaveBeenCalledTimes(1)
    expect(applyChangesToFile).not.toHaveBeenCalled()

    act(() => {
      root.unmount()
    })
  })
})
