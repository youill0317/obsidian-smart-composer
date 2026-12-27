import { Notice } from 'obsidian'
import type React from 'react'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'

import { ChatConversationMetadata } from '../../database/json/chat/types'

import {
  BODY_SEARCH_DEBOUNCE_MS,
  ChatListDropdown,
  ChatListItem,
  TitleInput,
  computeRangeSelection,
  filterChatList,
  finishConversationRename,
  formatChatTimestamp,
  getClampedIndexAfterDelete,
  getNextFocusedIndexAfterKey,
  handleTitleInputKeyDown,
} from './ChatListDropdown'

let mockPencilRenderCount = 0

jest.mock('lucide-react', () => {
  const react = jest.requireActual<typeof import('react')>('react')
  const actual =
    jest.requireActual<
      Record<string, React.ComponentType<Record<string, unknown>>>
    >('lucide-react')
  const ActualPencil = actual.Pencil
  return {
    ...actual,
    Pencil: (props: Record<string, unknown>) => {
      mockPencilRenderCount += 1
      return react.createElement(ActualPencil, props)
    },
  }
})

type MockPopoverRootProps = {
  open?: boolean
  onOpenChange?: (open: boolean) => void
  children?: React.ReactNode
}

type MockPopoverContentProps = {
  children?: React.ReactNode
  onKeyDown?: (e: React.KeyboardEvent) => void
  onEscapeKeyDown?: (e: { preventDefault: () => void }) => void
  onOpenAutoFocus?: (e: { preventDefault: () => void }) => void
}

let lastPopoverRootProps: MockPopoverRootProps | null = null
let lastPopoverContentProps: MockPopoverContentProps | null = null

jest.mock('@radix-ui/react-popover', () => ({
  Root: (props: MockPopoverRootProps) => {
    lastPopoverRootProps = props
    return <div>{props.children}</div>
  },
  Trigger: ({ children }: { children?: React.ReactNode }) => (
    <div>{children}</div>
  ),
  Portal: ({ children }: { children?: React.ReactNode }) => (
    <div>{children}</div>
  ),
  Content: (props: MockPopoverContentProps) => {
    lastPopoverContentProps = props
    return <div>{props.children}</div>
  },
}))

const sampleChats: ChatConversationMetadata[] = [
  { id: 'chat-1', title: 'First conversation', updatedAt: 1, schemaVersion: 1 },
  {
    id: 'chat-2',
    title: 'Second conversation',
    updatedAt: 2,
    schemaVersion: 1,
  },
  { id: 'chat-3', title: 'Third conversation', updatedAt: 3, schemaVersion: 1 },
]

describe('ChatListDropdown accessibility', () => {
  beforeEach(() => {
    lastPopoverRootProps = null
    lastPopoverContentProps = null
    mockPencilRenderCount = 0
  })

  it('renders semantic list markup, accessible button names, hidden icons, and aria-current', () => {
    const html = renderToStaticMarkup(
      <ChatListDropdown
        chatList={sampleChats}
        currentConversationId="chat-2"
        onSelect={jest.fn()}
        onDelete={jest.fn()}
        onUpdateTitle={jest.fn()}
      >
        <span>History</span>
      </ChatListDropdown>,
    )

    expect(html).toContain('<ul aria-label="Conversations">')
    expect(html).toContain('aria-label="Chat History"')
    expect(html).toContain(
      '<button type="button" class="smtcmp-chat-list-dropdown-item-title">First conversation</button>',
    )
    expect(html).toContain(
      '<button type="button" class="smtcmp-chat-list-dropdown-item-title" aria-current="true">Second conversation</button>',
    )
    expect(html).toContain(
      '<button type="button" class="smtcmp-chat-list-dropdown-item-title">Third conversation</button>',
    )
    expect(html).toContain('aria-label="Rename First conversation"')
    expect(html).toContain('aria-label="Delete First conversation"')
    expect(html).toContain('aria-label="Rename Second conversation"')
    expect(html).toContain('aria-label="Delete Second conversation"')
    expect(html).toContain('aria-hidden="true"')
  })

  it('renders a focusable empty-state item when chatList is empty', () => {
    const html = renderToStaticMarkup(
      <ChatListDropdown
        chatList={[]}
        currentConversationId=""
        onSelect={jest.fn()}
        onDelete={jest.fn()}
        onUpdateTitle={jest.fn()}
      >
        <span>History</span>
      </ChatListDropdown>,
    )

    expect(html).toContain(
      '<li tabindex="-1" class="smtcmp-chat-list-dropdown-empty">No conversations</li>',
    )
  })

  it('renders TitleInput with an accessible label and without autoFocus', () => {
    const html = renderToStaticMarkup(
      <TitleInput
        title="Rename me"
        onSubmit={jest.fn()}
        onCancel={jest.fn()}
      />,
    )

    expect(html).toContain('aria-label="Conversation title"')
    expect(html).toContain('value="Rename me"')
    expect(html.toLowerCase()).not.toContain('autofocus')
  })

  it('renders TitleInput inside ChatListItem when editing and preserves action buttons', () => {
    const html = renderToStaticMarkup(
      <ChatListItem
        id="chat-1"
        index={0}
        title="Editable chat"
        isCurrent={false}
        isFocused={true}
        isEditing={true}
        onMouseEnter={jest.fn()}
        onFocus={jest.fn()}
        onSelect={jest.fn()}
        onDelete={jest.fn()}
        onStartEdit={jest.fn()}
        onFinishEdit={jest.fn()}
        onCancelEdit={jest.fn()}
      />,
    )

    expect(html).toContain('aria-label="Conversation title"')
    expect(html).toContain('aria-label="Rename Editable chat"')
    expect(html).toContain('aria-label="Delete Editable chat"')
  })

  it('does not throw or call onSelect when pressing Enter or arrows on an empty list', () => {
    const onSelect = jest.fn()
    renderToStaticMarkup(
      <ChatListDropdown
        chatList={[]}
        currentConversationId=""
        onSelect={onSelect}
        onDelete={jest.fn()}
        onUpdateTitle={jest.fn()}
      >
        <span>History</span>
      </ChatListDropdown>,
    )

    expect(lastPopoverContentProps?.onKeyDown).toBeDefined()

    for (const key of ['Enter', 'ArrowDown', 'ArrowUp']) {
      const preventDefault = jest.fn()
      expect(() =>
        lastPopoverContentProps?.onKeyDown?.({
          key,
          preventDefault,
          target: null,
        } as unknown as React.KeyboardEvent),
      ).not.toThrow()
    }
    expect(onSelect).not.toHaveBeenCalled()
  })

  it('does not hijack Enter when focus is inside a row button', () => {
    const onSelect = jest.fn()
    renderToStaticMarkup(
      <ChatListDropdown
        chatList={sampleChats}
        currentConversationId="chat-1"
        onSelect={onSelect}
        onDelete={jest.fn()}
        onUpdateTitle={jest.fn()}
      >
        <span>History</span>
      </ChatListDropdown>,
    )

    const preventDefault = jest.fn()
    lastPopoverContentProps?.onKeyDown?.({
      key: 'Enter',
      preventDefault,
      target: {
        closest: (selector: string) =>
          selector.includes('button') ? {} : null,
      },
    } as unknown as React.KeyboardEvent)

    expect(onSelect).not.toHaveBeenCalled()
    expect(preventDefault).not.toHaveBeenCalled()
  })

  it('prevents default on ArrowDown and ArrowUp for non-empty lists', () => {
    renderToStaticMarkup(
      <ChatListDropdown
        chatList={sampleChats}
        currentConversationId="chat-1"
        onSelect={jest.fn()}
        onDelete={jest.fn()}
        onUpdateTitle={jest.fn()}
      >
        <span>History</span>
      </ChatListDropdown>,
    )

    const preventDefault = jest.fn()
    lastPopoverContentProps?.onKeyDown?.({
      key: 'ArrowDown',
      preventDefault,
      target: null,
    } as unknown as React.KeyboardEvent)

    expect(preventDefault).toHaveBeenCalledTimes(1)
  })

  it('computes bounded arrow-key focus indices and clamped post-delete indices', () => {
    expect(getNextFocusedIndexAfterKey('ArrowDown', 0, 3)).toBe(1)
    expect(getNextFocusedIndexAfterKey('ArrowDown', 2, 3)).toBe(2)
    expect(getNextFocusedIndexAfterKey('ArrowUp', 2, 3)).toBe(1)
    expect(getNextFocusedIndexAfterKey('ArrowUp', 0, 3)).toBe(0)
    expect(getNextFocusedIndexAfterKey('ArrowDown', 0, 0)).toBeNull()
    expect(getNextFocusedIndexAfterKey('Enter', 0, 3)).toBeNull()

    expect(getClampedIndexAfterDelete(0, 2)).toBe(0)
    expect(getClampedIndexAfterDelete(2, 2)).toBe(1)
    expect(getClampedIndexAfterDelete(0, 0)).toBe(0)
  })

  it('cancels TitleInput on Escape and submits on Enter without bubbling', () => {
    const onSubmit = jest.fn().mockResolvedValue(undefined)
    const onCancel = jest.fn()

    const escapeEvent = {
      key: 'Escape',
      preventDefault: jest.fn(),
      stopPropagation: jest.fn(),
    }
    handleTitleInputKeyDown(escapeEvent, 'Draft title', onSubmit, onCancel)
    expect(escapeEvent.preventDefault).toHaveBeenCalledTimes(1)
    expect(escapeEvent.stopPropagation).toHaveBeenCalledTimes(1)
    expect(onCancel).toHaveBeenCalledTimes(1)
    expect(onSubmit).not.toHaveBeenCalled()

    const enterEvent = {
      key: 'Enter',
      preventDefault: jest.fn(),
      stopPropagation: jest.fn(),
    }
    handleTitleInputKeyDown(enterEvent, 'Updated title', onSubmit, onCancel)
    expect(enterEvent.preventDefault).toHaveBeenCalledTimes(1)
    expect(enterEvent.stopPropagation).toHaveBeenCalledTimes(1)
    expect(onSubmit).toHaveBeenCalledWith('Updated title')
  })

  it('renders search input, filter tabs, timestamps, and pin/archive controls', () => {
    const html = renderToStaticMarkup(
      <ChatListDropdown
        chatList={[
          {
            id: 'chat-1',
            title: 'Pinned research',
            updatedAt: Date.UTC(2026, 5, 15, 10, 30),
            schemaVersion: 1,
            pinned: true,
          },
        ]}
        currentConversationId="chat-1"
        onSelect={jest.fn()}
        onDelete={jest.fn()}
        onUpdateTitle={jest.fn()}
        onTogglePin={jest.fn()}
        onToggleArchive={jest.fn()}
      >
        <span>History</span>
      </ChatListDropdown>,
    )

    expect(html).toContain('aria-label="Search conversations"')
    expect(html).toContain('role="tablist"')
    expect(html).toContain('smtcmp-chat-list-dropdown-item-timestamp')
    expect(html).toContain('aria-label="Unpin Pinned research"')
    expect(html).toContain('aria-label="Archive Pinned research"')
  })

  it('selects the focused conversation when pressing Enter in the search input', () => {
    const onSelect = jest.fn().mockResolvedValue(undefined)
    renderToStaticMarkup(
      <ChatListDropdown
        chatList={sampleChats}
        currentConversationId="chat-1"
        onSelect={onSelect}
        onDelete={jest.fn()}
        onUpdateTitle={jest.fn()}
      >
        <span>History</span>
      </ChatListDropdown>,
    )

    const preventDefault = jest.fn()
    lastPopoverContentProps?.onKeyDown?.({
      key: 'Enter',
      preventDefault,
      target: {
        closest: (selector: string) =>
          selector.includes('.smtcmp-chat-list-dropdown-search-input')
            ? {}
            : null,
      },
    } as unknown as React.KeyboardEvent)

    expect(preventDefault).toHaveBeenCalledTimes(1)
    expect(onSelect).toHaveBeenCalledWith('chat-1')
  })

  it('filters chats by search query and active tab', () => {
    const chats: ChatConversationMetadata[] = [
      { id: '1', title: 'Alpha notes', updatedAt: 100, schemaVersion: 1 },
      {
        id: '2',
        title: 'Beta roadmap',
        updatedAt: 200,
        schemaVersion: 1,
        pinned: true,
      },
      {
        id: '3',
        title: 'Old beta draft',
        updatedAt: 50,
        schemaVersion: 1,
        archived: true,
      },
    ]

    expect(
      filterChatList(chats, { query: '', tab: 'all' }).map((c) => c.id),
    ).toEqual(['1', '2'])
    expect(
      filterChatList(chats, { query: 'BETA', tab: 'all' }).map((c) => c.id),
    ).toEqual(['2'])
    expect(
      filterChatList(chats, { query: '', tab: 'pinned' }).map((c) => c.id),
    ).toEqual(['2'])
    expect(
      filterChatList(chats, { query: 'beta', tab: 'archived' }).map(
        (c) => c.id,
      ),
    ).toEqual(['3'])
  })

  it('formats timestamps for recent, same-day, same-year, and older dates', () => {
    const now = new Date(2026, 11, 25, 14, 30, 0).getTime()
    expect(formatChatTimestamp(now - 10_000, now)).toBe('Just now')
    expect(
      formatChatTimestamp(new Date(2026, 11, 25, 9, 5, 0).getTime(), now),
    ).toBe('09:05')
    expect(
      formatChatTimestamp(new Date(2026, 5, 10, 12, 0, 0).getTime(), now),
    ).toBe('Jun 10')
    expect(
      formatChatTimestamp(new Date(2025, 0, 3, 12, 0, 0).getTime(), now),
    ).toBe('Jan 3, 2025')
  })

  it('trims whitespace on Enter and rejects blank titles with a Notice', () => {
    const noticeMock = Notice as unknown as jest.Mock
    noticeMock.mockClear()

    const onSubmit = jest.fn().mockResolvedValue(undefined)
    const onCancel = jest.fn()

    const enterTrimEvent = {
      key: 'Enter',
      preventDefault: jest.fn(),
      stopPropagation: jest.fn(),
    }
    expect(
      handleTitleInputKeyDown(
        enterTrimEvent,
        '  Trimmed title  ',
        onSubmit,
        onCancel,
      ),
    ).toBe('submitted')
    expect(onSubmit).toHaveBeenCalledWith('Trimmed title')

    onSubmit.mockClear()
    const enterBlankEvent = {
      key: 'Enter',
      preventDefault: jest.fn(),
      stopPropagation: jest.fn(),
    }
    expect(
      handleTitleInputKeyDown(enterBlankEvent, '   ', onSubmit, onCancel),
    ).toBe('invalid')
    expect(onSubmit).not.toHaveBeenCalled()
    expect(noticeMock).toHaveBeenCalledWith(
      'Conversation title cannot be empty',
    )
  })

  it('handles finishConversationRename validation and error recovery cleanly', async () => {
    const noticeMock = Notice as unknown as jest.Mock
    noticeMock.mockClear()
    const consoleErrorSpy = jest
      .spyOn(console, 'error')
      .mockImplementation(() => {})

    try {
      const onUpdateTitle = jest.fn().mockResolvedValue(undefined)
      const onCloseEdit = jest.fn()

      const blankResult = await finishConversationRename({
        title: '   ',
        onUpdateTitle,
        onCloseEdit,
      })
      expect(blankResult).toBe(false)
      expect(onUpdateTitle).not.toHaveBeenCalled()
      expect(onCloseEdit).not.toHaveBeenCalled()
      expect(noticeMock).toHaveBeenCalledWith(
        'Conversation title cannot be empty',
      )

      noticeMock.mockClear()
      const successResult = await finishConversationRename({
        title: '  Renamed chat  ',
        onUpdateTitle,
        onCloseEdit,
      })
      expect(successResult).toBe(true)
      expect(onUpdateTitle).toHaveBeenCalledWith('Renamed chat')
      expect(onCloseEdit).toHaveBeenCalledTimes(1)

      onCloseEdit.mockClear()
      const failingUpdate = jest
        .fn()
        .mockRejectedValue(new Error('Disk write failed'))
      const errorResult = await finishConversationRename({
        title: 'Another title',
        onUpdateTitle: failingUpdate,
        onCloseEdit,
      })
      expect(errorResult).toBe(false)
      expect(onCloseEdit).toHaveBeenCalledTimes(1)
      expect(noticeMock).toHaveBeenCalledWith('Failed to rename conversation')
    } finally {
      consoleErrorSpy.mockRestore()
    }
  })
})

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
  value = ''
  _listeners: Record<string, ((...args: unknown[]) => void)[]> = {}
  _text = ''
  focused = false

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
    if (k === 'class') this.className = String(v)
  }

  setAttributeNS(_ns: string | null, k: string, v: string) {
    this.setAttribute(k, v)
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

  focus() {
    this.focused = true
    if (this.ownerDocument) {
      this.ownerDocument.activeElement = this
    }
  }

  scrollIntoView() {}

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
    const node = new NodeShim(3, '#text')
    node.ownerDocument = this
    node.nodeValue = text
    return node
  }

  createComment(text: string) {
    const node = new NodeShim(8, '#comment')
    node.ownerDocument = this
    node.nodeValue = text
    return node
  }
}

class HTMLIFrameElementShim extends NodeShim {}

function findNodes(
  root: NodeShim,
  predicate: (node: NodeShim) => boolean,
  results: NodeShim[] = [],
): NodeShim[] {
  if (predicate(root)) {
    results.push(root)
  }
  for (const child of root.childNodes) {
    findNodes(child, predicate, results)
  }
  return results
}

function installDomShim() {
  const prevWindow = (globalThis as Record<string, unknown>).window
  const prevDocument = (globalThis as Record<string, unknown>).document
  const prevHTMLElement = (globalThis as Record<string, unknown>).HTMLElement
  const prevElement = (globalThis as Record<string, unknown>).Element
  const prevNode = (globalThis as Record<string, unknown>).Node
  const prevHTMLIFrameElement = (globalThis as Record<string, unknown>)
    .HTMLIFrameElement
  const prevActEnv = (globalThis as Record<string, unknown>)
    .IS_REACT_ACT_ENVIRONMENT

  const doc = new DocumentShim()
  Object.assign(globalThis, {
    window: globalThis,
    document: doc,
    HTMLElement: NodeShim,
    Element: NodeShim,
    Node: NodeShim,
    HTMLIFrameElement: HTMLIFrameElementShim,
    IS_REACT_ACT_ENVIRONMENT: true,
  })

  return {
    doc,
    restore: () => {
      Object.assign(globalThis, {
        window: prevWindow,
        document: prevDocument,
        HTMLElement: prevHTMLElement,
        Element: prevElement,
        Node: prevNode,
        HTMLIFrameElement: prevHTMLIFrameElement,
        IS_REACT_ACT_ENVIRONMENT: prevActEnv,
      })
    },
  }
}

describe('ChatListDropdown memoization and handler stability', () => {
  beforeEach(() => {
    lastPopoverRootProps = null
    lastPopoverContentProps = null
    mockPencilRenderCount = 0
  })

  it('wraps ChatListItem in React.memo', () => {
    expect((ChatListItem as unknown as { $$typeof?: symbol }).$$typeof).toBe(
      Symbol.for('react.memo'),
    )
  })

  it('re-renders only the two rows whose focus changes and avoids titleButtonRefs churn', () => {
    const { doc, restore } = installDomShim()
    const container = doc.createElement('div')
    doc.body.appendChild(container)
    const root = createRoot(container as unknown as Element)

    const chats: ChatConversationMetadata[] = Array.from(
      { length: 20 },
      (_, i) => ({
        id: `chat-${i}`,
        title: `Conversation ${i}`,
        updatedAt: Date.UTC(2026, 5, 1, 12, i),
        schemaVersion: 1,
      }),
    )

    const onSelect = jest.fn().mockResolvedValue(undefined)
    const onDelete = jest.fn().mockResolvedValue(true)
    const onUpdateTitle = jest.fn().mockResolvedValue(undefined)
    const onTogglePin = jest.fn().mockResolvedValue(undefined)
    const onToggleArchive = jest.fn().mockResolvedValue(undefined)

    const mapSetSpy = jest.spyOn(Map.prototype, 'set')
    const mapDeleteSpy = jest.spyOn(Map.prototype, 'delete')

    try {
      act(() => {
        root.render(
          <ChatListDropdown
            chatList={chats}
            currentConversationId="chat-0"
            onSelect={onSelect}
            onDelete={onDelete}
            onUpdateTitle={onUpdateTitle}
            onTogglePin={onTogglePin}
            onToggleArchive={onToggleArchive}
          >
            <span>History</span>
          </ChatListDropdown>,
        )
      })

      expect(mockPencilRenderCount).toBe(chats.length)

      // Open the dropdown so focus moves operate on an open popover
      act(() => {
        lastPopoverRootProps?.onOpenChange?.(true)
      })

      mockPencilRenderCount = 0
      mapSetSpy.mockClear()
      mapDeleteSpy.mockClear()

      // Move focus from index 0 to index 1 via ArrowDown
      act(() => {
        lastPopoverContentProps?.onKeyDown?.({
          key: 'ArrowDown',
          preventDefault: jest.fn(),
          target: null,
        } as unknown as React.KeyboardEvent)
      })

      // Only the previously focused row (0) and newly focused row (1) re-render
      expect(mockPencilRenderCount).toBe(2)

      // No titleButtonRefs Map mutations should occur on focus changes
      const refSetCalls = mapSetSpy.mock.calls.filter(
        ([key]) => typeof key === 'string' && key.startsWith('chat-'),
      )
      const refDeleteCalls = mapDeleteSpy.mock.calls.filter(
        ([key]) => typeof key === 'string' && key.startsWith('chat-'),
      )
      expect(refSetCalls).toHaveLength(0)
      expect(refDeleteCalls).toHaveLength(0)

      // Verify selected class moved to index 1
      const listItems = findNodes(container, (n) => n.tagName === 'LI')
      expect(listItems[0].className).not.toContain('selected')
      expect(listItems[1].className).toContain('selected')

      // Move focus again via ArrowDown (index 1 -> index 2)
      mockPencilRenderCount = 0
      act(() => {
        lastPopoverContentProps?.onKeyDown?.({
          key: 'ArrowDown',
          preventDefault: jest.fn(),
          target: null,
        } as unknown as React.KeyboardEvent)
      })
      expect(mockPencilRenderCount).toBe(2)
      expect(listItems[1].className).not.toContain('selected')
      expect(listItems[2].className).toContain('selected')
    } finally {
      act(() => {
        root.unmount()
      })
      mapSetSpy.mockRestore()
      mapDeleteSpy.mockRestore()
      restore()
    }
  })

  it('refreshes openTimestamp when reopening the dropdown so relative timestamps stay accurate', () => {
    const { doc, restore } = installDomShim()
    const container = doc.createElement('div')
    doc.body.appendChild(container)
    const root = createRoot(container as unknown as Element)

    const initialNow = new Date(2026, 11, 25, 14, 0, 0).getTime()
    const chatUpdatedAt = initialNow - 10_000 // 10 seconds ago -> "Just now"
    let currentNow = initialNow
    const dateNowSpy = jest
      .spyOn(Date, 'now')
      .mockImplementation(() => currentNow)

    const chats: ChatConversationMetadata[] = [
      {
        id: 'chat-1',
        title: 'Recent chat',
        updatedAt: chatUpdatedAt,
        schemaVersion: 1,
      },
    ]

    try {
      act(() => {
        root.render(
          <ChatListDropdown
            chatList={chats}
            currentConversationId="chat-1"
            onSelect={jest.fn().mockResolvedValue(undefined)}
            onDelete={jest.fn().mockResolvedValue(true)}
            onUpdateTitle={jest.fn().mockResolvedValue(undefined)}
          >
            <span>History</span>
          </ChatListDropdown>,
        )
      })

      act(() => {
        lastPopoverRootProps?.onOpenChange?.(true)
      })

      const getTimestampText = () => {
        const spans = findNodes(
          container,
          (n) =>
            n.tagName === 'SPAN' &&
            n.className.includes('smtcmp-chat-list-dropdown-item-timestamp'),
        )
        return spans[0]?.textContent ?? ''
      }

      expect(getTimestampText()).toBe('Just now')

      // Advance clock by 5 minutes, close and reopen dropdown
      currentNow = initialNow + 5 * 60_000
      act(() => {
        lastPopoverRootProps?.onOpenChange?.(false)
      })
      act(() => {
        lastPopoverRootProps?.onOpenChange?.(true)
      })

      expect(getTimestampText()).toBe(
        formatChatTimestamp(chatUpdatedAt, currentNow),
      )
      expect(getTimestampText()).not.toBe('Just now')
    } finally {
      act(() => {
        root.unmount()
      })
      dateNowSpy.mockRestore()
      restore()
    }
  })
})

function getReactProps(node: NodeShim): Record<string, unknown> {
  const key = Object.keys(node).find((k) => k.startsWith('__reactProps$'))
  return key
    ? ((node as unknown as Record<string, Record<string, unknown>>)[key] ?? {})
    : {}
}

describe('ChatListDropdown body search, multi-select, bulk actions, and copy link', () => {
  beforeEach(() => {
    lastPopoverRootProps = null
    lastPopoverContentProps = null
    jest.useRealTimers()
  })

  it('computes contiguous range selection in both directions', () => {
    expect(computeRangeSelection(sampleChats, 'chat-1', 'chat-3')).toEqual([
      'chat-1',
      'chat-2',
      'chat-3',
    ])
    expect(computeRangeSelection(sampleChats, 'chat-3', 'chat-1')).toEqual([
      'chat-1',
      'chat-2',
      'chat-3',
    ])
    expect(computeRangeSelection(sampleChats, null, 'chat-2')).toEqual([
      'chat-2',
    ])
  })

  it('keeps title search immediate, debounces body search with snippets, and cancels stale searches', async () => {
    jest.useFakeTimers()
    const { doc, restore } = installDomShim()
    const container = doc.createElement('div')
    doc.body.appendChild(container)
    const root = createRoot(container as unknown as Element)

    const signals: AbortSignal[] = []
    let resolveFirst:
      | ((val: Map<string, { id: string; snippet: string }>) => void)
      | null = null
    const onSearchBodies = jest.fn(
      (
        query: string,
        options?: { candidateIds?: readonly string[]; signal?: AbortSignal },
      ) => {
        if (options?.signal) signals.push(options.signal)
        if (query === 'first') {
          return new Promise<Map<string, { id: string; snippet: string }>>(
            (resolve) => {
              resolveFirst = resolve
            },
          )
        }
        return Promise.resolve(
          new Map([
            [
              'chat-3',
              {
                id: 'chat-3',
                snippet: '…discussed quantum encryption in detail…',
              },
            ],
          ]),
        )
      },
    )

    try {
      act(() => {
        root.render(
          <ChatListDropdown
            chatList={sampleChats}
            currentConversationId="chat-1"
            onSelect={jest.fn().mockResolvedValue(undefined)}
            onDelete={jest.fn().mockResolvedValue(true)}
            onUpdateTitle={jest.fn().mockResolvedValue(undefined)}
            onSearchBodies={onSearchBodies}
          >
            <span>History</span>
          </ChatListDropdown>,
        )
      })

      // Opening with empty query triggers zero body searches
      act(() => {
        lastPopoverRootProps?.onOpenChange?.(true)
      })
      act(() => {
        jest.advanceTimersByTime(BODY_SEARCH_DEBOUNCE_MS + 50)
      })
      expect(onSearchBodies).not.toHaveBeenCalled()

      const searchInput = findNodes(
        container,
        (n) =>
          n.tagName === 'INPUT' &&
          n.className.includes('smtcmp-chat-list-dropdown-search-input'),
      )[0]
      expect(searchInput).toBeDefined()

      // Type "first": title matches immediately, body search waits for debounce
      act(() => {
        const onChange = getReactProps(searchInput).onChange as (e: {
          target: { value: string }
        }) => void
        onChange({ target: { value: 'first' } })
      })
      expect(onSearchBodies).not.toHaveBeenCalled()
      const immediateTitles = findNodes(
        container,
        (n) =>
          n.tagName === 'BUTTON' &&
          n.className.includes('smtcmp-chat-list-dropdown-item-title'),
      ).map((n) => n.textContent)
      expect(immediateTitles).toEqual(['First conversation'])

      // Debounce fires for "first" (excluding already title-matched chat-1)
      act(() => {
        jest.advanceTimersByTime(BODY_SEARCH_DEBOUNCE_MS)
      })
      expect(onSearchBodies).toHaveBeenCalledTimes(1)
      expect(onSearchBodies).toHaveBeenLastCalledWith(
        'first',
        expect.objectContaining({
          candidateIds: ['chat-2', 'chat-3'],
        }),
      )

      // Rapidly type a new query "quantum" before the first search resolves
      act(() => {
        const onChange = getReactProps(searchInput).onChange as (e: {
          target: { value: string }
        }) => void
        onChange({ target: { value: 'quantum' } })
      })
      expect(signals[0]?.aborted).toBe(true)

      // Stale first search resolves late — must NOT flash stale results
      await act(async () => {
        resolveFirst?.(
          new Map([['chat-2', { id: 'chat-2', snippet: 'stale snippet' }]]),
        )
        await Promise.resolve()
      })
      expect(
        findNodes(container, (n) =>
          n.className.includes('smtcmp-chat-list-dropdown-item-snippet'),
        ),
      ).toHaveLength(0)

      // Second debounced search resolves and renders body match + snippet
      await act(async () => {
        jest.advanceTimersByTime(BODY_SEARCH_DEBOUNCE_MS)
        await Promise.resolve()
      })
      const snippets = findNodes(container, (n) =>
        n.className.includes('smtcmp-chat-list-dropdown-item-snippet'),
      )
      expect(snippets).toHaveLength(1)
      expect(snippets[0].textContent).toBe(
        '…discussed quantum encryption in detail…',
      )

      // Closing popover aborts / clears body matches
      act(() => {
        lastPopoverRootProps?.onOpenChange?.(false)
      })
      expect(
        findNodes(container, (n) =>
          n.className.includes('smtcmp-chat-list-dropdown-item-snippet'),
        ),
      ).toHaveLength(0)
    } finally {
      act(() => {
        root.unmount()
      })
      jest.useRealTimers()
      restore()
    }
  })

  it('supports Cmd/Ctrl-click, Shift-click, selection toggle, bulk archive/unarchive, bulk delete, and copy link', async () => {
    const { doc, restore } = installDomShim()
    const container = doc.createElement('div')
    doc.body.appendChild(container)
    const root = createRoot(container as unknown as Element)

    const onSelect = jest.fn().mockResolvedValue(undefined)
    const onBulkArchive = jest.fn().mockResolvedValue(undefined)
    const onBulkDelete = jest.fn().mockResolvedValue(true)
    const onCopyLink = jest.fn().mockResolvedValue(undefined)

    const chats: ChatConversationMetadata[] = [
      { id: 'chat-1', title: 'Alpha', updatedAt: 1, schemaVersion: 1 },
      { id: 'chat-2', title: 'Beta', updatedAt: 2, schemaVersion: 1 },
      { id: 'chat-3', title: 'Gamma', updatedAt: 3, schemaVersion: 1 },
      {
        id: 'chat-4',
        title: 'Old Archived',
        updatedAt: 4,
        schemaVersion: 1,
        archived: true,
      },
    ]

    try {
      act(() => {
        root.render(
          <ChatListDropdown
            chatList={chats}
            currentConversationId="chat-1"
            onSelect={onSelect}
            onDelete={jest.fn().mockResolvedValue(true)}
            onUpdateTitle={jest.fn().mockResolvedValue(undefined)}
            onBulkArchive={onBulkArchive}
            onBulkDelete={onBulkDelete}
            onCopyLink={onCopyLink}
          >
            <span>History</span>
          </ChatListDropdown>,
        )
      })

      act(() => {
        lastPopoverRootProps?.onOpenChange?.(true)
      })

      // Bulk bar is hidden when no rows are selected
      expect(
        findNodes(container, (n) =>
          n.className.includes('smtcmp-chat-list-dropdown-bulk-bar'),
        ),
      ).toHaveLength(0)

      // Copy link row button works
      const copyBtn = findNodes(
        container,
        (n) => n.attributes.get('aria-label') === 'Copy link to Alpha',
      )[0]
      expect(copyBtn).toBeDefined()
      await act(async () => {
        const onClick = getReactProps(copyBtn).onClick as (e: {
          stopPropagation: () => void
        }) => Promise<void>
        await onClick({ stopPropagation: jest.fn() })
      })
      expect(onCopyLink).toHaveBeenCalledWith('chat-1')

      // Cmd-click first row, then Shift-click third row -> selects all 3
      const getTitleButtons = () =>
        findNodes(
          container,
          (n) =>
            n.tagName === 'BUTTON' &&
            n.className.includes('smtcmp-chat-list-dropdown-item-title'),
        )

      await act(async () => {
        const onClick = getReactProps(getTitleButtons()[0]).onClick as (e: {
          metaKey?: boolean
        }) => Promise<void>
        await onClick({ metaKey: true })
      })
      expect(onSelect).not.toHaveBeenCalled()

      await act(async () => {
        const onClick = getReactProps(getTitleButtons()[2]).onClick as (e: {
          shiftKey?: boolean
        }) => Promise<void>
        await onClick({ shiftKey: true })
      })

      const bulkCount = findNodes(container, (n) =>
        n.className.includes('smtcmp-chat-list-dropdown-bulk-count'),
      )[0]
      expect(bulkCount?.textContent).toBe('3 selected')

      // Click Archive in bulk bar
      const archiveBtn = findNodes(
        container,
        (n) =>
          n.className.includes('smtcmp-chat-list-dropdown-bulk-btn') &&
          n.textContent.includes('Archive'),
      )[0]
      await act(async () => {
        const onClick = getReactProps(archiveBtn).onClick as () => void
        onClick()
        await Promise.resolve()
      })
      expect(onBulkArchive).toHaveBeenCalledWith(
        ['chat-1', 'chat-2', 'chat-3'],
        true,
      )

      // Switch to Archived tab, enable selection mode toggle, select chat-4, click Unarchive
      const archivedTab = findNodes(
        container,
        (n) => n.tagName === 'BUTTON' && n.textContent === 'Archived',
      )[0]
      act(() => {
        ;(getReactProps(archivedTab).onClick as () => void)()
      })

      const selectToggle = findNodes(
        container,
        (n) => n.attributes.get('aria-label') === 'Select conversations',
      )[0]
      act(() => {
        ;(getReactProps(selectToggle).onClick as () => void)()
      })

      await act(async () => {
        const onClick = getReactProps(getTitleButtons()[0]).onClick as (
          e: Record<string, unknown>,
        ) => Promise<void>
        await onClick({})
      })

      const unarchiveBtn = findNodes(
        container,
        (n) =>
          n.className.includes('smtcmp-chat-list-dropdown-bulk-btn') &&
          n.textContent.includes('Unarchive'),
      )[0]
      expect(unarchiveBtn).toBeDefined()
      await act(async () => {
        ;(getReactProps(unarchiveBtn).onClick as () => void)()
        await Promise.resolve()
      })
      expect(onBulkArchive).toHaveBeenLastCalledWith(['chat-4'], false)

      // Select chat-4 again and test bulk Delete
      await act(async () => {
        const onClick = getReactProps(getTitleButtons()[0]).onClick as (e: {
          ctrlKey?: boolean
        }) => Promise<void>
        await onClick({ ctrlKey: true })
      })
      const deleteBtn = findNodes(
        container,
        (n) =>
          n.className.includes('smtcmp-chat-list-dropdown-bulk-btn') &&
          n.textContent.includes('Delete'),
      )[0]
      await act(async () => {
        ;(getReactProps(deleteBtn).onClick as () => void)()
        await Promise.resolve()
      })
      expect(onBulkDelete).toHaveBeenCalledWith(['chat-4'])
    } finally {
      act(() => {
        root.unmount()
      })
      restore()
    }
  })

  it('hides previous body search results immediately on query change, clears them on search failure, and prevents bulk actions on stale results', async () => {
    jest.useFakeTimers()
    const consoleErrorSpy = jest
      .spyOn(console, 'error')
      .mockImplementation(() => {})
    const { doc, restore } = installDomShim()
    const container = doc.createElement('div')
    doc.body.appendChild(container)
    const root = createRoot(container as unknown as Element)

    const onBulkArchive = jest.fn().mockResolvedValue(undefined)
    const onBulkDelete = jest.fn().mockResolvedValue(true)
    const onSearchBodies = jest.fn((query: string) => {
      if (query === 'quantum') {
        return Promise.resolve(
          new Map([
            [
              'chat-3',
              {
                id: 'chat-3',
                snippet: '…discussed quantum encryption in detail…',
              },
            ],
          ]),
        )
      }
      return Promise.reject(new Error('Search failed'))
    })

    try {
      act(() => {
        root.render(
          <ChatListDropdown
            chatList={sampleChats}
            currentConversationId="chat-1"
            onSelect={jest.fn().mockResolvedValue(undefined)}
            onDelete={jest.fn().mockResolvedValue(true)}
            onUpdateTitle={jest.fn().mockResolvedValue(undefined)}
            onSearchBodies={onSearchBodies}
            onBulkArchive={onBulkArchive}
            onBulkDelete={onBulkDelete}
          >
            <span>History</span>
          </ChatListDropdown>,
        )
      })

      act(() => {
        lastPopoverRootProps?.onOpenChange?.(true)
      })

      const searchInput = findNodes(
        container,
        (n) =>
          n.tagName === 'INPUT' &&
          n.className.includes('smtcmp-chat-list-dropdown-search-input'),
      )[0]
      const getTitleButtons = () =>
        findNodes(
          container,
          (n) =>
            n.tagName === 'BUTTON' &&
            n.className.includes('smtcmp-chat-list-dropdown-item-title'),
        )

      // 1. Search "quantum" and let body search resolve -> chat-3 appears
      act(() => {
        const onChange = getReactProps(searchInput).onChange as (e: {
          target: { value: string }
        }) => void
        onChange({ target: { value: 'quantum' } })
      })
      await act(async () => {
        jest.advanceTimersByTime(BODY_SEARCH_DEBOUNCE_MS)
        await Promise.resolve()
      })
      expect(getTitleButtons().map((n) => n.textContent)).toEqual([
        'Third conversation',
      ])

      // Select the body-matched row via Cmd-click -> bulk bar appears
      await act(async () => {
        const onClick = getReactProps(getTitleButtons()[0]).onClick as (e: {
          metaKey?: boolean
        }) => Promise<void>
        await onClick({ metaKey: true })
      })
      expect(
        findNodes(container, (n) =>
          n.className.includes('smtcmp-chat-list-dropdown-bulk-bar'),
        ),
      ).toHaveLength(1)

      // 2. Change query to "broken" -> stale "quantum" result and its bulk selection must disappear immediately (before debounce fires)
      act(() => {
        const onChange = getReactProps(searchInput).onChange as (e: {
          target: { value: string }
        }) => void
        onChange({ target: { value: 'broken' } })
      })
      expect(getTitleButtons()).toHaveLength(0)
      expect(
        findNodes(container, (n) =>
          n.className.includes('smtcmp-chat-list-dropdown-item-snippet'),
        ),
      ).toHaveLength(0)
      expect(
        findNodes(container, (n) =>
          n.className.includes('smtcmp-chat-list-dropdown-bulk-bar'),
        ),
      ).toHaveLength(0)

      // 3. Debounce fires and the new search fails -> stale results must stay absent and bulk actions remain unavailable
      await act(async () => {
        jest.advanceTimersByTime(BODY_SEARCH_DEBOUNCE_MS)
        await Promise.resolve()
      })
      expect(onSearchBodies).toHaveBeenLastCalledWith(
        'broken',
        expect.anything(),
      )
      expect(getTitleButtons()).toHaveLength(0)
      expect(
        findNodes(container, (n) =>
          n.className.includes('smtcmp-chat-list-dropdown-bulk-bar'),
        ),
      ).toHaveLength(0)
      expect(onBulkArchive).not.toHaveBeenCalled()
      expect(onBulkDelete).not.toHaveBeenCalled()
    } finally {
      act(() => {
        root.unmount()
      })
      consoleErrorSpy.mockRestore()
      jest.useRealTimers()
      restore()
    }
  })
})
