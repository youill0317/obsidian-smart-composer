import { Notice } from 'obsidian'
import * as React from 'react'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'

import { ChatConversationMetadata } from '../../database/json/chat/types'

import {
  ChatListDropdown,
  ChatListItem,
  DEFAULT_ROW_HEIGHT,
  DEFAULT_VIEWPORT_HEIGHT,
  TitleInput,
  VIRTUAL_OVERSCAN,
  computeVirtualWindow,
  filterChatList,
  finishConversationRename,
  formatChatTimestamp,
  getClampedIndexAfterDelete,
  getNextFocusedIndexAfterKey,
  getScrollTopForIndex,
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
  scrollTop = 0
  clientHeight = 0
  offsetHeight = 0

  constructor(nodeType: number, nodeName: string) {
    this.nodeType = nodeType
    this.nodeName = nodeName
  }

  get children(): NodeShim[] {
    return this.childNodes.filter((c) => c.nodeType === 1)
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

  select() {}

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

function makeLargeChatList(count: number): ChatConversationMetadata[] {
  return Array.from({ length: count }, (_, i) => ({
    id: `chat-${i}`,
    title: `Conversation ${i}`,
    updatedAt: Date.UTC(2026, 5, 1, 12, 0) - i * 60_000,
    schemaVersion: 1,
  }))
}

function getReactProps(node: NodeShim): Record<string, unknown> | undefined {
  const entry = Object.entries(node as unknown as Record<string, unknown>).find(
    ([key]) => key.startsWith('__reactProps$'),
  )
  return entry?.[1] as Record<string, unknown> | undefined
}

function getRenderedRowItems(container: NodeShim): NodeShim[] {
  return findNodes(
    container,
    (n) =>
      n.tagName === 'LI' &&
      !n.className.includes('smtcmp-chat-list-dropdown-spacer') &&
      !n.className.includes('smtcmp-chat-list-dropdown-empty'),
  )
}

function getSpacerItems(container: NodeShim): NodeShim[] {
  return findNodes(
    container,
    (n) =>
      n.tagName === 'LI' &&
      n.className.includes('smtcmp-chat-list-dropdown-spacer'),
  )
}

describe('ChatListDropdown virtualization and single-pass open', () => {
  beforeEach(() => {
    lastPopoverRootProps = null
    lastPopoverContentProps = null
    mockPencilRenderCount = 0
  })

  it('computes bounded virtual windows and scroll offsets across list positions', () => {
    const topWindow = computeVirtualWindow({
      totalCount: 500,
      scrollTop: 0,
      viewportHeight: DEFAULT_VIEWPORT_HEIGHT,
      rowHeight: DEFAULT_ROW_HEIGHT,
    })
    expect(topWindow.startIndex).toBe(0)
    expect(topWindow.endIndex).toBe(
      Math.ceil(DEFAULT_VIEWPORT_HEIGHT / DEFAULT_ROW_HEIGHT) +
        VIRTUAL_OVERSCAN,
    )
    expect(topWindow.topSpacerHeight).toBe(0)
    expect(topWindow.bottomSpacerHeight).toBe(
      (500 - topWindow.endIndex) * DEFAULT_ROW_HEIGHT,
    )

    const midScrollTop = getScrollTopForIndex({
      index: 250,
      totalCount: 500,
      scrollTop: 0,
      viewportHeight: DEFAULT_VIEWPORT_HEIGHT,
      rowHeight: DEFAULT_ROW_HEIGHT,
      align: 'center',
    })
    const midWindow = computeVirtualWindow({
      totalCount: 500,
      scrollTop: midScrollTop,
      viewportHeight: DEFAULT_VIEWPORT_HEIGHT,
      rowHeight: DEFAULT_ROW_HEIGHT,
    })
    expect(midWindow.startIndex).toBeLessThanOrEqual(250)
    expect(midWindow.endIndex).toBeGreaterThan(250)
    expect(midWindow.endIndex - midWindow.startIndex).toBeLessThanOrEqual(20)
    expect(midWindow.topSpacerHeight).toBeGreaterThan(0)
    expect(midWindow.bottomSpacerHeight).toBeGreaterThan(0)
  })

  it('bounds rendered DOM rows at 500 chats and refreshes openTimestamp in a single render pass', () => {
    const { doc, restore } = installDomShim()
    const container = doc.createElement('div')
    doc.body.appendChild(container)
    const root = createRoot(container as unknown as Element)

    const initialNow = new Date(2026, 11, 25, 14, 0, 0).getTime()
    let currentNow = initialNow
    const dateNowSpy = jest
      .spyOn(Date, 'now')
      .mockImplementation(() => currentNow)

    const chats = makeLargeChatList(500)
    chats[0] = { ...chats[0], updatedAt: initialNow - 10_000 }

    const expectedInitialWindowCount =
      Math.ceil(DEFAULT_VIEWPORT_HEIGHT / DEFAULT_ROW_HEIGHT) + VIRTUAL_OVERSCAN

    try {
      act(() => {
        root.render(
          <ChatListDropdown
            chatList={chats}
            currentConversationId="chat-0"
            onSelect={jest.fn().mockResolvedValue(undefined)}
            onDelete={jest.fn().mockResolvedValue(true)}
            onUpdateTitle={jest.fn().mockResolvedValue(undefined)}
          >
            <span>History</span>
          </ChatListDropdown>,
        )
      })

      expect(getRenderedRowItems(container)).toHaveLength(
        expectedInitialWindowCount,
      )
      expect(getSpacerItems(container)).toHaveLength(1)
      expect(getSpacerItems(container)[0].attributes.get('aria-hidden')).toBe(
        'true',
      )

      // Advance clock and open: openTimestamp should update in a single pass
      currentNow = initialNow + 5 * 60_000
      mockPencilRenderCount = 0

      act(() => {
        lastPopoverRootProps?.onOpenChange?.(true)
      })

      // Single pass: each windowed row renders once with the new openTimestamp
      expect(mockPencilRenderCount).toBe(expectedInitialWindowCount)
      expect(getRenderedRowItems(container)).toHaveLength(
        expectedInitialWindowCount,
      )

      const firstTimestamp = findNodes(
        container,
        (n) =>
          n.tagName === 'SPAN' &&
          n.className.includes('smtcmp-chat-list-dropdown-item-timestamp'),
      )[0]?.textContent
      expect(firstTimestamp).toBe(
        formatChatTimestamp(chats[0].updatedAt, currentNow),
      )
    } finally {
      act(() => {
        root.unmount()
      })
      dateNowSpy.mockRestore()
      restore()
    }
  })

  it('computes initial scroll offset so a currentConversationId far down the list mounts in view', () => {
    const { doc, restore } = installDomShim()
    const container = doc.createElement('div')
    doc.body.appendChild(container)
    const root = createRoot(container as unknown as Element)

    const chats = makeLargeChatList(500)

    try {
      act(() => {
        root.render(
          <ChatListDropdown
            chatList={chats}
            currentConversationId="chat-250"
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

      const listEl = findNodes(container, (n) => n.tagName === 'UL')[0]
      expect(listEl.scrollTop).toBeGreaterThan(0)

      const renderedRows = getRenderedRowItems(container)
      expect(renderedRows.length).toBeLessThanOrEqual(20)
      expect(getSpacerItems(container)).toHaveLength(2)

      const currentButton = findNodes(
        container,
        (n) =>
          n.tagName === 'BUTTON' && n.attributes.get('aria-current') === 'true',
      )[0]
      expect(currentButton?.textContent).toBe('Conversation 250')
    } finally {
      act(() => {
        root.unmount()
      })
      restore()
    }
  })

  it('moves focus across virtual window boundaries with ArrowDown and ArrowUp', () => {
    const { doc, restore } = installDomShim()
    const container = doc.createElement('div')
    doc.body.appendChild(container)
    const root = createRoot(container as unknown as Element)

    const chats = makeLargeChatList(500)

    try {
      act(() => {
        root.render(
          <ChatListDropdown
            chatList={chats}
            currentConversationId="chat-0"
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

      // Move 15 rows down (past initial window of 11 rows)
      for (let i = 0; i < 15; i += 1) {
        act(() => {
          lastPopoverContentProps?.onKeyDown?.({
            key: 'ArrowDown',
            preventDefault: jest.fn(),
            target: null,
          } as unknown as React.KeyboardEvent)
        })
      }

      const listEl = findNodes(container, (n) => n.tagName === 'UL')[0]
      expect(listEl.scrollTop).toBeGreaterThan(0)
      expect(doc.activeElement.textContent).toBe('Conversation 15')
      expect(getRenderedRowItems(container).length).toBeLessThanOrEqual(20)

      // Move 15 rows back up to index 0
      for (let i = 0; i < 15; i += 1) {
        act(() => {
          lastPopoverContentProps?.onKeyDown?.({
            key: 'ArrowUp',
            preventDefault: jest.fn(),
            target: null,
          } as unknown as React.KeyboardEvent)
        })
      }

      expect(listEl.scrollTop).toBe(0)
      expect(doc.activeElement.textContent).toBe('Conversation 0')
    } finally {
      act(() => {
        root.unmount()
      })
      restore()
    }
  })

  it('clamps and restores focus after deleting the last row in a virtualized list', async () => {
    const { doc, restore } = installDomShim()
    const container = doc.createElement('div')
    doc.body.appendChild(container)
    const root = createRoot(container as unknown as Element)

    const chats = makeLargeChatList(500)
    const onDelete = jest.fn().mockResolvedValue(true)

    try {
      act(() => {
        root.render(
          <ChatListDropdown
            chatList={chats}
            currentConversationId="chat-499"
            onSelect={jest.fn().mockResolvedValue(undefined)}
            onDelete={onDelete}
            onUpdateTitle={jest.fn().mockResolvedValue(undefined)}
          >
            <span>History</span>
          </ChatListDropdown>,
        )
      })

      act(() => {
        lastPopoverRootProps?.onOpenChange?.(true)
      })

      const deleteButton = findNodes(
        container,
        (n) =>
          n.tagName === 'BUTTON' &&
          n.attributes.get('aria-label') === 'Delete Conversation 499',
      )[0]
      expect(deleteButton).toBeDefined()

      const onClick = getReactProps(deleteButton)?.onClick as
        | ((e: { stopPropagation: () => void }) => Promise<void>)
        | undefined
      expect(onClick).toBeDefined()

      await act(async () => {
        await onClick?.({ stopPropagation: jest.fn() })
      })

      expect(onDelete).toHaveBeenCalledWith('chat-499')

      const remainingChats = chats.slice(0, 499)
      act(() => {
        root.render(
          <ChatListDropdown
            chatList={remainingChats}
            currentConversationId="chat-498"
            onSelect={jest.fn().mockResolvedValue(undefined)}
            onDelete={onDelete}
            onUpdateTitle={jest.fn().mockResolvedValue(undefined)}
          >
            <span>History</span>
          </ChatListDropdown>,
        )
      })

      expect(doc.activeElement.textContent).toBe('Conversation 498')
      const selectedRow = getRenderedRowItems(container).find((n) =>
        n.className.includes('selected'),
      )
      expect(selectedRow?.textContent).toContain('Conversation 498')
    } finally {
      act(() => {
        root.unmount()
      })
      restore()
    }
  })

  it('uses the latest searchQuery on Enter even when useDeferredValue is still stale', () => {
    const { doc, restore } = installDomShim()
    const container = doc.createElement('div')
    doc.body.appendChild(container)
    const root = createRoot(container as unknown as Element)

    const chats = makeLargeChatList(500)
    const onSelect = jest.fn().mockResolvedValue(undefined)

    // Hold deferredSearchQuery behind searchQuery to reproduce an in-flight deferred render
    let laggedDeferredValue = ''
    const useDeferredValueSpy = jest
      .spyOn(React, 'useDeferredValue')
      .mockImplementation((value) => {
        if (typeof value === 'string') {
          return laggedDeferredValue
        }
        return value
      })

    const searchTarget = {
      closest: (selector: string) =>
        selector.includes('.smtcmp-chat-list-dropdown-search-input')
          ? {}
          : null,
    }

    try {
      act(() => {
        root.render(
          <ChatListDropdown
            chatList={chats}
            currentConversationId="chat-0"
            onSelect={onSelect}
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

      const getSearchInput = () =>
        findNodes(
          container,
          (n) =>
            n.tagName === 'INPUT' &&
            n.className.includes('smtcmp-chat-list-dropdown-search-input'),
        )[0]

      const typeSearch = (query: string) => {
        const searchInput = getSearchInput()
        const onChange = getReactProps(searchInput)?.onChange as
          | ((e: { target: { value: string } }) => void)
          | undefined
        expect(onChange).toBeDefined()
        onChange?.({ target: { value: query } })
      }

      // 1) Change search query to "Conversation 42" while deferredSearchQuery is still ""
      act(() => {
        typeSearch('Conversation 42')
      })

      const enterPreventDefault1 = jest.fn()
      act(() => {
        lastPopoverContentProps?.onKeyDown?.({
          key: 'Enter',
          preventDefault: enterPreventDefault1,
          target: searchTarget,
        } as unknown as React.KeyboardEvent)
      })

      expect(enterPreventDefault1).toHaveBeenCalledTimes(1)
      expect(onSelect).toHaveBeenCalledTimes(1)
      expect(onSelect).toHaveBeenLastCalledWith('chat-42')
      expect(lastPopoverRootProps?.open).toBe(false)

      // 2) Reopen, simulate deferredSearchQuery catching up to "Conversation 42", then change to a non-matching query
      act(() => {
        lastPopoverRootProps?.onOpenChange?.(true)
      })
      onSelect.mockClear()
      laggedDeferredValue = 'Conversation 42'
      act(() => {
        typeSearch('NoSuchConversationTitle')
      })

      const enterPreventDefault2 = jest.fn()
      act(() => {
        lastPopoverContentProps?.onKeyDown?.({
          key: 'Enter',
          preventDefault: enterPreventDefault2,
          target: searchTarget,
        } as unknown as React.KeyboardEvent)
      })

      expect(onSelect).not.toHaveBeenCalled()
      expect(enterPreventDefault2).not.toHaveBeenCalled()
      expect(lastPopoverRootProps?.open).toBe(true)

      // 3) Deferred value catches up to empty result, then user types a matching query and presses Enter immediately
      laggedDeferredValue = 'NoSuchConversationTitle'
      act(() => {
        typeSearch('Conversation 7')
      })

      const enterPreventDefault3 = jest.fn()
      act(() => {
        lastPopoverContentProps?.onKeyDown?.({
          key: 'Enter',
          preventDefault: enterPreventDefault3,
          target: searchTarget,
        } as unknown as React.KeyboardEvent)
      })

      expect(enterPreventDefault3).toHaveBeenCalledTimes(1)
      expect(onSelect).toHaveBeenCalledTimes(1)
      expect(onSelect).toHaveBeenLastCalledWith('chat-7')
      expect(lastPopoverRootProps?.open).toBe(false)

      // 4) Same-tick onChange + Enter before React commits the new searchQuery state
      act(() => {
        lastPopoverRootProps?.onOpenChange?.(true)
      })
      onSelect.mockClear()
      laggedDeferredValue = ''
      act(() => {
        typeSearch('Conversation 123')
        lastPopoverContentProps?.onKeyDown?.({
          key: 'Enter',
          preventDefault: jest.fn(),
          target: searchTarget,
        } as unknown as React.KeyboardEvent)
      })

      expect(onSelect).toHaveBeenCalledTimes(1)
      expect(onSelect).toHaveBeenLastCalledWith('chat-123')
    } finally {
      useDeferredValueSpy.mockRestore()
      act(() => {
        root.unmount()
      })
      restore()
    }
  })

  it('preserves an in-progress title edit draft when scrolling the editing row out of the virtual window and back', async () => {
    const { doc, restore } = installDomShim()
    const container = doc.createElement('div')
    doc.body.appendChild(container)
    const root = createRoot(container as unknown as Element)

    const chats = makeLargeChatList(500)
    const onUpdateTitle = jest.fn().mockResolvedValue(undefined)

    try {
      act(() => {
        root.render(
          <ChatListDropdown
            chatList={chats}
            currentConversationId="chat-0"
            onSelect={jest.fn().mockResolvedValue(undefined)}
            onDelete={jest.fn().mockResolvedValue(true)}
            onUpdateTitle={onUpdateTitle}
          >
            <span>History</span>
          </ChatListDropdown>,
        )
      })

      act(() => {
        lastPopoverRootProps?.onOpenChange?.(true)
      })

      // Start editing Conversation 0
      const renameButton = findNodes(
        container,
        (n) =>
          n.tagName === 'BUTTON' &&
          n.attributes.get('aria-label') === 'Rename Conversation 0',
      )[0]
      expect(renameButton).toBeDefined()
      const onRenameClick = getReactProps(renameButton)?.onClick as
        | ((e: { stopPropagation: () => void }) => void)
        | undefined
      act(() => {
        onRenameClick?.({ stopPropagation: jest.fn() })
      })

      const findTitleInput = () =>
        findNodes(
          container,
          (n) =>
            n.tagName === 'INPUT' &&
            n.attributes.get('aria-label') === 'Conversation title',
        )[0]

      const titleInput = findTitleInput()
      expect(titleInput).toBeDefined()
      expect(titleInput.value).toBe('Conversation 0')

      // Type a draft title
      const onTitleChange = getReactProps(titleInput)?.onChange as
        | ((e: { target: { value: string } }) => void)
        | undefined
      expect(onTitleChange).toBeDefined()
      act(() => {
        onTitleChange?.({ target: { value: 'Unsaved draft title' } })
      })
      expect(findTitleInput()?.value).toBe('Unsaved draft title')

      // Scroll far down so row 0 is unmounted from the virtual window
      const listEl = findNodes(container, (n) => n.tagName === 'UL')[0]
      const onScroll = getReactProps(listEl)?.onScroll as
        | ((e: { currentTarget: { scrollTop: number } }) => void)
        | undefined
      expect(onScroll).toBeDefined()

      act(() => {
        listEl.scrollTop = 4000
        onScroll?.({ currentTarget: listEl })
      })

      // Row 0 is outside the virtual window, so TitleInput is unmounted
      expect(findTitleInput()).toBeUndefined()
      expect(getRenderedRowItems(container).length).toBeLessThanOrEqual(20)

      // Scroll back to the top so row 0 remounts
      act(() => {
        listEl.scrollTop = 0
        onScroll?.({ currentTarget: listEl })
      })

      // Draft title must be preserved across unmount/remount
      const remountedTitleInput = findTitleInput()
      expect(remountedTitleInput).toBeDefined()
      expect(remountedTitleInput.value).toBe('Unsaved draft title')

      // Submit the preserved draft via Enter
      const onTitleKeyDown = getReactProps(remountedTitleInput)?.onKeyDown as
        | ((e: {
            key: string
            preventDefault: () => void
            stopPropagation: () => void
          }) => void)
        | undefined
      expect(onTitleKeyDown).toBeDefined()

      await act(async () => {
        onTitleKeyDown?.({
          key: 'Enter',
          preventDefault: jest.fn(),
          stopPropagation: jest.fn(),
        })
      })

      expect(onUpdateTitle).toHaveBeenCalledTimes(1)
      expect(onUpdateTitle).toHaveBeenCalledWith(
        'chat-0',
        'Unsaved draft title',
      )
      expect(findTitleInput()).toBeUndefined()
    } finally {
      act(() => {
        root.unmount()
      })
      restore()
    }
  })
})
