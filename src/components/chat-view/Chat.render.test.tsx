import { SerializedEditorState } from 'lexical'
import { ReactNode, Ref, act, forwardRef, useImperativeHandle } from 'react'
import { createRoot } from 'react-dom/client'

import {
  DarkModeProvider,
  useDarkModeContext,
} from '../../contexts/dark-mode-context'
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
import { PromptGenerator } from '../../utils/chat/promptGenerator'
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
const applyHandlersByCode = new Map<
  string,
  (blockToApply: string, filename?: string) => void
>()
const toolCallUpdateHandlersByMessageId = new Map<
  string,
  ToolCallUpdateHandler
>()
const groupActionsByFirstMessageId = new Map<
  string,
  {
    onBranch?: () => void
    onDelete?: () => void
    isActionsDisabled?: boolean
  }
>()

const mockMutate = jest.fn()
const mockSaveConversation = jest
  .fn<Promise<void>, [string, ChatMessage[], { title?: string }?]>()
  .mockResolvedValue(undefined)
const mockDeleteConversation = jest
  .fn<Promise<void>, [string]>()
  .mockResolvedValue(undefined)
const mockFocusComposer = jest.fn()
const mockGetChatMessagesById = jest.fn<
  Promise<ChatMessage[] | null>,
  [string]
>()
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
  const history = {
    createOrUpdateConversation: jest.fn(),
    saveConversation: (...args: [string, ChatMessage[], { title?: string }?]) =>
      mockSaveConversation(...args),
    deleteConversation: (id: string) => mockDeleteConversation(id),
    getChatMessagesById: (id: string) => mockGetChatMessagesById(id),
    updateConversationTitle: jest.fn().mockResolvedValue(undefined),
    togglePinConversation: jest.fn().mockResolvedValue(undefined),
    toggleArchiveConversation: jest.fn().mockResolvedValue(undefined),
    exportConversationToMarkdown: jest.fn().mockResolvedValue(null),
    chatList: [],
  }
  return { useChatHistory: () => history }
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
  }: {
    children: ReactNode
    onSelect: (conversationId: string) => Promise<void>
  }) => {
    chatDropdownOnSelect = onSelect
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
    (props: { onChange: (content: unknown) => void }, ref: Ref<unknown>) => {
      composerOnChange = props.onChange
      useImperativeHandle(ref, () => ({
        focus: mockFocusComposer,
        removeMentionables: jest.fn(),
      }))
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
  default: ({
    messages,
    onBranch,
    onDelete,
    isActionsDisabled,
  }: {
    messages: { id: string }[]
    onBranch?: () => void
    onDelete?: () => void
    isActionsDisabled?: boolean
  }) => {
    renderCounts.assistantGroups++
    if (!messages.some((m) => m.id === activeAssistantId)) {
      renderCounts.historicalAssistantGroups++
    }
    if (messages[0]) {
      groupActionsByFirstMessageId.set(messages[0].id, {
        onBranch,
        onDelete,
        isActionsDisabled,
      })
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
    groupActionsByFirstMessageId.clear()
    resetRenderCounts()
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
})

function makeSerializedTextState(text: string): SerializedEditorState {
  return {
    root: {
      children: [
        {
          children: [
            {
              detail: 0,
              format: 0,
              mode: 'normal',
              style: '',
              text,
              type: 'text',
              version: 1,
            },
          ],
          direction: 'ltr',
          format: '',
          indent: 0,
          type: 'paragraph',
          version: 1,
        },
      ],
      direction: 'ltr',
      format: '',
      indent: 0,
      type: 'root',
      version: 1,
    },
  } as unknown as SerializedEditorState
}

function findAllNodes(
  root: NodeShim,
  predicate: (node: NodeShim) => boolean,
): NodeShim[] {
  const result: NodeShim[] = []
  const visit = (node: NodeShim) => {
    if (predicate(node)) {
      result.push(node)
    }
    for (const child of node.childNodes) {
      visit(child)
    }
  }
  visit(root)
  return result
}

function getReactProps(node: NodeShim): Record<string, unknown> | undefined {
  const key = Object.keys(node).find((k) => k.startsWith('__reactProps$'))
  return key
    ? ((node as unknown as Record<string, unknown>)[key] as Record<
        string,
        unknown
      >)
    : undefined
}

function clickButton(node: NodeShim | undefined) {
  expect(node).toBeDefined()
  if (!node) return
  const props = getReactProps(node)
  expect(typeof props?.onClick).toBe('function')
  ;(props?.onClick as () => void)()
}

describe('Chat message delete and branching', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    applyHandlersByCode.clear()
    toolCallUpdateHandlersByMessageId.clear()
    groupActionsByFirstMessageId.clear()
    resetRenderCounts()
    isStreamPending = false
  })

  it('deletes a user message with its paired assistant/tool replies, cancels active apply, and disables delete while streaming', async () => {
    const doc = installDomShim()
    const container = doc.createElement('div')
    const root = createRoot(container as unknown as Element)

    let capturedSignal: AbortSignal | undefined
    ;(applyChangesToFile as jest.Mock).mockImplementationOnce(
      ({ signal }: { signal: AbortSignal }) => {
        capturedSignal = signal
        return new Promise(() => {
          // Keep pending until aborted
        })
      },
    )

    const u1: ChatUserMessage = {
      role: 'user',
      id: 'u1',
      content: makeSerializedTextState('First question'),
      promptContent: 'First question',
      mentionables: [],
    }
    const a1: ChatAssistantMessage = {
      role: 'assistant',
      id: 'a1',
      content: 'First answer',
    }
    const u2: ChatUserMessage = {
      role: 'user',
      id: 'u2',
      content: makeSerializedTextState('Second question'),
      promptContent: 'Second question',
      mentionables: [],
    }
    const t2: ChatToolMessage = {
      role: 'tool',
      id: 't2',
      toolCalls: [],
    }
    const a2: ChatAssistantMessage = {
      role: 'assistant',
      id: 'a2',
      content:
        'Second answer <smtcmp_block filename="note.md">u2-apply</smtcmp_block>',
    }

    isStreamPending = true
    act(() => {
      root.render(<Chat />)
    })
    act(() => {
      streamSetChatMessages?.(() => [u1, a1, u2, t2, a2])
    })

    const disabledDeleteButtons = findAllNodes(
      container,
      (n) =>
        n.tagName === 'BUTTON' &&
        n.attributes.get('aria-label') === 'Delete message',
    )
    expect(disabledDeleteButtons).toHaveLength(2)
    expect(getReactProps(disabledDeleteButtons[0])?.disabled).toBe(true)
    expect(groupActionsByFirstMessageId.get('a1')?.isActionsDisabled).toBe(true)

    // End streaming, start an active apply on a2, then delete u2
    isStreamPending = false
    act(() => {
      streamSetChatMessages?.((prev) => prev.slice())
    })

    const applyHandler = applyHandlersByCode.get('u2-apply')
    expect(applyHandler).toBeDefined()
    await act(async () => {
      applyHandler?.('u2-apply', 'note.md')
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(capturedSignal?.aborted).toBe(false)

    const deleteButtons = findAllNodes(
      container,
      (n) =>
        n.tagName === 'BUTTON' &&
        n.attributes.get('aria-label') === 'Delete message',
    )
    expect(deleteButtons).toHaveLength(2)
    expect(getReactProps(deleteButtons[1])?.disabled).toBe(false)

    act(() => {
      clickButton(deleteButtons[1])
    })

    const remainingDeleteButtons = findAllNodes(
      container,
      (n) =>
        n.tagName === 'BUTTON' &&
        n.attributes.get('aria-label') === 'Delete message',
    )
    expect(remainingDeleteButtons).toHaveLength(1)
    expect(capturedSignal?.aborted).toBe(true)
    expect(container.textContent).toContain('First question')
    expect(container.textContent).toContain('First answer')
    expect(container.textContent).not.toContain('Second question')
    expect(container.textContent).not.toContain('Second answer')
    expect(mockDeleteConversation).not.toHaveBeenCalled()

    act(() => {
      root.unmount()
    })
  })

  it('deletes a full assistant and tool group and cancels an active apply in that group', async () => {
    const doc = installDomShim()
    const container = doc.createElement('div')
    const root = createRoot(container as unknown as Element)

    let capturedSignal: AbortSignal | undefined
    ;(applyChangesToFile as jest.Mock).mockImplementationOnce(
      ({ signal }: { signal: AbortSignal }) => {
        capturedSignal = signal
        return new Promise(() => {
          // Keep pending until aborted
        })
      },
    )

    const u1: ChatUserMessage = {
      role: 'user',
      id: 'u1',
      content: makeSerializedTextState('Prompt 1'),
      promptContent: 'Prompt 1',
      mentionables: [],
    }
    const a1: ChatAssistantMessage = {
      role: 'assistant',
      id: 'a1',
      content: '<smtcmp_block filename="note.md">apply-target</smtcmp_block>',
    }
    const t1: ChatToolMessage = {
      role: 'tool',
      id: 't1',
      toolCalls: [],
    }
    const a1b: ChatAssistantMessage = {
      role: 'assistant',
      id: 'a1b',
      content: 'Follow-up in same group',
    }
    const u2: ChatUserMessage = {
      role: 'user',
      id: 'u2',
      content: makeSerializedTextState('Prompt 2'),
      promptContent: 'Prompt 2',
      mentionables: [],
    }

    act(() => {
      root.render(<Chat />)
    })
    act(() => {
      streamSetChatMessages?.(() => [u1, a1, t1, a1b, u2])
    })

    // Start apply on a1
    const applyHandler = applyHandlersByCode.get('apply-target')
    expect(applyHandler).toBeDefined()
    await act(async () => {
      applyHandler?.('apply-target', 'note.md')
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(capturedSignal).toBeDefined()
    expect(capturedSignal?.aborted).toBe(false)

    // Delete the [a1, t1, a1b] assistant+tool group
    const groupActions = groupActionsByFirstMessageId.get('a1')
    expect(groupActions?.onDelete).toBeDefined()
    act(() => {
      groupActions?.onDelete?.()
    })

    expect(capturedSignal?.aborted).toBe(true)
    expect(container.textContent).not.toContain('Follow-up in same group')
    expect(container.textContent).toContain('Prompt 1')
    expect(container.textContent).toContain('Prompt 2')

    act(() => {
      root.unmount()
    })
  })

  it('cleans up stored conversation and switches to a fresh ID when the last message is deleted', async () => {
    const doc = installDomShim()
    const container = doc.createElement('div')
    const root = createRoot(container as unknown as Element)

    const u1: ChatUserMessage = {
      role: 'user',
      id: 'u-only',
      content: makeSerializedTextState('Only message'),
      promptContent: 'Only message',
      mentionables: [],
    }
    mockGetChatMessagesById.mockResolvedValue([u1])

    act(() => {
      root.render(<Chat />)
    })
    await act(async () => {
      await chatDropdownOnSelect?.('conv-to-empty')
    })

    const deleteButtons = findAllNodes(
      container,
      (n) =>
        n.tagName === 'BUTTON' &&
        n.attributes.get('aria-label') === 'Delete message',
    )
    expect(deleteButtons).toHaveLength(1)

    await act(async () => {
      clickButton(deleteButtons[0])
      await Promise.resolve()
    })

    expect(mockDeleteConversation).toHaveBeenCalledWith('conv-to-empty')
    expect(container.textContent).not.toContain('Only message')

    act(() => {
      root.unmount()
    })
  })

  it('branches from an assistant group into a new chat without mutating the original conversation', async () => {
    const doc = installDomShim()
    const container = doc.createElement('div')
    const root = createRoot(container as unknown as Element)

    const u1: ChatUserMessage = {
      role: 'user',
      id: 'u1',
      content: makeSerializedTextState('Original topic'),
      promptContent: 'Original topic',
      mentionables: [],
    }
    const a1: ChatAssistantMessage = {
      role: 'assistant',
      id: 'a1',
      content: 'First reply',
      requestStartId: 'u1',
    }
    const t1: ChatToolMessage = {
      role: 'tool',
      id: 't1',
      toolCalls: [],
    }
    const a1b: ChatAssistantMessage = {
      role: 'assistant',
      id: 'a1b',
      content: 'Tool follow-up',
      requestStartId: 'u1',
    }
    const u2: ChatUserMessage = {
      role: 'user',
      id: 'u2',
      content: makeSerializedTextState('Drifted turn'),
      promptContent: 'Drifted turn',
      mentionables: [],
    }
    const a2: ChatAssistantMessage = {
      role: 'assistant',
      id: 'a2',
      content: 'Drifted reply',
    }
    const originalMessages: ChatMessage[] = [u1, a1, t1, a1b, u2, a2]
    mockGetChatMessagesById.mockResolvedValue(originalMessages)

    act(() => {
      root.render(<Chat />)
    })
    await act(async () => {
      await chatDropdownOnSelect?.('conv-original')
    })
    mockSaveConversation.mockClear()
    mockFocusComposer.mockClear()

    const groupActions = groupActionsByFirstMessageId.get('a1')
    expect(groupActions?.onBranch).toBeDefined()
    await act(async () => {
      groupActions?.onBranch?.()
      await Promise.resolve()
      await Promise.resolve()
    })

    // First save persists the original conversation untouched
    expect(mockSaveConversation).toHaveBeenNthCalledWith(
      1,
      'conv-original',
      originalMessages,
    )

    // Second save persists the cloned prefix under a brand-new conversation ID
    expect(mockSaveConversation).toHaveBeenCalledTimes(2)
    const [branchedConvId, branchedMessages, saveOptions] =
      mockSaveConversation.mock.calls[1]
    expect(branchedConvId).not.toBe('conv-original')
    expect(branchedMessages).toHaveLength(4)
    expect(saveOptions).toEqual({ title: 'Original topic (branch)' })

    // All message IDs are fresh and requestStartId is remapped to the cloned u1 ID
    const originalIds = new Set(originalMessages.map((m) => m.id))
    for (const msg of branchedMessages) {
      expect(originalIds.has(msg.id)).toBe(false)
    }
    expect((branchedMessages[1] as ChatAssistantMessage).requestStartId).toBe(
      branchedMessages[0].id,
    )
    expect((branchedMessages[3] as ChatAssistantMessage).requestStartId).toBe(
      branchedMessages[0].id,
    )

    // Active view switched to branched messages and composer was focused
    expect(container.textContent).toContain('Tool follow-up')
    expect(container.textContent).not.toContain('Drifted turn')
    expect(mockFocusComposer).toHaveBeenCalledTimes(1)

    // Original messages array was never mutated
    expect(originalMessages).toHaveLength(6)
    expect(a1.requestStartId).toBe('u1')

    act(() => {
      root.unmount()
    })
  })

  it('branches into a new chat when clicking Save in New Chat on an earlier user message edit', async () => {
    const doc = installDomShim()
    const container = doc.createElement('div')
    const root = createRoot(container as unknown as Element)

    const compileSpy = jest
      .spyOn(PromptGenerator.prototype, 'compileUserMessage')
      .mockResolvedValue({
        promptContent: 'Compiled edited message',
        similaritySearchResults: undefined,
      })

    const u1: ChatUserMessage = {
      role: 'user',
      id: 'u1',
      content: makeSerializedTextState('First turn'),
      promptContent: 'First turn',
      mentionables: [],
    }
    const a1: ChatAssistantMessage = {
      role: 'assistant',
      id: 'a1',
      content: 'First answer',
    }
    const u2: ChatUserMessage = {
      role: 'user',
      id: 'u2',
      content: makeSerializedTextState('Second turn'),
      promptContent: 'Second turn',
      mentionables: [],
    }
    const a2: ChatAssistantMessage = {
      role: 'assistant',
      id: 'a2',
      content: 'Second answer',
    }
    const originalMessages: ChatMessage[] = [u1, a1, u2, a2]
    mockGetChatMessagesById.mockResolvedValue(originalMessages)

    act(() => {
      root.render(<Chat />)
    })
    await act(async () => {
      await chatDropdownOnSelect?.('conv-edit-source')
    })
    mockSaveConversation.mockClear()
    mockFocusComposer.mockClear()

    // Click Edit message on u2 (which has a2 after it, so hasLaterMessages is true)
    const editButtons = findAllNodes(
      container,
      (n) =>
        n.tagName === 'BUTTON' &&
        n.attributes.get('aria-label') === 'Edit message',
    )
    expect(editButtons).toHaveLength(2)
    act(() => {
      clickButton(editButtons[1])
    })

    const saveInNewChatButton = findAllNodes(
      container,
      (n) =>
        n.tagName === 'BUTTON' && n.textContent.trim() === 'Save in New Chat',
    )[0]
    expect(saveInNewChatButton).toBeDefined()

    await act(async () => {
      clickButton(saveInNewChatButton)
      await Promise.resolve()
      await Promise.resolve()
      await Promise.resolve()
    })

    // Original conversation was saved intact
    expect(mockSaveConversation).toHaveBeenNthCalledWith(
      1,
      'conv-edit-source',
      originalMessages,
    )

    // New branched conversation was saved with cloned prefix [u1, a1] + edited u2
    expect(mockSaveConversation).toHaveBeenCalledTimes(2)
    const [branchedConvId, branchedMessages, saveOptions] =
      mockSaveConversation.mock.calls[1]
    expect(branchedConvId).not.toBe('conv-edit-source')
    expect(branchedMessages).toHaveLength(3)
    expect(saveOptions).toEqual({ title: 'First turn (branch)' })
    expect(branchedMessages[0].id).not.toBe('u1')
    expect(branchedMessages[1].id).not.toBe('a1')
    expect(branchedMessages[2].id).not.toBe('u2')

    // Submission ran on the new branched conversation ID
    expect(mockMutate).toHaveBeenCalledWith(
      expect.objectContaining({
        conversationId: branchedConvId,
      }),
    )
    expect(mockFocusComposer).toHaveBeenCalledTimes(1)

    compileSpy.mockRestore()
    act(() => {
      root.unmount()
    })
  })
})
