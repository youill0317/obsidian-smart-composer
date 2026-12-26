import { Notice } from 'obsidian'
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'

import { ChatConversationMetadata } from '../../database/json/chat/types'

import {
  ChatListDropdown,
  ChatListItem,
  TitleInput,
  filterChatList,
  finishConversationRename,
  formatChatTimestamp,
  getClampedIndexAfterDelete,
  getEmptyChatListMessage,
  getNextFocusedIndexAfterKey,
  handleTitleInputKeyDown,
} from './ChatListDropdown'

type MockPopoverContentProps = {
  children?: React.ReactNode
  onKeyDown?: (e: React.KeyboardEvent) => void
  onEscapeKeyDown?: (e: { preventDefault: () => void }) => void
  onOpenAutoFocus?: (e: { preventDefault: () => void }) => void
}

let lastPopoverContentProps: MockPopoverContentProps | null = null

jest.mock('@radix-ui/react-popover', () => ({
  Root: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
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
    lastPopoverContentProps = null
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

  it('returns contextual empty-state text across all, pinned, archived, and search-filtered states', () => {
    expect(getEmptyChatListMessage('all', '')).toBe('No conversations')
    expect(getEmptyChatListMessage('all', '   ')).toBe('No conversations')
    expect(getEmptyChatListMessage('pinned', '')).toBe(
      'No pinned conversations',
    )
    expect(getEmptyChatListMessage('archived', '')).toBe(
      'No archived conversations',
    )
    expect(getEmptyChatListMessage('all', 'roadmap')).toBe(
      'No matching conversations',
    )
    expect(getEmptyChatListMessage('pinned', 'roadmap')).toBe(
      'No matching conversations',
    )
    expect(getEmptyChatListMessage('archived', 'roadmap')).toBe(
      'No matching conversations',
    )

    // When only archived chats exist, the default All tab with no search query shows "No conversations"
    const archivedOnlyHtml = renderToStaticMarkup(
      <ChatListDropdown
        chatList={[
          {
            id: 'archived-1',
            title: 'Archived chat',
            updatedAt: 10,
            schemaVersion: 1,
            archived: true,
          },
        ]}
        currentConversationId=""
        onSelect={jest.fn()}
        onDelete={jest.fn()}
        onUpdateTitle={jest.fn()}
      >
        <span>History</span>
      </ChatListDropdown>,
    )
    expect(archivedOnlyHtml).toContain(
      '<li tabindex="-1" class="smtcmp-chat-list-dropdown-empty">No conversations</li>',
    )
  })

  it('shows error notices with failure reasons when pin, archive, or delete actions reject', async () => {
    const noticeMock = Notice as unknown as jest.Mock
    noticeMock.mockClear()
    const consoleErrorSpy = jest
      .spyOn(console, 'error')
      .mockImplementation(() => {})

    // Minimal DOM shim for React 18 createRoot in Jest's node environment
    class MiniNode {
      nodeType: number
      nodeName: string
      tagName?: string
      nodeValue: string | null = null
      childNodes: MiniNode[] = []
      parentNode: MiniNode | null = null
      ownerDocument: MiniDoc | null = null
      style: Record<string, string> = {}
      attributes = new Map<string, string>()
      className = ''
      constructor(nodeType: number, nodeName: string) {
        this.nodeType = nodeType
        this.nodeName = nodeName
      }
      get firstChild() {
        return this.childNodes[0] ?? null
      }
      get nextSibling(): MiniNode | null {
        if (!this.parentNode) return null
        const i = this.parentNode.childNodes.indexOf(this)
        return this.parentNode.childNodes[i + 1] ?? null
      }
      appendChild(child: MiniNode) {
        if (child.parentNode) child.parentNode.removeChild(child)
        child.parentNode = this
        this.childNodes.push(child)
        return child
      }
      insertBefore(child: MiniNode, before: MiniNode | null) {
        if (child.parentNode) child.parentNode.removeChild(child)
        child.parentNode = this
        const idx = before ? this.childNodes.indexOf(before) : -1
        if (idx === -1) this.childNodes.push(child)
        else this.childNodes.splice(idx, 0, child)
        return child
      }
      removeChild(child: MiniNode) {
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
    }

    class MiniDoc extends MiniNode {
      documentElement = new MiniNode(1, 'HTML')
      body = new MiniNode(1, 'BODY')
      activeElement = this.body
      defaultView = globalThis
      constructor() {
        super(9, '#document')
        this.documentElement.ownerDocument = this
        this.body.ownerDocument = this
      }
      createElement(tag: string) {
        const el = new MiniNode(1, tag.toUpperCase())
        el.ownerDocument = this
        el.tagName = tag.toUpperCase()
        return el
      }
      createElementNS(_ns: string, tag: string) {
        return this.createElement(tag)
      }
      createTextNode(text: string) {
        const t = new MiniNode(3, '#text')
        t.nodeValue = String(text)
        t.ownerDocument = this
        return t
      }
      createComment(text: string) {
        const c = new MiniNode(8, '#comment')
        c.nodeValue = String(text)
        c.ownerDocument = this
        return c
      }
    }

    const doc = new MiniDoc()
    const g = globalThis as Record<string, unknown>
    const prevGlobals = {
      window: g.window,
      document: g.document,
      HTMLElement: g.HTMLElement,
      Element: g.Element,
      Node: g.Node,
      HTMLIFrameElement: g.HTMLIFrameElement,
      IS_REACT_ACT_ENVIRONMENT: g.IS_REACT_ACT_ENVIRONMENT,
    }
    g.window = globalThis
    g.document = doc
    g.HTMLElement = MiniNode
    g.Element = MiniNode
    g.Node = MiniNode
    g.HTMLIFrameElement = class HTMLIFrameElement extends MiniNode {}
    g.IS_REACT_ACT_ENVIRONMENT = true

    const findByAriaLabel = (
      node: MiniNode,
      label: string,
    ): MiniNode | null => {
      if (node.attributes.get('aria-label') === label) return node
      for (const child of node.childNodes) {
        const found = findByAriaLabel(child, label)
        if (found) return found
      }
      return null
    }

    const getOnClick = (node: MiniNode) => {
      const entry = Object.entries(node).find(([k]) =>
        k.startsWith('__reactProps$'),
      )
      return (
        entry?.[1] as
          | { onClick?: (e: { stopPropagation: () => void }) => Promise<void> }
          | undefined
      )?.onClick
    }

    const container = doc.createElement('ul')
    const root = createRoot(container as unknown as Element)

    try {
      act(() => {
        root.render(
          <ChatListItem
            title="Project chat"
            pinned={false}
            archived={false}
            isCurrent={false}
            isFocused={false}
            isEditing={false}
            onMouseEnter={jest.fn()}
            onFocus={jest.fn()}
            onSelect={jest.fn()}
            onDelete={jest
              .fn()
              .mockRejectedValue(new Error('Permission denied'))}
            onStartEdit={jest.fn()}
            onFinishEdit={jest.fn()}
            onCancelEdit={jest.fn()}
            onTogglePin={jest
              .fn()
              .mockRejectedValue(new Error('Pin write failed'))}
            onToggleArchive={jest
              .fn()
              .mockRejectedValue(new Error('Archive write failed'))}
          />,
        )
      })

      const pinButton = findByAriaLabel(container, 'Pin Project chat')
      const archiveButton = findByAriaLabel(container, 'Archive Project chat')
      const deleteButton = findByAriaLabel(container, 'Delete Project chat')

      expect(pinButton).not.toBeNull()
      expect(archiveButton).not.toBeNull()
      expect(deleteButton).not.toBeNull()
      if (!pinButton || !archiveButton || !deleteButton) {
        throw new Error('Expected pin, archive, and delete buttons')
      }

      const stopPropagation = jest.fn()
      await act(async () => {
        await getOnClick(pinButton)?.({ stopPropagation })
      })
      expect(noticeMock).toHaveBeenLastCalledWith(
        'Failed to pin conversation: Pin write failed',
      )

      await act(async () => {
        await getOnClick(archiveButton)?.({ stopPropagation })
      })
      expect(noticeMock).toHaveBeenLastCalledWith(
        'Failed to archive conversation: Archive write failed',
      )

      await act(async () => {
        await getOnClick(deleteButton)?.({ stopPropagation })
      })
      expect(noticeMock).toHaveBeenLastCalledWith(
        'Failed to delete conversation: Permission denied',
      )
    } finally {
      act(() => {
        root.unmount()
      })
      Object.assign(g, prevGlobals)
      consoleErrorSpy.mockRestore()
    }
  })
})
