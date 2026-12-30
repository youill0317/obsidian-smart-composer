import { SerializedEditorState } from 'lexical'
import { TFile, TFolder } from 'obsidian'
import {
  Dispatch,
  ReactNode,
  Ref,
  SetStateAction,
  act,
  createRef,
  forwardRef,
  memo,
  useContext,
  useSyncExternalStore,
} from 'react'
import { createRoot } from 'react-dom/client'

import {
  ChatAssistantMessage,
  ChatMessage,
  ChatToolMessage,
  ChatUserMessage,
} from '../../types/chat'
import { Mentionable } from '../../types/mentionable'
import { ToolCallResponseStatus } from '../../types/tool-call.types'
import {
  applyChangesToFile,
  resolveApplyTargetFile,
} from '../../utils/chat/apply'
import { PromptGenerator } from '../../utils/chat/promptGenerator'
import { readTFileContent } from '../../utils/obsidian'
import { confirmAsync } from '../modals/ConfirmModal'

import { ApplyProgressContext } from './applyProgressStore'
import Chat, {
  ChatRef,
  INITIAL_VISIBLE_MESSAGE_GROUPS,
  OLDER_MESSAGE_GROUPS_BATCH_SIZE,
} from './Chat'
import { plainTextToEditorState } from './chat-input/utils/plain-text-to-editor-state'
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
  chatListDropdown: 0,
  chatUserInput: 0,
  queryProgress: 0,
  userMessageItems: 0,
  historicalUserMessageItems: 0,
  assistantGroups: 0,
  historicalAssistantGroups: 0,
  assistantTextRenderers: 0,
  historicalAssistantTextRenderers: 0,
  markdownCodeComponents: 0,
  nonApplyingMarkdownCodeComponents: 0,
  applyProgressLeafRenders: 0,
  tooltipProviders: 0,
}

let lastApplyProgressChars = 0
let activeCancelApplyHandler: (() => void) | null = null

let activeAssistantId = ''
let streamSetChatMessages:
  | ((updater: (messages: ChatMessage[]) => ChatMessage[]) => void)
  | null = null
let streamOnStreamStopped:
  | ((info: {
      conversationId: string
      lastMessageId: string
      kind: 'before-response' | 'partial-response'
    }) => void)
  | null = null
let streamOnStreamError:
  | ((
      classified: { retryable: boolean; message: string },
      variables: { chatMessages: ChatMessage[]; conversationId: string },
    ) => void)
  | null = null
let composerInitialState: SerializedEditorState | null = null
let composerMentionables: Mentionable[] = []
let composerOnChange: ((content: SerializedEditorState) => void) | null = null
let composerOnSubmit:
  | ((content: SerializedEditorState, useVaultSearch?: boolean) => void)
  | null = null
let composerSetMentionables: Dispatch<SetStateAction<Mentionable[]>> | null =
  null
let isStreamPending = false
type CapturedErrorCardProps = {
  kind: 'chat' | 'apply'
  classified: { retryable: boolean; message: string }
  onRetry?: () => void
  isRetrying?: boolean
}
let lastErrorCardProps: CapturedErrorCardProps | null = null
const getLastErrorCardProps = (): CapturedErrorCardProps | null =>
  lastErrorCardProps
type CapturedQueryProgressProps = {
  state: unknown
  onRetry?: () => void
  onSendWithoutVaultSearch?: () => void
}
let lastQueryProgressProps: CapturedQueryProgressProps | null = null
let inlineEditorOnChange: ((content: SerializedEditorState) => void) | null =
  null
let chatDropdownOnSelect: ((conversationId: string) => Promise<void>) | null =
  null
const regenerateHandlersByFirstMessageId = new Map<string, () => void>()
const mockGenerateResponse = jest.fn<Promise<unknown>, unknown[]>()
const applyHandlersByCode = new Map<
  string,
  (blockToApply: string, filename?: string) => void
>()
const toolCallUpdateHandlersByMessageId = new Map<
  string,
  ToolCallUpdateHandler
>()

const mockMutate = jest.fn()
const mockStopActiveStreams = jest.fn()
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
      systemPrompt: '',
      chatModels: [],
      embeddingModels: [],
      providers: [],
      chatOptions: {
        exportFolder: '',
        includeThinkingInExport: false,
        includeCurrentFileContent: false,
      },
      ragOptions: {
        thresholdTokens: 8192,
      },
      mcp: {
        servers: [],
      },
    },
    setSettings: jest.fn(),
  }
  return { useSettings: () => value }
})

jest.mock('../../core/llm/manager', () => ({
  getChatModelClient: jest.fn(() => ({
    providerClient: {
      generateResponse: (...args: unknown[]) => mockGenerateResponse(...args),
    },
    model: { id: 'test-model', providerType: 'openai', model: 'gpt-4o' },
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
  readMultipleTFiles: jest.fn().mockResolvedValue(['note content']),
  getNestedFiles: jest.fn().mockReturnValue([]),
}))

jest.mock('../../hooks/useChatHistory', () => {
  const history = {
    createOrUpdateConversation: jest.fn(),
    saveConversation: jest.fn().mockResolvedValue(undefined),
    deleteConversation: jest.fn().mockResolvedValue(undefined),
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
  const isRequestCurrent = jest.fn(() => true)
  const isResponding = jest.fn(() => isStreamPending)
  return {
    useChatStreamManager: ({
      setChatMessages,
      onStreamStopped,
      onStreamError,
    }: {
      setChatMessages: (
        updater: (messages: ChatMessage[]) => ChatMessage[],
      ) => void
      onStreamStopped?: (info: {
        conversationId: string
        lastMessageId: string
        kind: 'before-response' | 'partial-response'
      }) => void
      onStreamError?: (
        classified: { retryable: boolean; message: string },
        variables: { chatMessages: ChatMessage[]; conversationId: string },
      ) => void
    }) => {
      streamSetChatMessages = setChatMessages
      streamOnStreamStopped = onStreamStopped ?? null
      streamOnStreamError = onStreamError ?? null
      return {
        abortActiveStreams,
        stopActiveStreams: mockStopActiveStreams,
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

jest.mock('clsx', () => {
  const clsx = (...args: unknown[]) => args.filter(Boolean).join(' ')
  return {
    __esModule: true,
    default: clsx,
    clsx,
  }
})

jest.mock('../common/ReactModal', () => ({
  ReactModal: class {},
}))

jest.mock('./chat-input/LexicalContentEditable', () => ({
  __esModule: true,
  default: ({
    onChange,
  }: {
    onChange?: (content: SerializedEditorState) => void
  }) => {
    inlineEditorOnChange = onChange ?? null
    return null
  },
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

jest.mock('./ChatListDropdown', () => {
  const MockChatListDropdown = memo(function MockChatListDropdown({
    children,
    onSelect,
  }: {
    children: ReactNode
    onSelect: (conversationId: string) => Promise<void>
  }) {
    renderCounts.chatListDropdown++
    chatDropdownOnSelect = onSelect
    return <div>{children}</div>
  })
  return {
    ChatListDropdown: MockChatListDropdown,
  }
})

jest.mock('./QueryProgress', () => ({
  __esModule: true,
  default: (props: CapturedQueryProgressProps) => {
    renderCounts.queryProgress++
    lastQueryProgressProps = props
    return null
  },
}))

jest.mock('./ChatErrorCard', () => ({
  __esModule: true,
  default: (props: {
    kind: 'chat' | 'apply'
    classified: { retryable: boolean; message: string }
    onRetry?: () => void
    isRetrying?: boolean
  }) => {
    lastErrorCardProps = props
    return null
  },
}))

jest.mock('./LiveVoicePanel', () => ({
  LiveVoicePanel: () => null,
}))

jest.mock('./chat-input/ChatUserInput', () => {
  const MockChatUserInput = memo(
    forwardRef(
      (
        props: {
          initialSerializedEditorState: SerializedEditorState | null
          onChange: (content: SerializedEditorState) => void
          onSubmit: (
            content: SerializedEditorState,
            useVaultSearch?: boolean,
          ) => void
          mentionables: Mentionable[]
          setMentionables: Dispatch<SetStateAction<Mentionable[]>>
        },
        _ref: Ref<unknown>,
      ) => {
        renderCounts.chatUserInput++
        composerInitialState = props.initialSerializedEditorState
        composerMentionables = props.mentionables
        composerOnChange = props.onChange
        composerOnSubmit = props.onSubmit
        composerSetMentionables = props.setMentionables
        return <div />
      },
    ),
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
    onRegenerate,
  }: {
    messages: { id: string }[]
    onRegenerate?: () => void
  }) => {
    renderCounts.assistantGroups++
    if (!messages.some((m) => m.id === activeAssistantId)) {
      renderCounts.historicalAssistantGroups++
    }
    if (messages[0] && onRegenerate) {
      regenerateHandlersByFirstMessageId.set(messages[0].id, onRegenerate)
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

const noopStoreSubscribe = () => () => {}
const getZeroStoreSnapshot = () => 0

function MockApplyProgressLeaf() {
  const store = useContext(ApplyProgressContext)
  const chars = useSyncExternalStore(
    store ? store.subscribe : noopStoreSubscribe,
    store ? store.getSnapshot : getZeroStoreSnapshot,
    getZeroStoreSnapshot,
  )
  renderCounts.applyProgressLeafRenders++
  lastApplyProgressChars = chars
  return null
}

jest.mock('./MarkdownCodeComponent', () => ({
  __esModule: true,
  default: memo(function MockMarkdownCodeComponent({
    blockId,
    children,
    isApplying,
    onApply,
    onCancelApply,
  }: {
    blockId?: string
    children: string
    isApplying?: boolean
    onApply: (blockId: string, blockToApply: string, filename?: string) => void
    onCancelApply?: () => void
  }) {
    renderCounts.markdownCodeComponents++
    if (!isApplying) {
      renderCounts.nonApplyingMarkdownCodeComponents++
    } else {
      activeCancelApplyHandler = onCancelApply ?? null
    }
    applyHandlersByCode.set(children.trim(), (blockToApply, filename) =>
      onApply(blockId ?? '', blockToApply, filename),
    )
    return isApplying ? <MockApplyProgressLeaf /> : null
  }),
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
  Provider: ({ children }: { children: ReactNode }) => {
    renderCounts.tooltipProviders++
    return <>{children}</>
  },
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
  renderCounts.chatListDropdown = 0
  renderCounts.chatUserInput = 0
  renderCounts.queryProgress = 0
  renderCounts.userMessageItems = 0
  renderCounts.historicalUserMessageItems = 0
  renderCounts.assistantGroups = 0
  renderCounts.historicalAssistantGroups = 0
  renderCounts.assistantTextRenderers = 0
  renderCounts.historicalAssistantTextRenderers = 0
  renderCounts.markdownCodeComponents = 0
  renderCounts.nonApplyingMarkdownCodeComponents = 0
  renderCounts.applyProgressLeafRenders = 0
  renderCounts.tooltipProviders = 0
}

function makeEditorState(text: string): SerializedEditorState {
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
      expect(streamingCounts.chatListDropdown).toBe(0)
      expect(streamingCounts.chatUserInput).toBe(0)

      expect(typingCounts.chatListDropdown).toBe(0)
      expect(typingCounts.chatUserInput).toBe(0)
      expect(typingCounts.userMessageItems).toBe(0)
      expect(typingCounts.assistantGroups).toBe(0)
      expect(typingCounts.historicalUserMessageItems).toBe(0)
      expect(typingCounts.historicalAssistantGroups).toBe(0)
      expect(typingCounts.historicalAssistantTextRenderers).toBe(0)
    },
  )

  it('keeps onChange and setMentionables stable across streaming chunks and triggers zero Chat re-renders on keystrokes', () => {
    const doc = installDomShim()
    const container = doc.createElement('div')
    const root = createRoot(container as unknown as Element)

    const initialMessages = buildConversation(3)
    activeAssistantId = 'assistant-2'
    isStreamPending = true

    act(() => {
      root.render(<Chat />)
    })

    const initialOnChange = composerOnChange
    const initialSetMentionables = composerSetMentionables
    expect(initialOnChange).toBeDefined()
    expect(initialSetMentionables).toBeDefined()

    act(() => {
      streamSetChatMessages?.(() => initialMessages)
    })

    for (let chunk = 1; chunk <= 5; chunk++) {
      act(() => {
        streamSetChatMessages?.((prev) => {
          const next = prev.slice()
          const last = next[next.length - 1] as ChatAssistantMessage
          next[next.length - 1] = {
            ...last,
            content: `active-turn-2-chunk-${chunk}`,
          }
          return next
        })
      })
      expect(composerOnChange).toBe(initialOnChange)
      expect(composerSetMentionables).toBe(initialSetMentionables)
    }

    resetRenderCounts()

    for (let i = 0; i < 20; i++) {
      act(() => {
        composerOnChange?.(makeEditorState(`draft text ${i}`))
      })
    }

    expect(renderCounts.chatListDropdown).toBe(0)
    expect(renderCounts.chatUserInput).toBe(0)
    expect(renderCounts.userMessageItems).toBe(0)
    expect(renderCounts.assistantGroups).toBe(0)

    act(() => {
      root.unmount()
    })
  })

  it('persists and restores both ref-backed draft text and mentionables across conversation switches', async () => {
    const doc = installDomShim()
    const container = doc.createElement('div')
    const root = createRoot(container as unknown as Element)

    const conv1Messages = buildConversation(1)
    const conv2Messages = buildConversation(1)
    mockGetChatMessagesById.mockImplementation((id: string) =>
      Promise.resolve(id === 'conv-1' ? conv1Messages : conv2Messages),
    )

    isStreamPending = false
    act(() => {
      root.render(<Chat />)
    })

    await act(async () => {
      await chatDropdownOnSelect?.('conv-1')
    })

    const draftState = makeEditorState('unsent draft in conv-1')
    const addedFileMentionable: Mentionable = {
      type: 'file',
      file: { name: 'spec.md', path: 'docs/spec.md' } as TFile,
    }

    // Type draft text (ref-only update, no Chat re-render)
    resetRenderCounts()
    act(() => {
      composerOnChange?.(draftState)
    })
    expect(renderCounts.chatListDropdown).toBe(0)

    // Add a mentionable after typing -> must preserve typed draft content
    act(() => {
      composerSetMentionables?.((prev) => [...prev, addedFileMentionable])
    })
    expect(composerInitialState).toBe(draftState)
    expect(composerMentionables).toContainEqual(addedFileMentionable)

    // Type more text after adding mentionable
    const updatedDraftState = makeEditorState('unsent draft in conv-1 updated')
    act(() => {
      composerOnChange?.(updatedDraftState)
    })

    // Switch to conv-2 -> composer should be clean
    await act(async () => {
      await chatDropdownOnSelect?.('conv-2')
    })
    expect(composerInitialState).toBeNull()
    expect(composerMentionables).not.toContainEqual(addedFileMentionable)

    // Switch back to conv-1 -> both latest draft text and mentionables restored
    await act(async () => {
      await chatDropdownOnSelect?.('conv-1')
    })
    expect(composerInitialState).toEqual(updatedDraftState)
    expect(composerMentionables).toContainEqual(addedFileMentionable)

    act(() => {
      root.unmount()
    })
  })

  it('submits the current editor content and mentionables and clears the composer', async () => {
    const doc = installDomShim()
    const container = doc.createElement('div')
    const root = createRoot(container as unknown as Element)

    const addedFileMentionable: Mentionable = {
      type: 'file',
      file: { name: 'notes.md', path: 'notes.md' } as TFile,
    }

    isStreamPending = false
    act(() => {
      root.render(<Chat />)
    })

    const submittedContent = makeEditorState('hello from composer')
    act(() => {
      composerOnChange?.(submittedContent)
      composerSetMentionables?.((prev) => [...prev, addedFileMentionable])
    })

    expect(composerMentionables).toContainEqual(addedFileMentionable)

    await act(async () => {
      composerOnSubmit?.(submittedContent, false)
      await Promise.resolve()
      await Promise.resolve()
    })

    // Composer is cleared after submission
    expect(composerInitialState).toBeNull()
    expect(composerMentionables).not.toContainEqual(addedFileMentionable)

    // Submitted message includes both editor content and mentionables
    expect(mockMutate).toHaveBeenCalledTimes(1)
    const mutateArg = mockMutate.mock.calls[0][0] as {
      chatMessages: ChatMessage[]
    }
    const submittedUserMsg = mutateArg.chatMessages.find(
      (m): m is ChatUserMessage => m.role === 'user',
    )
    expect(submittedUserMsg?.content).toEqual(submittedContent)
    expect(submittedUserMsg?.mentionables).toContainEqual(addedFileMentionable)

    act(() => {
      root.unmount()
    })
  })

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

  it('renders minimal inline dividers for manual compaction, auto compaction, and requestStartId fallback', () => {
    const doc = installDomShim()
    const container = doc.createElement('div')
    const root = createRoot(container as unknown as Element)

    const messages: ChatMessage[] = [
      {
        role: 'user',
        id: 'u1',
        content: null,
        promptContent: 'First question',
        mentionables: [],
      },
      {
        role: 'assistant',
        id: 'a1',
        content: 'First answer',
        clientCompaction: {
          summary: 'Summary after turn 1',
          mode: 'manual',
        },
      },
      {
        role: 'user',
        id: 'u2',
        content: null,
        promptContent: 'Second question',
        mentionables: [],
      },
      {
        role: 'assistant',
        id: 'a2',
        content: 'Second answer',
        clientCompaction: {
          summary: 'Summary after turn 2',
          mode: 'auto',
        },
      },
      {
        role: 'user',
        id: 'u3',
        content: null,
        promptContent: 'Third question',
        mentionables: [],
      },
      {
        role: 'assistant',
        id: 'a3',
        content: 'Third answer',
      },
      {
        role: 'user',
        id: 'u4',
        content: null,
        promptContent: 'Fourth question',
        mentionables: [],
      },
      {
        role: 'assistant',
        id: 'a4',
        content: 'Fourth answer',
        requestStartId: 'u4',
      },
    ]

    isStreamPending = false
    act(() => {
      root.render(<Chat />)
    })
    act(() => {
      streamSetChatMessages?.(() => messages)
    })

    const text = container.textContent
    expect(text).toContain('Conversation compacted')
    expect(text).toContain('Earlier messages compacted')
    expect(text).toContain('Earlier messages trimmed from context')

    act(() => {
      root.unmount()
    })
  })

  it('clears composer immediately on /compact, shows Stop Compacting, prevents duplicates, supports retry with customInstructions, and discloses saved summaries', async () => {
    const doc = installDomShim()
    const container = doc.createElement('div')
    const root = createRoot(container as unknown as Element)

    const history: ChatMessage[] = [
      {
        role: 'user',
        id: 'u1',
        content: plainTextToEditorState('Earlier question'),
        promptContent: 'Earlier question',
        mentionables: [],
      },
      {
        role: 'assistant',
        id: 'a1',
        content: 'Earlier answer',
      },
    ]

    isStreamPending = false
    lastErrorCardProps = null
    mockMutate.mockClear()
    mockGenerateResponse.mockReset()

    act(() => {
      root.render(<Chat />)
    })
    act(() => {
      streamSetChatMessages?.(() => history)
    })

    // 1. Submit /compact while pending: clears composer immediately, shows Stop Compacting,
    // renders non-interactive progress divider, and ignores duplicate /compact submissions.
    let rejectFirstCompaction: ((err: Error) => void) | null = null
    mockGenerateResponse.mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          rejectFirstCompaction = reject
        }),
    )

    const draftState = plainTextToEditorState('/compact focus on citations')
    act(() => {
      composerOnChange?.(draftState)
    })

    await act(async () => {
      composerOnSubmit?.(draftState, false)
      await Promise.resolve()
    })

    expect(mockMutate).not.toHaveBeenCalled()
    expect(composerInitialState).toBeNull()
    expect(container.textContent).toContain('Compacting conversation…')
    expect(container.textContent).toContain('Stop Compacting')
    expect(container.textContent).not.toContain('Stop Generation')
    expect(
      findNode(
        container,
        (n) =>
          n.attributes.get('role') === 'separator' &&
          n.attributes.get('aria-label') === 'Compacting conversation…',
      ),
    ).not.toBeNull()

    // Duplicate /compact while running is ignored
    await act(async () => {
      composerOnSubmit?.(draftState, false)
      await Promise.resolve()
    })
    expect(mockGenerateResponse).toHaveBeenCalledTimes(1)

    // 2. Retryable failure sets retryCompaction metadata so ChatErrorCard renders Retry
    const consoleErrorSpy = jest
      .spyOn(console, 'error')
      .mockImplementation(() => {})

    await act(async () => {
      rejectFirstCompaction?.(new Error('503 Service Unavailable'))
      await Promise.resolve()
      await Promise.resolve()
    })

    consoleErrorSpy.mockRestore()
    expect(container.textContent).not.toContain('Conversation compacted')
    const errorCardProps = getLastErrorCardProps()
    expect(errorCardProps).not.toBeNull()
    expect(errorCardProps?.onRetry).toBeDefined()
    expect(errorCardProps?.isRetrying).toBe(false)

    // 3. Clicking Retry re-runs compaction with original customInstructions and persists summary
    mockGenerateResponse.mockResolvedValueOnce({
      id: 'compact-1',
      model: 'gpt-4o',
      object: 'chat.completion',
      choices: [
        {
          finish_reason: 'stop',
          message: { role: 'assistant', content: 'Compacted citation summary' },
        },
      ],
    })

    await act(async () => {
      errorCardProps?.onRetry?.()
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(mockGenerateResponse).toHaveBeenCalledTimes(2)
    const secondRequest = mockGenerateResponse.mock.calls[1]?.[1] as {
      messages: { content: string }[]
    }
    expect(
      secondRequest.messages[secondRequest.messages.length - 1]?.content,
    ).toContain('focus on citations')
    expect(container.textContent).toContain('Conversation compacted')
    expect(container.textContent).not.toContain('Compacted citation summary')

    // 4. Clicking the completed CompactionDivider expands customInstructions and summary
    const dividerToggle = findNode(
      container,
      (n) =>
        n.tagName === 'BUTTON' &&
        getClassName(n).includes('smtcmp-compaction-divider-toggle'),
    )
    expect(dividerToggle).not.toBeNull()
    expect(dividerToggle?.attributes.get('aria-expanded')).toBe('false')

    act(() => {
      if (dividerToggle) triggerReactClick(dividerToggle)
    })

    expect(dividerToggle?.attributes.get('aria-expanded')).toBe('true')
    expect(container.textContent).toContain('focus on citations')
    expect(container.textContent).toContain('Compacted citation summary')

    act(() => {
      if (dividerToggle) triggerReactClick(dividerToggle)
    })
    expect(dividerToggle?.attributes.get('aria-expanded')).toBe('false')
    expect(container.textContent).not.toContain('Compacted citation summary')

    act(() => {
      root.unmount()
    })
  })

  it('regenerates the preceding user turn cleanly after a compaction boundary', async () => {
    const doc = installDomShim()
    const container = doc.createElement('div')
    const root = createRoot(container as unknown as Element)

    const u1: ChatUserMessage = {
      role: 'user',
      id: 'u1',
      content: plainTextToEditorState('Turn 1'),
      promptContent: 'Turn 1',
      mentionables: [],
    }
    const a1: ChatAssistantMessage = {
      role: 'assistant',
      id: 'a1',
      content: 'Reply 1',
      clientCompaction: {
        summary: 'Summary of turn 1',
        mode: 'manual',
      },
    }
    const u2: ChatUserMessage = {
      role: 'user',
      id: 'u2',
      content: plainTextToEditorState('Turn 2'),
      promptContent: 'Turn 2',
      mentionables: [],
    }
    const a2: ChatAssistantMessage = {
      role: 'assistant',
      id: 'a2',
      content: 'Reply 2',
    }

    isStreamPending = false
    mockMutate.mockClear()
    regenerateHandlersByFirstMessageId.clear()

    act(() => {
      root.render(<Chat />)
    })
    act(() => {
      streamSetChatMessages?.(() => [u1, a1, u2, a2])
    })

    const regenerateA2 = regenerateHandlersByFirstMessageId.get('a2')
    expect(regenerateA2).toBeDefined()

    await act(async () => {
      regenerateA2?.()
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(mockMutate).toHaveBeenCalledTimes(1)
    const submittedMessages = mockMutate.mock.calls[0][0]
      .chatMessages as ChatMessage[]
    expect(submittedMessages.map((m) => m.id)).toEqual(['u1', 'a1', 'u2'])
    expect(
      submittedMessages[1].role === 'assistant'
        ? submittedMessages[1].clientCompaction?.summary
        : undefined,
    ).toBe('Summary of turn 1')

    act(() => {
      root.unmount()
    })
  })

  it('wraps actual ChatListDropdown and ChatUserInput exports with React.memo', () => {
    const actualDropdownModule = jest.requireActual<{
      ChatListDropdown: { $$typeof?: symbol }
    }>('./ChatListDropdown')
    const actualUserInputModule = jest.requireActual<{
      default: { $$typeof?: symbol }
    }>('./chat-input/ChatUserInput')

    expect(actualDropdownModule.ChatListDropdown.$$typeof).toBe(
      Symbol.for('react.memo'),
    )
    expect(actualUserInputModule.default.$$typeof).toBe(
      Symbol.for('react.memo'),
    )
  })
})

function getClassName(node: NodeShim): string {
  return node.attributes.get('class') ?? node.className
}

function findNode(
  root: NodeShim,
  predicate: (node: NodeShim) => boolean,
): NodeShim | null {
  if (predicate(root)) return root
  for (const child of root.childNodes) {
    const match = findNode(child, predicate)
    if (match) return match
  }
  return null
}

function dispatchScroll(node: NodeShim) {
  for (const fn of [...(node._listeners.scroll ?? [])]) {
    fn({ type: 'scroll', target: node })
  }
}

function triggerReactClick(node: NodeShim) {
  const propsKey = Object.keys(node).find((k) => k.startsWith('__reactProps$'))
  if (!propsKey) {
    throw new Error('React props not found on node')
  }
  const props = (node as unknown as Record<string, Record<string, unknown>>)[
    propsKey
  ]
  if (typeof props.onClick !== 'function') {
    throw new Error('onClick handler not found on node')
  }
  ;(props.onClick as () => void)()
}

function triggerReactKeyDown(
  node: NodeShim,
  event: {
    key: string
    defaultPrevented?: boolean
    nativeEvent?: { isComposing?: boolean; keyCode?: number }
    preventDefault: jest.Mock
    stopPropagation: jest.Mock
  },
) {
  const propsKey = Object.keys(node).find((k) => k.startsWith('__reactProps$'))
  if (!propsKey) {
    throw new Error('React props not found on node')
  }
  const props = (node as unknown as Record<string, Record<string, unknown>>)[
    propsKey
  ]
  if (typeof props.onKeyDown !== 'function') {
    throw new Error('onKeyDown handler not found on node')
  }
  ;(props.onKeyDown as (evt: typeof event) => void)(event)
}

describe('Chat scroll behavior and jump-to-bottom control', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    isStreamPending = false
  })

  it('shows the jump-to-bottom button only when scrolled away and jumps to bottom on click', () => {
    const doc = installDomShim()
    const container = doc.createElement('div')
    const root = createRoot(container as unknown as Element)

    act(() => {
      root.render(<Chat />)
    })

    const messagesEl = findNode(
      container,
      (n) => getClassName(n) === 'smtcmp-chat-messages',
    )
    expect(messagesEl).not.toBeNull()
    if (!messagesEl) return

    // Initially hidden (wrapper unmounted when idle at the bottom)
    expect(
      findNode(
        container,
        (n) => getClassName(n) === 'smtcmp-chat-floating-controls',
      ),
    ).toBeNull()
    expect(
      findNode(
        container,
        (n) => getClassName(n) === 'smtcmp-scroll-to-bottom-btn',
      ),
    ).toBeNull()

    // Simulate a scrollable conversation at the bottom, then scroll up
    messagesEl.clientHeight = 400
    messagesEl.scrollHeight = 1200
    messagesEl.scrollTop = 800
    act(() => {
      dispatchScroll(messagesEl)
    })
    expect(
      findNode(
        container,
        (n) => getClassName(n) === 'smtcmp-chat-floating-controls',
      ),
    ).toBeNull()
    expect(
      findNode(
        container,
        (n) => getClassName(n) === 'smtcmp-scroll-to-bottom-btn',
      ),
    ).toBeNull()

    messagesEl.scrollTop = 300
    act(() => {
      dispatchScroll(messagesEl)
    })

    const floatingControls = findNode(
      container,
      (n) => getClassName(n) === 'smtcmp-chat-floating-controls',
    )
    expect(floatingControls).not.toBeNull()
    const jumpBtn = floatingControls
      ? findNode(
          floatingControls,
          (n) => getClassName(n) === 'smtcmp-scroll-to-bottom-btn',
        )
      : null
    expect(jumpBtn).not.toBeNull()
    expect(jumpBtn?.attributes.get('aria-label')).toBe('Scroll to bottom')

    // Clicking the button scrolls to maxScrollTop and unmounts the wrapper
    act(() => {
      if (jumpBtn) triggerReactClick(jumpBtn)
    })

    expect(messagesEl.scrollTop).toBe(800)
    expect(
      findNode(
        container,
        (n) => getClassName(n) === 'smtcmp-scroll-to-bottom-btn',
      ),
    ).toBeNull()
    expect(
      findNode(
        container,
        (n) => getClassName(n) === 'smtcmp-chat-floating-controls',
      ),
    ).toBeNull()

    act(() => {
      root.unmount()
    })
  })

  it('groups stop-generation and jump-to-bottom buttons inside .smtcmp-chat-floating-controls during streaming scroll-away', () => {
    isStreamPending = true
    const doc = installDomShim()
    const container = doc.createElement('div')
    const root = createRoot(container as unknown as Element)

    act(() => {
      root.render(<Chat />)
    })

    const messagesEl = findNode(
      container,
      (n) => getClassName(n) === 'smtcmp-chat-messages',
    )
    expect(messagesEl).not.toBeNull()
    if (!messagesEl) return

    // Streaming at the bottom: wrapper mounts with only Stop Generation
    const initialWrapper = findNode(
      container,
      (n) => getClassName(n) === 'smtcmp-chat-floating-controls',
    )
    expect(initialWrapper).not.toBeNull()
    if (!initialWrapper) return
    expect(
      findNode(
        initialWrapper,
        (n) => getClassName(n) === 'smtcmp-stop-gen-btn',
      ),
    ).not.toBeNull()
    expect(
      findNode(
        initialWrapper,
        (n) => getClassName(n) === 'smtcmp-scroll-to-bottom-btn',
      ),
    ).toBeNull()

    // Scroll away during streaming: both buttons mount inside the shared wrapper
    messagesEl.clientHeight = 400
    messagesEl.scrollHeight = 1200
    messagesEl.scrollTop = 250
    act(() => {
      dispatchScroll(messagesEl)
    })

    const streamingWrapper = findNode(
      container,
      (n) => getClassName(n) === 'smtcmp-chat-floating-controls',
    )
    expect(streamingWrapper).not.toBeNull()
    if (!streamingWrapper) return

    const stopBtn = findNode(
      streamingWrapper,
      (n) => getClassName(n) === 'smtcmp-stop-gen-btn',
    )
    const jumpBtn = findNode(
      streamingWrapper,
      (n) => getClassName(n) === 'smtcmp-scroll-to-bottom-btn',
    )
    expect(stopBtn).not.toBeNull()
    expect(jumpBtn).not.toBeNull()
    expect(jumpBtn?.attributes.get('aria-label')).toBe('Scroll to bottom')

    // Clicking scroll-to-bottom returns to bottom and hides jumpBtn while keeping stopBtn in the wrapper
    act(() => {
      if (jumpBtn) triggerReactClick(jumpBtn)
    })

    expect(messagesEl.scrollTop).toBe(800)
    const afterJumpWrapper = findNode(
      container,
      (n) => getClassName(n) === 'smtcmp-chat-floating-controls',
    )
    expect(afterJumpWrapper).not.toBeNull()
    if (!afterJumpWrapper) return
    expect(
      findNode(
        afterJumpWrapper,
        (n) => getClassName(n) === 'smtcmp-stop-gen-btn',
      ),
    ).not.toBeNull()
    expect(
      findNode(
        afterJumpWrapper,
        (n) => getClassName(n) === 'smtcmp-scroll-to-bottom-btn',
      ),
    ).toBeNull()

    act(() => {
      root.unmount()
    })
  })

  it('scrolls to bottom on handleLoadConversation and hides jump button on handleNewChat', async () => {
    const doc = installDomShim()
    const container = doc.createElement('div')
    const root = createRoot(container as unknown as Element)

    const savedConversation: ChatMessage[] = [
      {
        role: 'user',
        id: 'saved-u1',
        content: null,
        promptContent: 'hello',
        mentionables: [],
      },
      {
        role: 'assistant',
        id: 'saved-a1',
        content: 'saved response',
      },
    ]
    mockGetChatMessagesById.mockResolvedValue(savedConversation)

    act(() => {
      root.render(<Chat />)
    })

    const messagesEl = findNode(
      container,
      (n) => getClassName(n) === 'smtcmp-chat-messages',
    )
    expect(messagesEl).not.toBeNull()
    if (!messagesEl) return

    // Scroll away in the current thread
    messagesEl.clientHeight = 400
    messagesEl.scrollHeight = 1400
    messagesEl.scrollTop = 200
    act(() => {
      dispatchScroll(messagesEl)
    })
    expect(
      findNode(
        container,
        (n) => getClassName(n) === 'smtcmp-scroll-to-bottom-btn',
      ),
    ).not.toBeNull()

    // Loading a saved conversation scrolls to the bottom and clears scrolled-away state
    await act(async () => {
      await chatDropdownOnSelect?.('saved-conv-1')
    })
    expect(messagesEl.scrollTop).toBe(1000)
    expect(
      findNode(
        container,
        (n) => getClassName(n) === 'smtcmp-scroll-to-bottom-btn',
      ),
    ).toBeNull()

    // Scroll away again, then start a new chat via the New Chat header button
    messagesEl.scrollTop = 250
    act(() => {
      dispatchScroll(messagesEl)
    })
    expect(
      findNode(
        container,
        (n) => getClassName(n) === 'smtcmp-scroll-to-bottom-btn',
      ),
    ).not.toBeNull()

    const newChatBtn = findNode(
      container,
      (n) => n.attributes.get('aria-label') === 'New Chat',
    )
    expect(newChatBtn).not.toBeNull()

    act(() => {
      if (newChatBtn) triggerReactClick(newChatBtn)
    })
    expect(
      findNode(
        container,
        (n) => getClassName(n) === 'smtcmp-scroll-to-bottom-btn',
      ),
    ).toBeNull()

    act(() => {
      root.unmount()
    })
  })

  it('scrolls to bottom and hides jump button on handleContinueResponse', () => {
    const doc = installDomShim()
    const container = doc.createElement('div')
    const root = createRoot(container as unknown as Element)

    const messagesWithFinishedTool: ChatMessage[] = [
      {
        role: 'user',
        id: 'u-tool',
        content: null,
        promptContent: 'run tool',
        mentionables: [],
      },
      {
        role: 'tool',
        id: 'tool-1',
        toolCalls: [
          {
            request: { id: 'tc-1', name: 'fs__read', arguments: '{}' },
            response: {
              status: ToolCallResponseStatus.Success,
              data: { type: 'text', text: 'done' },
            },
          },
        ],
      },
    ]

    act(() => {
      root.render(<Chat />)
    })
    act(() => {
      streamSetChatMessages?.(() => messagesWithFinishedTool)
    })

    const messagesEl = findNode(
      container,
      (n) => getClassName(n) === 'smtcmp-chat-messages',
    )
    expect(messagesEl).not.toBeNull()
    if (!messagesEl) return

    // Scroll away to inspect tool output
    messagesEl.clientHeight = 400
    messagesEl.scrollHeight = 1300
    messagesEl.scrollTop = 100
    act(() => {
      dispatchScroll(messagesEl)
    })
    expect(
      findNode(
        container,
        (n) => getClassName(n) === 'smtcmp-scroll-to-bottom-btn',
      ),
    ).not.toBeNull()

    const continueBtn = findNode(
      container,
      (n) => getClassName(n) === 'smtcmp-continue-response-button',
    )
    expect(continueBtn).not.toBeNull()

    act(() => {
      if (continueBtn) triggerReactClick(continueBtn)
    })

    expect(mockMutate).toHaveBeenCalledTimes(1)
    expect(messagesEl.scrollTop).toBe(900)
    expect(
      findNode(
        container,
        (n) => getClassName(n) === 'smtcmp-scroll-to-bottom-btn',
      ),
    ).toBeNull()

    act(() => {
      root.unmount()
    })
  })

  it('merges initialMentionables and deduplicates addMentionablesToChat calls', () => {
    const container = document.createElement('div') as unknown as HTMLElement
    const root = createRoot(container)
    const chatRef = createRef<ChatRef>()

    const noteA = Object.assign(Object.create(TFile.prototype) as TFile, {
      path: 'Notes/A.md',
      name: 'A.md',
      extension: 'md',
    })
    const noteB = Object.assign(Object.create(TFile.prototype) as TFile, {
      path: 'Notes/B.md',
      name: 'B.md',
      extension: 'md',
    })
    const folder = Object.assign(Object.create(TFolder.prototype) as TFolder, {
      path: 'Projects',
      name: 'Projects',
      children: [],
    })

    act(() => {
      root.render(
        <Chat
          ref={chatRef}
          initialMentionables={[
            { type: 'file', file: noteA },
            { type: 'file', file: noteA },
          ]}
        />,
      )
    })

    expect(composerMentionables).toEqual([
      { type: 'current-file', file: null },
      { type: 'file', file: noteA },
    ])

    act(() => {
      chatRef.current?.addMentionablesToChat([
        { type: 'file', file: noteA },
        { type: 'folder', folder },
        { type: 'file', file: noteB },
        { type: 'folder', folder },
      ])
    })

    expect(composerMentionables).toEqual([
      { type: 'current-file', file: null },
      { type: 'file', file: noteA },
      { type: 'folder', folder },
      { type: 'file', file: noteB },
    ])

    act(() => {
      root.unmount()
    })
  })

  it('exposes hasActiveGeneration and stopGeneration on ChatRef and stops active streaming on Escape', () => {
    const doc = installDomShim()
    const container = doc.createElement('div')
    const root = createRoot(container as unknown as Element)
    const chatRef = createRef<ChatRef>()

    isStreamPending = false
    act(() => {
      root.render(<Chat ref={chatRef} />)
    })

    const chatContainer = findNode(
      container,
      (n) => getClassName(n) === 'smtcmp-chat-container',
    )
    expect(chatContainer).not.toBeNull()

    // Idle state: hasActiveGeneration is false, stopGeneration returns false, Escape is ignored
    expect(chatRef.current?.hasActiveGeneration()).toBe(false)
    expect(chatRef.current?.stopGeneration()).toBe(false)
    expect(mockStopActiveStreams).not.toHaveBeenCalled()

    const idleEscapePrevent = jest.fn()
    if (chatContainer) {
      triggerReactKeyDown(chatContainer, {
        key: 'Escape',
        defaultPrevented: false,
        nativeEvent: { isComposing: false, keyCode: 27 },
        preventDefault: idleEscapePrevent,
        stopPropagation: jest.fn(),
      })
    }
    expect(idleEscapePrevent).not.toHaveBeenCalled()
    expect(mockStopActiveStreams).not.toHaveBeenCalled()

    // Active streaming state
    isStreamPending = true
    act(() => {
      root.render(<Chat ref={chatRef} />)
    })

    expect(chatRef.current?.hasActiveGeneration()).toBe(true)

    // Escape defers when defaultPrevented is true (e.g. open popover or inline edit)
    const deferredPrevent = jest.fn()
    if (chatContainer) {
      triggerReactKeyDown(chatContainer, {
        key: 'Escape',
        defaultPrevented: true,
        nativeEvent: { isComposing: false, keyCode: 27 },
        preventDefault: deferredPrevent,
        stopPropagation: jest.fn(),
      })
    }
    expect(deferredPrevent).not.toHaveBeenCalled()
    expect(mockStopActiveStreams).not.toHaveBeenCalled()

    // Escape defers during IME composition
    const composingPrevent = jest.fn()
    if (chatContainer) {
      triggerReactKeyDown(chatContainer, {
        key: 'Escape',
        defaultPrevented: false,
        nativeEvent: { isComposing: true, keyCode: 27 },
        preventDefault: composingPrevent,
        stopPropagation: jest.fn(),
      })
    }
    expect(composingPrevent).not.toHaveBeenCalled()
    expect(mockStopActiveStreams).not.toHaveBeenCalled()

    // Unhandled Escape stops active generation
    const activeEscapePrevent = jest.fn()
    const activeEscapeStop = jest.fn()
    if (chatContainer) {
      triggerReactKeyDown(chatContainer, {
        key: 'Escape',
        defaultPrevented: false,
        nativeEvent: { isComposing: false, keyCode: 27 },
        preventDefault: activeEscapePrevent,
        stopPropagation: activeEscapeStop,
      })
    }
    expect(activeEscapePrevent).toHaveBeenCalledTimes(1)
    expect(activeEscapeStop).toHaveBeenCalledTimes(1)
    expect(mockStopActiveStreams).toHaveBeenCalledTimes(1)

    // Imperative stopGeneration() also stops active streams and returns true
    expect(chatRef.current?.stopGeneration()).toBe(true)
    expect(mockStopActiveStreams).toHaveBeenCalledTimes(2)

    isStreamPending = false
    act(() => {
      root.unmount()
    })
  })
})

describe('Vault Search persistence on submit, edit, regenerate, and fallback retry', () => {
  const makeSimilarityResult = (path: string, content: string) => ({
    id: 1,
    path,
    mtime: 1000,
    content,
    model: 'test-embed',
    dimension: 3,
    metadata: { startLine: 1, endLine: 5 },
    similarity: 0.92,
  })

  afterEach(() => {
    jest.restoreAllMocks()
    lastQueryProgressProps = null
    inlineEditorOnChange = null
  })

  it('persists useVaultSearch: true when submitting with Vault Search from the composer', async () => {
    const doc = installDomShim()
    const container = doc.createElement('div')
    const root = createRoot(container as unknown as Element)

    const vaultHit = makeSimilarityResult('notes/vault.md', 'Vault snippet')
    const compileSpy = jest
      .spyOn(PromptGenerator.prototype, 'compileUserMessage')
      .mockResolvedValue({
        promptContent: 'Vault compiled prompt',
        similaritySearchResults: [vaultHit],
      })

    isStreamPending = false
    mockMutate.mockClear()

    act(() => {
      root.render(<Chat />)
    })

    await act(async () => {
      composerOnSubmit?.(plainTextToEditorState('Search my vault'), true)
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(compileSpy).toHaveBeenCalledTimes(1)
    expect(compileSpy.mock.calls[0][0].useVaultSearch).toBe(true)
    expect(compileSpy.mock.calls[0][0].message.useVaultSearch).toBe(true)

    expect(mockMutate).toHaveBeenCalledTimes(1)
    const submittedMessages = mockMutate.mock.calls[0][0]
      .chatMessages as ChatMessage[]
    expect(submittedMessages).toHaveLength(1)
    const submittedUser = submittedMessages[0] as ChatUserMessage
    expect(submittedUser.useVaultSearch).toBe(true)
    expect(submittedUser.similaritySearchResults).toEqual([vaultHit])

    act(() => {
      root.unmount()
    })
  })

  it('preserves useVaultSearch: true and refreshes similaritySearchResults when regenerating a Vault Chat turn', async () => {
    const doc = installDomShim()
    const container = doc.createElement('div')
    const root = createRoot(container as unknown as Element)

    const initialHit = makeSimilarityResult('notes/old.md', 'Initial snippet')
    const refreshedHit = makeSimilarityResult(
      'notes/fresh.md',
      'Refreshed snippet',
    )
    const compileSpy = jest
      .spyOn(PromptGenerator.prototype, 'compileUserMessage')
      .mockResolvedValue({
        promptContent: 'Refreshed vault prompt',
        similaritySearchResults: [refreshedHit],
      })

    const vaultUserMessage: ChatUserMessage = {
      role: 'user',
      id: 'u-vault',
      content: plainTextToEditorState('What are my roadmap goals?'),
      promptContent: 'Initial vault prompt',
      mentionables: [],
      similaritySearchResults: [initialHit],
      useVaultSearch: true,
    }
    const assistantMessage: ChatAssistantMessage = {
      role: 'assistant',
      id: 'a-vault',
      content: 'Initial grounded answer',
    }

    isStreamPending = false
    mockMutate.mockClear()
    regenerateHandlersByFirstMessageId.clear()

    act(() => {
      root.render(<Chat />)
    })
    act(() => {
      streamSetChatMessages?.(() => [vaultUserMessage, assistantMessage])
    })

    const regenerateHandler = regenerateHandlersByFirstMessageId.get('a-vault')
    expect(regenerateHandler).toBeDefined()

    await act(async () => {
      regenerateHandler?.()
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(compileSpy).toHaveBeenCalledTimes(1)
    expect(compileSpy.mock.calls[0][0].useVaultSearch).toBe(true)

    expect(mockMutate).toHaveBeenCalledTimes(1)
    const submittedMessages = mockMutate.mock.calls[0][0]
      .chatMessages as ChatMessage[]
    expect(submittedMessages).toHaveLength(1)
    const regeneratedUser = submittedMessages[0] as ChatUserMessage
    expect(regeneratedUser.id).toBe('u-vault')
    expect(regeneratedUser.useVaultSearch).toBe(true)
    expect(regeneratedUser.similaritySearchResults).toEqual([refreshedHit])

    act(() => {
      root.unmount()
    })
  })

  it('preserves useVaultSearch: true and updates similaritySearchResults when saving an inline edit on a Vault Chat turn', async () => {
    const doc = installDomShim()
    const container = doc.createElement('div')
    const root = createRoot(container as unknown as Element)

    const initialHit = makeSimilarityResult('notes/old.md', 'Old snippet')
    const editedHit = makeSimilarityResult('notes/edited.md', 'Edited snippet')
    const compileSpy = jest
      .spyOn(PromptGenerator.prototype, 'compileUserMessage')
      .mockResolvedValue({
        promptContent: 'Edited vault prompt',
        similaritySearchResults: [editedHit],
      })

    const vaultUserMessage: ChatUserMessage = {
      role: 'user',
      id: 'u-edit-vault',
      content: plainTextToEditorState('Original vault question'),
      promptContent: 'Original vault prompt',
      mentionables: [],
      similaritySearchResults: [initialHit],
      useVaultSearch: true,
    }
    const assistantMessage: ChatAssistantMessage = {
      role: 'assistant',
      id: 'a-edit-vault',
      content: 'Original reply',
    }

    isStreamPending = false
    mockMutate.mockClear()

    act(() => {
      root.render(<Chat />)
    })
    act(() => {
      streamSetChatMessages?.(() => [vaultUserMessage, assistantMessage])
    })

    const editButton = findNode(
      container,
      (node) => node.attributes.get('aria-label') === 'Edit message',
    )
    expect(editButton).not.toBeNull()

    act(() => {
      if (editButton) triggerReactClick(editButton)
    })

    act(() => {
      inlineEditorOnChange?.(plainTextToEditorState('Refined vault question'))
    })

    const saveButton = findNode(container, (node) =>
      getClassName(node).includes('smtcmp-user-message-edit-save'),
    )
    expect(saveButton).not.toBeNull()

    await act(async () => {
      if (saveButton) triggerReactClick(saveButton)
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(compileSpy).toHaveBeenCalledTimes(1)
    expect(compileSpy.mock.calls[0][0].useVaultSearch).toBe(true)

    expect(mockMutate).toHaveBeenCalledTimes(1)
    const submittedMessages = mockMutate.mock.calls[0][0]
      .chatMessages as ChatMessage[]
    expect(submittedMessages).toHaveLength(1)
    const editedUser = submittedMessages[0] as ChatUserMessage
    expect(editedUser.id).toBe('u-edit-vault')
    expect(editedUser.useVaultSearch).toBe(true)
    expect(editedUser.similaritySearchResults).toEqual([editedHit])

    act(() => {
      root.unmount()
    })
  })

  it('keeps useVaultSearch disabled on edit and regenerate for plain messages even when similaritySearchResults exist', async () => {
    const doc = installDomShim()
    const container = doc.createElement('div')
    const root = createRoot(container as unknown as Element)

    const thresholdRagHit = makeSimilarityResult(
      'notes/big-file.md',
      'Token-threshold RAG snippet',
    )
    const compileSpy = jest
      .spyOn(PromptGenerator.prototype, 'compileUserMessage')
      .mockResolvedValue({
        promptContent: 'Plain compiled prompt',
        similaritySearchResults: undefined,
      })

    const plainUserMessage: ChatUserMessage = {
      role: 'user',
      id: 'u-plain-rag',
      content: plainTextToEditorState('Summarize this large file'),
      promptContent: 'Plain prompt',
      mentionables: [],
      similaritySearchResults: [thresholdRagHit],
    }
    const assistantMessage: ChatAssistantMessage = {
      role: 'assistant',
      id: 'a-plain-rag',
      content: 'Summary reply',
    }

    isStreamPending = false
    mockMutate.mockClear()
    regenerateHandlersByFirstMessageId.clear()

    act(() => {
      root.render(<Chat />)
    })
    act(() => {
      streamSetChatMessages?.(() => [plainUserMessage, assistantMessage])
    })

    // Regenerate plain turn
    await act(async () => {
      regenerateHandlersByFirstMessageId.get('a-plain-rag')?.()
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(compileSpy).toHaveBeenCalledTimes(1)
    expect(compileSpy.mock.calls[0][0].useVaultSearch).toBe(false)
    expect(
      (mockMutate.mock.calls[0][0].chatMessages[0] as ChatUserMessage)
        .useVaultSearch,
    ).toBeUndefined()

    // Edit plain turn
    const editButton = findNode(
      container,
      (node) => node.attributes.get('aria-label') === 'Edit message',
    )
    expect(editButton).not.toBeNull()

    act(() => {
      if (editButton) triggerReactClick(editButton)
    })
    act(() => {
      inlineEditorOnChange?.(plainTextToEditorState('Edited plain question'))
    })

    const saveButton = findNode(container, (node) =>
      getClassName(node).includes('smtcmp-user-message-edit-save'),
    )
    expect(saveButton).not.toBeNull()

    await act(async () => {
      if (saveButton) triggerReactClick(saveButton)
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(compileSpy).toHaveBeenCalledTimes(2)
    expect(compileSpy.mock.calls[1][0].useVaultSearch).toBe(false)
    expect(
      (mockMutate.mock.calls[1][0].chatMessages[0] as ChatUserMessage)
        .useVaultSearch,
    ).toBeUndefined()

    act(() => {
      root.unmount()
    })
  })

  it('clears useVaultSearch when retrying a failed Vault Search turn as plain chat so later regenerations stay plain', async () => {
    const doc = installDomShim()
    const container = doc.createElement('div')
    const root = createRoot(container as unknown as Element)

    const compileSpy = jest
      .spyOn(PromptGenerator.prototype, 'compileUserMessage')
      .mockRejectedValueOnce(new Error('Embedding service unavailable'))
      .mockResolvedValue({
        promptContent: 'Plain fallback prompt',
        similaritySearchResults: undefined,
      })

    isStreamPending = false
    mockMutate.mockClear()
    regenerateHandlersByFirstMessageId.clear()

    act(() => {
      root.render(<Chat />)
    })

    // 1. Submit with Vault Search -> fails during compileUserMessage
    await act(async () => {
      composerOnSubmit?.(plainTextToEditorState('Search my notes'), true)
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(compileSpy).toHaveBeenCalledTimes(1)
    expect(compileSpy.mock.calls[0][0].useVaultSearch).toBe(true)
    expect(lastQueryProgressProps?.onSendWithoutVaultSearch).toBeDefined()

    // 2. Click plain-chat fallback in QueryProgress
    await act(async () => {
      lastQueryProgressProps?.onSendWithoutVaultSearch?.()
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(compileSpy).toHaveBeenCalledTimes(2)
    expect(compileSpy.mock.calls[1][0].useVaultSearch).toBe(false)
    expect(mockMutate).toHaveBeenCalledTimes(1)
    const fallbackUser = mockMutate.mock.calls[0][0]
      .chatMessages[0] as ChatUserMessage
    expect(fallbackUser.useVaultSearch).toBeUndefined()

    // 3. Simulate assistant reply arriving, then regenerate
    act(() => {
      streamSetChatMessages?.((prev) => [
        ...prev,
        {
          role: 'assistant',
          id: 'a-after-fallback',
          content: 'Plain answer',
        },
      ])
    })

    const regenerateHandler =
      regenerateHandlersByFirstMessageId.get('a-after-fallback')
    expect(regenerateHandler).toBeDefined()

    await act(async () => {
      regenerateHandler?.()
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(compileSpy).toHaveBeenCalledTimes(3)
    expect(compileSpy.mock.calls[2][0].useVaultSearch).toBe(false)
    const regeneratedUser = mockMutate.mock.calls[1][0]
      .chatMessages[0] as ChatUserMessage
    expect(regeneratedUser.useVaultSearch).toBeUndefined()

    act(() => {
      root.unmount()
    })
  })

  it('triggers zero Chat, group, text renderer, or sibling code block re-renders across 1,000 apply onProgress callbacks and cleans up on cancel/unmount', async () => {
    const doc = installDomShim()
    const originalRaf = globalThis.requestAnimationFrame
    const originalCancelRaf = globalThis.cancelAnimationFrame
    const rafCallbacks = new Map<number, FrameRequestCallback>()
    let nextRafId = 1
    globalThis.requestAnimationFrame = jest.fn((cb: FrameRequestCallback) => {
      const id = nextRafId++
      rafCallbacks.set(id, cb)
      return id
    })
    globalThis.cancelAnimationFrame = jest.fn((id: number) => {
      rafCallbacks.delete(id)
    })

    const flushRaf = () => {
      for (const [id, cb] of Array.from(rafCallbacks.entries())) {
        rafCallbacks.delete(id)
        cb(16)
      }
    }

    let capturedOnProgress: ((charsReceived: number) => void) | undefined
    let capturedSignal: AbortSignal | undefined
    let resolveApply: ((result: { content: string } | null) => void) | undefined
    ;(applyChangesToFile as jest.Mock).mockImplementationOnce(
      ({
        onProgress,
        signal,
      }: {
        onProgress?: (charsReceived: number) => void
        signal?: AbortSignal
      }) => {
        capturedOnProgress = onProgress
        capturedSignal = signal
        return new Promise((resolve) => {
          resolveApply = resolve
        })
      },
    )

    try {
      const container = doc.createElement('div')
      const root = createRoot(container as unknown as Element)

      const messages: ChatMessage[] = [
        ...buildConversation(10),
        {
          role: 'user',
          id: 'u-apply',
          content: null,
          promptContent: 'Apply these blocks',
          mentionables: [],
        },
        {
          role: 'assistant',
          id: 'a-apply',
          content: [
            'Intro text',
            '<smtcmp_block filename="note.md">block-one</smtcmp_block>',
            '<smtcmp_block filename="note.md">block-two</smtcmp_block>',
            '<smtcmp_block filename="note.md">block-three</smtcmp_block>',
          ].join('\n'),
        },
      ]

      isStreamPending = false
      activeCancelApplyHandler = null
      lastApplyProgressChars = 0

      act(() => {
        root.render(<Chat />)
      })
      act(() => {
        streamSetChatMessages?.(() => messages)
      })

      const applyBlockOne = applyHandlersByCode.get('block-one')
      expect(applyBlockOne).toBeDefined()

      // Start applying block-one and wait until applyChangesToFile is invoked.
      await act(async () => {
        applyBlockOne?.('block-one', 'note.md')
        await Promise.resolve()
        await Promise.resolve()
      })

      expect(capturedOnProgress).toBeDefined()
      expect(activeCancelApplyHandler).not.toBeNull()

      // Reset all render counts once apply is active.
      resetRenderCounts()

      // Fire 1,000 progress updates within a single animation frame.
      act(() => {
        for (let i = 1; i <= 1000; i++) {
          capturedOnProgress?.(i * 10)
        }
      })

      expect(globalThis.requestAnimationFrame).toHaveBeenCalledTimes(1)
      expect(renderCounts.applyProgressLeafRenders).toBe(0)

      // Flush the animation frame: only the active progress leaf should render once.
      act(() => {
        flushRaf()
      })

      expect(renderCounts.queryProgress).toBe(0)
      expect(renderCounts.chatListDropdown).toBe(0)
      expect(renderCounts.chatUserInput).toBe(0)
      expect(renderCounts.assistantGroups).toBe(0)
      expect(renderCounts.assistantTextRenderers).toBe(0)
      expect(renderCounts.markdownCodeComponents).toBe(0)
      expect(renderCounts.nonApplyingMarkdownCodeComponents).toBe(0)
      expect(renderCounts.applyProgressLeafRenders).toBe(1)
      expect(lastApplyProgressChars).toBe(10000)

      // Queue another progress update, then cancel before the frame fires.
      resetRenderCounts()
      act(() => {
        capturedOnProgress?.(12000)
        activeCancelApplyHandler?.()
      })

      expect(capturedSignal?.aborted).toBe(true)
      expect(globalThis.cancelAnimationFrame).toHaveBeenCalled()
      expect(rafCallbacks.size).toBe(0)

      // Late progress callback after cancellation must be ignored.
      resetRenderCounts()
      act(() => {
        capturedOnProgress?.(15000)
        flushRaf()
      })

      expect(renderCounts.applyProgressLeafRenders).toBe(0)
      expect(renderCounts.queryProgress).toBe(0)

      resolveApply?.(null)
      await act(async () => {
        await Promise.resolve()
      })

      act(() => {
        root.unmount()
      })
    } finally {
      globalThis.requestAnimationFrame = originalRaf
      globalThis.cancelAnimationFrame = originalCancelRaf
    }
  })
})

describe('Regenerate confirmation for earlier assistant turns', () => {
  const mockedConfirmAsync = confirmAsync as jest.MockedFunction<
    typeof confirmAsync
  >

  const makeTurnMessages = () => {
    const u1: ChatUserMessage = {
      role: 'user',
      id: 'u1',
      content: plainTextToEditorState('First question'),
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
      content: plainTextToEditorState('Second question'),
      promptContent: 'Second question',
      mentionables: [],
    }
    const a2: ChatAssistantMessage = {
      role: 'assistant',
      id: 'a2',
      content: 'Second answer',
    }
    return { u1, a1, u2, a2 }
  }

  beforeEach(() => {
    isStreamPending = false
    mockMutate.mockClear()
    mockedConfirmAsync.mockReset()
    mockedConfirmAsync.mockResolvedValue(true)
    regenerateHandlersByFirstMessageId.clear()
  })

  it('regenerates the latest assistant turn immediately without prompting confirmation', async () => {
    const doc = installDomShim()
    const container = doc.createElement('div')
    const root = createRoot(container as unknown as Element)

    const { u1, a1, u2, a2 } = makeTurnMessages()
    const tool2: ChatToolMessage = {
      role: 'tool',
      id: 'tool-2',
      toolCalls: [
        {
          request: { id: 'tc-2', name: 'fs__read', arguments: '{}' },
          response: {
            status: ToolCallResponseStatus.Success,
            data: { type: 'text', text: 'note content' },
          },
        },
      ],
    }

    act(() => {
      root.render(<Chat />)
    })
    act(() => {
      streamSetChatMessages?.(() => [u1, a1, u2, tool2, a2])
    })

    const regenerateLatest = regenerateHandlersByFirstMessageId.get('tool-2')
    expect(regenerateLatest).toBeDefined()

    await act(async () => {
      regenerateLatest?.()
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(mockedConfirmAsync).not.toHaveBeenCalled()
    expect(mockMutate).toHaveBeenCalledTimes(1)
    const submittedMessages = mockMutate.mock.calls[0][0]
      .chatMessages as ChatMessage[]
    expect(submittedMessages.map((m) => m.id)).toEqual(['u1', 'a1', 'u2'])

    act(() => {
      root.unmount()
    })
  })

  it('preserves all messages when confirmation for regenerating an earlier turn is cancelled', async () => {
    const doc = installDomShim()
    const container = doc.createElement('div')
    const root = createRoot(container as unknown as Element)

    const { u1, a1, u2, a2 } = makeTurnMessages()
    mockedConfirmAsync.mockResolvedValueOnce(false)

    act(() => {
      root.render(<Chat />)
    })
    act(() => {
      streamSetChatMessages?.(() => [u1, a1, u2, a2])
    })

    const regenerateEarlier = regenerateHandlersByFirstMessageId.get('a1')
    expect(regenerateEarlier).toBeDefined()

    await act(async () => {
      regenerateEarlier?.()
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(mockedConfirmAsync).toHaveBeenCalledTimes(1)
    expect(mockedConfirmAsync).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        title: expect.any(String),
        message: expect.stringMatching(/later messages/i),
        ctaText: 'Regenerate',
      }),
    )
    expect(mockMutate).not.toHaveBeenCalled()
    expect(container.textContent).toContain('First answer')
    expect(container.textContent).toContain('Second answer')

    act(() => {
      root.unmount()
    })
  })

  it('truncates later turns and resubmits when regenerating an earlier turn is confirmed', async () => {
    const doc = installDomShim()
    const container = doc.createElement('div')
    const root = createRoot(container as unknown as Element)

    const { u1, a1, u2, a2 } = makeTurnMessages()
    mockedConfirmAsync.mockResolvedValueOnce(true)

    act(() => {
      root.render(<Chat />)
    })
    act(() => {
      streamSetChatMessages?.(() => [u1, a1, u2, a2])
    })

    const regenerateEarlier = regenerateHandlersByFirstMessageId.get('a1')
    expect(regenerateEarlier).toBeDefined()

    await act(async () => {
      regenerateEarlier?.()
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(mockedConfirmAsync).toHaveBeenCalledTimes(1)
    expect(mockMutate).toHaveBeenCalledTimes(1)
    const submittedMessages = mockMutate.mock.calls[0][0]
      .chatMessages as ChatMessage[]
    expect(submittedMessages.map((m) => m.id)).toEqual(['u1'])
    expect(container.textContent).not.toContain('Second answer')

    act(() => {
      root.unmount()
    })
  })

  it('prevents duplicate confirmation modals on rapid clicks and resets guard after close', async () => {
    const doc = installDomShim()
    const container = doc.createElement('div')
    const root = createRoot(container as unknown as Element)

    const { u1, a1, u2, a2 } = makeTurnMessages()
    let resolveConfirm: ((value: boolean) => void) | null = null
    mockedConfirmAsync.mockImplementationOnce(
      () =>
        new Promise<boolean>((resolve) => {
          resolveConfirm = resolve
        }),
    )

    act(() => {
      root.render(<Chat />)
    })
    act(() => {
      streamSetChatMessages?.(() => [u1, a1, u2, a2])
    })

    const regenerateEarlier = regenerateHandlersByFirstMessageId.get('a1')
    expect(regenerateEarlier).toBeDefined()

    act(() => {
      regenerateEarlier?.()
      regenerateEarlier?.()
    })

    expect(mockedConfirmAsync).toHaveBeenCalledTimes(1)

    await act(async () => {
      resolveConfirm?.(false)
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(mockMutate).not.toHaveBeenCalled()

    mockedConfirmAsync.mockResolvedValueOnce(true)
    await act(async () => {
      regenerateEarlier?.()
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(mockedConfirmAsync).toHaveBeenCalledTimes(2)
    expect(mockMutate).toHaveBeenCalledTimes(1)

    act(() => {
      root.unmount()
    })
  })

  it('aborts regeneration if the user switches conversations while confirmation is open', async () => {
    const doc = installDomShim()
    const container = doc.createElement('div')
    const root = createRoot(container as unknown as Element)

    const { u1, a1, u2, a2 } = makeTurnMessages()
    let resolveConfirm: ((value: boolean) => void) | null = null
    mockedConfirmAsync.mockImplementationOnce(
      () =>
        new Promise<boolean>((resolve) => {
          resolveConfirm = resolve
        }),
    )

    const otherConversation: ChatMessage[] = [
      {
        role: 'user',
        id: 'other-u1',
        content: plainTextToEditorState('Other chat question'),
        promptContent: 'Other chat question',
        mentionables: [],
      },
      {
        role: 'assistant',
        id: 'other-a1',
        content: 'Other chat answer',
      },
    ]
    mockGetChatMessagesById.mockResolvedValueOnce(otherConversation)

    act(() => {
      root.render(<Chat />)
    })
    act(() => {
      streamSetChatMessages?.(() => [u1, a1, u2, a2])
    })

    const regenerateEarlier = regenerateHandlersByFirstMessageId.get('a1')
    expect(regenerateEarlier).toBeDefined()

    act(() => {
      regenerateEarlier?.()
    })
    expect(mockedConfirmAsync).toHaveBeenCalledTimes(1)

    await act(async () => {
      await chatDropdownOnSelect?.('conv-other')
    })

    await act(async () => {
      resolveConfirm?.(true)
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(mockMutate).not.toHaveBeenCalled()
    expect(container.textContent).toContain('Other chat answer')
    expect(container.textContent).not.toContain('First answer')

    act(() => {
      root.unmount()
    })
  })

  it('aborts regeneration if a new submit starts while confirmation is open', async () => {
    const doc = installDomShim()
    const container = doc.createElement('div')
    const root = createRoot(container as unknown as Element)

    const { u1, a1, u2, a2 } = makeTurnMessages()
    let resolveConfirm: ((value: boolean) => void) | null = null
    mockedConfirmAsync.mockImplementationOnce(
      () =>
        new Promise<boolean>((resolve) => {
          resolveConfirm = resolve
        }),
    )

    act(() => {
      root.render(<Chat />)
    })
    act(() => {
      streamSetChatMessages?.(() => [u1, a1, u2, a2])
    })

    const regenerateEarlier = regenerateHandlersByFirstMessageId.get('a1')
    expect(regenerateEarlier).toBeDefined()

    act(() => {
      regenerateEarlier?.()
    })
    expect(mockedConfirmAsync).toHaveBeenCalledTimes(1)

    isStreamPending = true
    act(() => {
      root.render(<Chat />)
    })

    await act(async () => {
      resolveConfirm?.(true)
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(mockMutate).not.toHaveBeenCalled()
    expect(container.textContent).toContain('Second answer')

    act(() => {
      root.unmount()
    })
  })
})

describe('Stopped response inline Retry and Continue controls', () => {
  beforeEach(() => {
    isStreamPending = false
    mockMutate.mockClear()
    mockGetChatMessagesById.mockReset()
  })

  afterEach(() => {
    jest.restoreAllMocks()
    isStreamPending = false
    mockMutate.mockClear()
    mockGetChatMessagesById.mockReset()
  })

  const findContinueButton = (container: NodeShim) =>
    findNode(
      container,
      (n) =>
        n.tagName === 'BUTTON' &&
        getClassName(n) === 'smtcmp-continue-response-button',
    )

  it('shows Retry when stopped before the first token and re-runs submission with preserved useVaultSearch and composer draft', async () => {
    const doc = installDomShim()
    const container = doc.createElement('div')
    const root = createRoot(container as unknown as Element)

    const compileSpy = jest
      .spyOn(PromptGenerator.prototype, 'compileUserMessage')
      .mockResolvedValue({
        promptContent: 'Recompiled prompt',
      })

    isStreamPending = false
    act(() => {
      root.render(<Chat />)
    })

    // Submit a prompt with useVaultSearch: true so we capture the conversationId
    await act(async () => {
      composerOnSubmit?.(makeEditorState('Explain quantum computing'), true)
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(mockMutate).toHaveBeenCalledTimes(1)
    const firstCall = mockMutate.mock.calls[0][0] as {
      chatMessages: ChatMessage[]
      conversationId: string
    }
    const submittedUserMsg = firstCall.chatMessages[
      firstCall.chatMessages.length - 1
    ] as ChatUserMessage
    expect(submittedUserMsg.role).toBe('user')
    expect(submittedUserMsg.useVaultSearch).toBe(true)

    // User starts typing a draft in the composer while stopped
    const draftState = makeEditorState('Follow-up draft')
    act(() => {
      composerOnChange?.(draftState)
    })

    // Simulate user stopping stream before any assistant token arrived
    act(() => {
      streamOnStreamStopped?.({
        conversationId: firstCall.conversationId,
        lastMessageId: submittedUserMsg.id,
        kind: 'before-response',
      })
    })

    const retryButton = findContinueButton(container)
    expect(retryButton).not.toBeNull()
    expect(retryButton?.textContent).toBe('Retry')

    // Click Retry
    compileSpy.mockClear()
    mockMutate.mockClear()
    await act(async () => {
      if (retryButton) triggerReactClick(retryButton)
      await Promise.resolve()
      await Promise.resolve()
    })

    // Retry button is cleared, prompt is recompiled with preserved useVaultSearch and promptContent: null
    expect(findContinueButton(container)).toBeNull()
    expect(compileSpy).toHaveBeenCalledTimes(1)
    expect(compileSpy.mock.calls[0][0]).toMatchObject({
      useVaultSearch: true,
      message: expect.objectContaining({
        id: submittedUserMsg.id,
        promptContent: null,
      }),
    })
    expect(mockMutate).toHaveBeenCalledTimes(1)

    act(() => {
      root.unmount()
    })
  })

  it('shows Continue when stopped mid-stream and calls submitChatMutation with continueFromPartialAssistant: true', async () => {
    const doc = installDomShim()
    const container = doc.createElement('div')
    const root = createRoot(container as unknown as Element)

    jest
      .spyOn(PromptGenerator.prototype, 'compileUserMessage')
      .mockResolvedValue({
        promptContent: 'Write a list',
      })

    isStreamPending = false
    act(() => {
      root.render(<Chat />)
    })

    await act(async () => {
      composerOnSubmit?.(makeEditorState('Write a list'), false)
      await Promise.resolve()
      await Promise.resolve()
    })

    const firstCall = mockMutate.mock.calls[0][0] as {
      chatMessages: ChatMessage[]
      conversationId: string
    }

    const partialAssistant: ChatAssistantMessage = {
      role: 'assistant',
      id: 'a-partial',
      content: '1. First item\n2. Sec',
    }
    act(() => {
      streamSetChatMessages?.((prev) => [...prev, partialAssistant])
    })

    act(() => {
      streamOnStreamStopped?.({
        conversationId: firstCall.conversationId,
        lastMessageId: partialAssistant.id,
        kind: 'partial-response',
      })
    })

    const continueButton = findContinueButton(container)
    expect(continueButton).not.toBeNull()
    expect(continueButton?.textContent).toBe('Continue')

    mockMutate.mockClear()
    act(() => {
      if (continueButton) triggerReactClick(continueButton)
    })

    expect(findContinueButton(container)).toBeNull()
    expect(mockMutate).toHaveBeenCalledTimes(1)
    expect(mockMutate).toHaveBeenCalledWith({
      chatMessages: expect.arrayContaining([
        expect.objectContaining({ id: partialAssistant.id }),
      ]),
      conversationId: firstCall.conversationId,
      continueFromPartialAssistant: true,
    })

    act(() => {
      root.unmount()
    })
  })

  it('clears the stopped recovery control on conversation switch, new message submission, or inline error', async () => {
    const doc = installDomShim()
    const container = doc.createElement('div')
    const root = createRoot(container as unknown as Element)

    jest
      .spyOn(PromptGenerator.prototype, 'compileUserMessage')
      .mockResolvedValue({
        promptContent: 'Hello',
      })

    isStreamPending = false
    act(() => {
      root.render(<Chat />)
    })

    await act(async () => {
      composerOnSubmit?.(makeEditorState('Hello'), false)
      await Promise.resolve()
      await Promise.resolve()
    })

    const firstCall = mockMutate.mock.calls[0][0] as {
      chatMessages: ChatMessage[]
      conversationId: string
    }
    const userMsg = firstCall.chatMessages[0]

    // Stop before response -> Retry shown
    act(() => {
      streamOnStreamStopped?.({
        conversationId: firstCall.conversationId,
        lastMessageId: userMsg.id,
        kind: 'before-response',
      })
    })
    expect(findContinueButton(container)?.textContent).toBe('Retry')

    // Inline error hides/clears Retry
    act(() => {
      streamOnStreamError?.(
        { retryable: true, message: 'Network error' },
        firstCall,
      )
    })
    expect(findContinueButton(container)).toBeNull()

    // Submitting a new message clears any stopped state
    await act(async () => {
      composerOnSubmit?.(makeEditorState('Second prompt'), false)
      await Promise.resolve()
      await Promise.resolve()
    })
    const secondCall = mockMutate.mock.calls[1][0] as {
      chatMessages: ChatMessage[]
      conversationId: string
    }
    const secondUserMsg =
      secondCall.chatMessages[secondCall.chatMessages.length - 1]

    act(() => {
      streamOnStreamStopped?.({
        conversationId: secondCall.conversationId,
        lastMessageId: secondUserMsg.id,
        kind: 'before-response',
      })
    })
    expect(findContinueButton(container)?.textContent).toBe('Retry')

    // Switching conversations clears Retry
    mockGetChatMessagesById.mockResolvedValue([
      {
        role: 'user',
        id: 'other-u1',
        content: makeEditorState('Other chat'),
        promptContent: 'Other chat',
        mentionables: [],
      },
    ])
    await act(async () => {
      await chatDropdownOnSelect?.('conv-other')
    })
    expect(findContinueButton(container)).toBeNull()

    act(() => {
      root.unmount()
    })
  })

  it('does not duplicate buttons when the last request message is a finished or aborted tool message', async () => {
    const doc = installDomShim()
    const container = doc.createElement('div')
    const root = createRoot(container as unknown as Element)

    jest
      .spyOn(PromptGenerator.prototype, 'compileUserMessage')
      .mockResolvedValue({
        promptContent: 'Run tool',
      })

    isStreamPending = false
    act(() => {
      root.render(<Chat />)
    })

    await act(async () => {
      composerOnSubmit?.(makeEditorState('Run tool'), false)
      await Promise.resolve()
      await Promise.resolve()
    })

    const abortedToolMsg: ChatToolMessage = {
      role: 'tool',
      id: 'tool-1',
      toolCalls: [
        {
          request: { id: 'tc-1', name: 'read_file' },
          response: { status: ToolCallResponseStatus.Aborted },
        },
      ],
    }

    act(() => {
      streamSetChatMessages?.((prev) => [...prev, abortedToolMsg])
    })

    // Even if an earlier interruptedTurn existed, tool Continue Response takes precedence without duplication
    const buttons: NodeShim[] = []
    const collectButtons = (node: NodeShim) => {
      if (
        node.tagName === 'BUTTON' &&
        getClassName(node) === 'smtcmp-continue-response-button'
      ) {
        buttons.push(node)
      }
      for (const child of node.childNodes) collectButtons(child)
    }
    collectButtons(container)

    expect(buttons).toHaveLength(1)
    expect(buttons[0].textContent).toBe('Continue Response')

    act(() => {
      root.unmount()
    })
  })
})

describe('Chat history windowing, upward loading, and provider/memo isolation', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    resetRenderCounts()
    isStreamPending = false
  })

  it('mounts only the initial tail window, one Tooltip.Provider, and zero MentionableContentPreview instances for a 100-turn conversation', async () => {
    const doc = installDomShim()
    const container = doc.createElement('div')
    const root = createRoot(container as unknown as Element)

    const longConversation = buildConversation(100)
    mockGetChatMessagesById.mockResolvedValueOnce(longConversation)

    act(() => {
      root.render(<Chat />)
    })

    resetRenderCounts()
    await act(async () => {
      await chatDropdownOnSelect?.('conv-100')
    })

    const expectedTurns = INITIAL_VISIBLE_MESSAGE_GROUPS / 2
    expect(renderCounts.assistantGroups).toBe(expectedTurns)
    expect(renderCounts.assistantTextRenderers).toBe(expectedTurns)
    expect(renderCounts.userMessageItems).toBe(0)
    expect(renderCounts.tooltipProviders).toBe(1)

    const loadOlderBtn = findNode(
      container,
      (node) =>
        node.tagName === 'BUTTON' &&
        getClassName(node).includes('smtcmp-chat-load-older-btn'),
    )
    expect(loadOlderBtn).not.toBeNull()
    expect(loadOlderBtn?.textContent).toBe('Load earlier messages')

    // Latest turn is rendered; earliest turn is not mounted yet
    expect(container.textContent).toContain('active-turn-99-chunk-0')
    expect(container.textContent).not.toContain('historical-turn-0')

    act(() => {
      root.unmount()
    })
  })

  it('prepends older messages on click, preserves CompactionDivider labels and edit-mode dimming, and resets window on conversation switch', async () => {
    const doc = installDomShim()
    const container = doc.createElement('div')
    const root = createRoot(container as unknown as Element)

    const longConversation = buildConversation(60)
    // Add a manual compaction marker on an older turn (turn 35, index 71 in flat messages)
    const olderAssistant = longConversation[71] as ChatAssistantMessage
    longConversation[71] = {
      ...olderAssistant,
      clientCompaction: {
        summary: 'Summary of turns 0-35',
        mode: 'manual',
      },
    }
    mockGetChatMessagesById.mockResolvedValue(longConversation)

    const chatRef = createRef<ChatRef>()
    act(() => {
      root.render(<Chat ref={chatRef} />)
    })

    await act(async () => {
      await chatDropdownOnSelect?.('conv-60')
    })

    // Turn 35 is initially outside the trailing 40 groups (turns 40..59)
    expect(container.textContent).not.toContain('Conversation compacted')

    // Click Edit on the first currently visible user message (turn 40)
    const editButtons: NodeShim[] = []
    const collectEditButtons = (node: NodeShim) => {
      if (
        node.tagName === 'BUTTON' &&
        node.attributes.get('aria-label') === 'Edit message'
      ) {
        editButtons.push(node)
      }
      for (const child of node.childNodes) collectEditButtons(child)
    }
    collectEditButtons(container)
    expect(editButtons.length).toBe(INITIAL_VISIBLE_MESSAGE_GROUPS / 2)

    act(() => {
      triggerReactClick(editButtons[0])
    })

    const countDimmedNodes = () => {
      let count = 0
      const walk = (node: NodeShim) => {
        if (getClassName(node).includes('smtcmp-chat-message-dimmed')) {
          count++
        }
        for (const child of node.childNodes) walk(child)
      }
      walk(container)
      return count
    }
    // Editing turn 40's user message dims all 39 later groups in the 40-group tail
    expect(countDimmedNodes()).toBe(INITIAL_VISIBLE_MESSAGE_GROUPS - 1)

    // Load earlier messages (prepends 40 older groups, including turn 35)
    const loadOlderBtn = findNode(
      container,
      (node) =>
        node.tagName === 'BUTTON' &&
        getClassName(node).includes('smtcmp-chat-load-older-btn'),
    )
    expect(loadOlderBtn).not.toBeNull()
    if (!loadOlderBtn) throw new Error('Expected load older button')

    act(() => {
      triggerReactClick(loadOlderBtn)
    })

    // Older compaction divider is now visible and dimming still applies ONLY to groups after turn 40
    expect(container.textContent).toContain('Conversation compacted')
    expect(countDimmedNodes()).toBe(INITIAL_VISIBLE_MESSAGE_GROUPS - 1)
    expect(
      container.textContent.includes(
        `historical-turn-${60 - (INITIAL_VISIBLE_MESSAGE_GROUPS + OLDER_MESSAGE_GROUPS_BATCH_SIZE) / 2}`,
      ),
    ).toBe(true)

    // Starting a new chat and loading another long conversation resets the window
    act(() => {
      chatRef.current?.openNewChat()
    })
    resetRenderCounts()
    await act(async () => {
      await chatDropdownOnSelect?.('conv-60-again')
    })

    expect(renderCounts.assistantGroups).toBe(
      INITIAL_VISIBLE_MESSAGE_GROUPS / 2,
    )
    expect(container.textContent).not.toContain('Conversation compacted')

    act(() => {
      root.unmount()
    })
  })

  it('causes zero historical AssistantToolMessageGroupItem re-renders when submitChatMutation.isPending flips false -> true -> false', async () => {
    const doc = installDomShim()
    const container = doc.createElement('div')
    const root = createRoot(container as unknown as Element)

    const conversation = buildConversation(30)
    activeAssistantId = 'assistant-29'
    isStreamPending = false

    act(() => {
      root.render(<Chat />)
    })

    act(() => {
      streamSetChatMessages?.(() => conversation)
    })

    resetRenderCounts()

    // Flip pending false -> true (stream start)
    isStreamPending = true
    act(() => {
      streamSetChatMessages?.((prev) => prev.slice())
    })
    expect(renderCounts.historicalAssistantGroups).toBe(0)
    expect(renderCounts.historicalAssistantTextRenderers).toBe(0)

    // Flip pending true -> false (stream end)
    isStreamPending = false
    act(() => {
      streamSetChatMessages?.((prev) => prev.slice())
    })
    expect(renderCounts.historicalAssistantGroups).toBe(0)
    expect(renderCounts.historicalAssistantTextRenderers).toBe(0)

    act(() => {
      root.unmount()
    })
  })

  it('preserves the existing visible range and active inline editor when new groups are appended to a windowed conversation', async () => {
    const doc = installDomShim()
    const container = doc.createElement('div')
    const root = createRoot(container as unknown as Element)

    const longConversation = buildConversation(60)
    mockGetChatMessagesById.mockResolvedValueOnce(longConversation)

    act(() => {
      root.render(<Chat />)
    })

    await act(async () => {
      await chatDropdownOnSelect?.('conv-60-append')
    })

    // Initially displays the trailing 40 groups: turns 40..59
    expect(container.textContent).toContain('historical-turn-40')
    expect(container.textContent).not.toContain('historical-turn-39')

    // Start editing the leading visible user message (user-40, group index 80)
    const editButtons: NodeShim[] = []
    const collectEditButtons = (node: NodeShim) => {
      if (
        node.tagName === 'BUTTON' &&
        node.attributes.get('aria-label') === 'Edit message'
      ) {
        editButtons.push(node)
      }
      for (const child of node.childNodes) collectEditButtons(child)
    }
    collectEditButtons(container)
    expect(editButtons.length).toBe(INITIAL_VISIBLE_MESSAGE_GROUPS / 2)

    act(() => {
      triggerReactClick(editButtons[0])
    })

    const initialEditorNode = findNode(container, (node) =>
      getClassName(node).includes('smtcmp-user-message-edit'),
    )
    expect(initialEditorNode).not.toBeNull()

    // Enter an in-progress edit in the inline editor
    act(() => {
      inlineEditorOnChange?.(makeEditorState('Edited turn 40 draft'))
    })

    const countDimmedNodes = () => {
      let count = 0
      const walk = (node: NodeShim) => {
        if (getClassName(node).includes('smtcmp-chat-message-dimmed')) {
          count++
        }
        for (const child of node.childNodes) walk(child)
      }
      walk(container)
      return count
    }
    expect(countDimmedNodes()).toBe(INITIAL_VISIBLE_MESSAGE_GROUPS - 1)

    // Append 4 new groups at the end (e.g. live voice transcript entries arriving while reading/editing)
    const appendedMessages: ChatMessage[] = [
      {
        role: 'user',
        id: 'voice-user-60',
        content: makeEditorState('Voice transcript 60'),
        promptContent: 'Voice transcript 60',
        mentionables: [],
      },
      {
        role: 'assistant',
        id: 'voice-assistant-60',
        content: 'voice-reply-60',
        liveVoice: true,
      },
      {
        role: 'user',
        id: 'voice-user-61',
        content: makeEditorState('Voice transcript 61'),
        promptContent: 'Voice transcript 61',
        mentionables: [],
      },
      {
        role: 'assistant',
        id: 'voice-assistant-61',
        content: 'voice-reply-61',
        liveVoice: true,
      },
    ]

    act(() => {
      streamSetChatMessages?.((prev) => [...prev, ...appendedMessages])
    })

    // Existing visible range is preserved (turn 40 was NOT evicted) and new groups are rendered
    expect(container.textContent).toContain('historical-turn-40')
    expect(container.textContent).not.toContain('historical-turn-39')
    expect(container.textContent).toContain('voice-reply-60')
    expect(container.textContent).toContain('voice-reply-61')

    // The active inline editor remains the exact same mounted DOM node (not unmounted/remounted)
    const editorNodeAfterAppend = findNode(container, (node) =>
      getClassName(node).includes('smtcmp-user-message-edit'),
    )
    expect(editorNodeAfterAppend).toBe(initialEditorNode)

    // All groups after user-40 (including the 4 newly appended groups) are dimmed
    expect(countDimmedNodes()).toBe(INITIAL_VISIBLE_MESSAGE_GROUPS - 1 + 4)

    // Older history is still accessible via "Load earlier messages" without unmounting the editor
    const loadOlderBtn = findNode(
      container,
      (node) =>
        node.tagName === 'BUTTON' &&
        getClassName(node).includes('smtcmp-chat-load-older-btn'),
    )
    expect(loadOlderBtn).not.toBeNull()
    if (!loadOlderBtn) throw new Error('Expected load older button')

    act(() => {
      triggerReactClick(loadOlderBtn)
    })

    expect(container.textContent).toContain('historical-turn-39')
    expect(
      findNode(container, (node) =>
        getClassName(node).includes('smtcmp-user-message-edit'),
      ),
    ).toBe(initialEditorNode)
    expect(countDimmedNodes()).toBe(INITIAL_VISIBLE_MESSAGE_GROUPS - 1 + 4)

    // Saving the preserved edit submits the edited draft for user-40
    const compileSpy = jest
      .spyOn(PromptGenerator.prototype, 'compileUserMessage')
      .mockResolvedValue({
        promptContent: 'Edited turn 40 draft',
        similaritySearchResults: undefined,
      })
    const compileFallbackSpy = jest
      .spyOn(PromptGenerator.prototype, 'compileUserMessagePrompt')
      .mockResolvedValue({
        promptContent: 'compiled',
        shouldUseRAG: false,
        similaritySearchResults: undefined,
      })

    const saveBtn = findNode(
      container,
      (node) =>
        node.tagName === 'BUTTON' &&
        getClassName(node).includes('smtcmp-user-message-edit-save'),
    )
    expect(saveBtn).not.toBeNull()
    if (!saveBtn) throw new Error('Expected save button')

    await act(async () => {
      triggerReactClick(saveBtn)
      await Promise.resolve()
    })

    expect(mockMutate).toHaveBeenCalledTimes(1)
    const submittedMessages = (
      mockMutate.mock.calls[0][0] as { chatMessages: ChatMessage[] }
    ).chatMessages
    const lastSubmitted = submittedMessages[
      submittedMessages.length - 1
    ] as ChatUserMessage
    expect(lastSubmitted.role).toBe('user')
    expect(lastSubmitted.id).toBe('user-40')
    expect(lastSubmitted.promptContent).toBe('Edited turn 40 draft')
    // Earlier history up to user-40 is still intact in model input (81 messages: turns 0..39 + edited user-40)
    expect(submittedMessages).toHaveLength(81)

    compileSpy.mockRestore()
    compileFallbackSpy.mockRestore()

    act(() => {
      root.unmount()
    })
  })
})
