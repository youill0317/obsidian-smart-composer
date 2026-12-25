import { Notice } from 'obsidian'
import React from 'react'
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
})
