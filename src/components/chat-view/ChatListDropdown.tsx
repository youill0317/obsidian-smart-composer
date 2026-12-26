import * as Popover from '@radix-ui/react-popover'
import { clsx } from 'clsx'
import {
  Archive,
  ArchiveRestore,
  Pencil,
  Pin,
  PinOff,
  Search,
  Trash2,
} from 'lucide-react'
import { Notice } from 'obsidian'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

import { ChatConversationMetadata } from '../../database/json/chat/types'

export type ChatListFilterTab = 'all' | 'pinned' | 'archived'

const MONTH_NAMES = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
] as const

export function formatChatTimestamp(
  timestamp: number,
  now: number = Date.now(),
): string {
  if (!Number.isFinite(timestamp) || timestamp <= 0) {
    return ''
  }

  const diffMs = now - timestamp
  if (diffMs >= 0 && diffMs < 60_000) {
    return 'Just now'
  }

  const date = new Date(timestamp)
  const nowDate = new Date(now)
  const isSameYear = date.getFullYear() === nowDate.getFullYear()
  const isSameDay =
    isSameYear &&
    date.getMonth() === nowDate.getMonth() &&
    date.getDate() === nowDate.getDate()

  if (isSameDay) {
    const hours = String(date.getHours()).padStart(2, '0')
    const minutes = String(date.getMinutes()).padStart(2, '0')
    return `${hours}:${minutes}`
  }

  const monthDay = `${MONTH_NAMES[date.getMonth()]} ${date.getDate()}`
  return isSameYear ? monthDay : `${monthDay}, ${date.getFullYear()}`
}

export function filterChatList(
  chatList: ChatConversationMetadata[],
  { query, tab }: { query: string; tab: ChatListFilterTab },
): ChatConversationMetadata[] {
  const normalizedQuery = query.trim().toLowerCase()

  return chatList.filter((chat) => {
    if (tab === 'all' && chat.archived) return false
    if (tab === 'pinned' && (chat.archived || !chat.pinned)) return false
    if (tab === 'archived' && !chat.archived) return false

    if (normalizedQuery.length > 0) {
      return chat.title.toLowerCase().includes(normalizedQuery)
    }
    return true
  })
}

export function getEmptyChatListMessage(
  activeTab: ChatListFilterTab,
  searchQuery: string,
): string {
  if (searchQuery.trim() !== '') {
    return 'No matching conversations'
  }
  switch (activeTab) {
    case 'pinned':
      return 'No pinned conversations'
    case 'archived':
      return 'No archived conversations'
    case 'all':
      return 'No conversations'
  }
}

function formatActionErrorNotice(baseMessage: string, error: unknown): string {
  const reason =
    error instanceof Error
      ? error.message.trim()
      : typeof error === 'string'
        ? error.trim()
        : ''
  return reason ? `${baseMessage}: ${reason}` : baseMessage
}

export async function finishConversationRename({
  title,
  onUpdateTitle,
  onCloseEdit,
}: {
  title: string
  onUpdateTitle: (newTitle: string) => Promise<void>
  onCloseEdit: () => void
}): Promise<boolean> {
  const trimmedTitle = title.trim()
  if (trimmedTitle.length === 0) {
    new Notice('Conversation title cannot be empty')
    return false
  }
  try {
    await onUpdateTitle(trimmedTitle)
    return true
  } catch (error) {
    console.error('Failed to rename conversation', error)
    new Notice('Failed to rename conversation')
    return false
  } finally {
    onCloseEdit()
  }
}

export function handleTitleInputKeyDown(
  e: Pick<React.KeyboardEvent, 'key' | 'preventDefault' | 'stopPropagation'>,
  value: string,
  onSubmit: (title: string) => Promise<void>,
  onCancel: () => void,
): 'submitted' | 'cancelled' | 'invalid' | 'ignored' {
  e.stopPropagation()
  if (e.key === 'Enter') {
    e.preventDefault()
    const trimmed = value.trim()
    if (trimmed.length === 0) {
      new Notice('Conversation title cannot be empty')
      return 'invalid'
    }
    void onSubmit(trimmed)
    return 'submitted'
  } else if (e.key === 'Escape') {
    e.preventDefault()
    onCancel()
    return 'cancelled'
  }
  return 'ignored'
}

export function TitleInput({
  title,
  onSubmit,
  onCancel,
  onBlurCancel,
}: {
  title: string
  onSubmit: (title: string) => Promise<void>
  onCancel: () => void
  onBlurCancel?: () => void
}) {
  const [value, setValue] = useState(title)
  const inputRef = useRef<HTMLInputElement>(null)
  const finishedRef = useRef(false)

  useEffect(() => {
    if (inputRef.current) {
      inputRef.current.focus()
      inputRef.current.select()
      inputRef.current.scrollLeft = 0
    }
  }, [])

  return (
    <input
      ref={inputRef}
      type="text"
      aria-label="Conversation title"
      value={value}
      className="smtcmp-chat-list-dropdown-item-title-input"
      onClick={(e) => e.stopPropagation()}
      onChange={(e) => setValue(e.target.value)}
      onBlur={() => {
        if (finishedRef.current) return
        finishedRef.current = true
        ;(onBlurCancel ?? onCancel)()
      }}
      onKeyDown={(e) => {
        const result = handleTitleInputKeyDown(
          e,
          value,
          async (trimmedTitle) => {
            finishedRef.current = true
            await onSubmit(trimmedTitle)
          },
          () => {
            finishedRef.current = true
            onCancel()
          },
        )
        if (result === 'submitted' || result === 'cancelled') {
          finishedRef.current = true
        }
      }}
      maxLength={100}
    />
  )
}

export function ChatListItem({
  title,
  updatedAt,
  pinned,
  archived,
  isCurrent,
  isFocused,
  isEditing,
  titleButtonRef,
  onMouseEnter,
  onFocus,
  onSelect,
  onDelete,
  onStartEdit,
  onFinishEdit,
  onCancelEdit,
  onTogglePin,
  onToggleArchive,
}: {
  title: string
  updatedAt?: number
  pinned?: boolean
  archived?: boolean
  isCurrent: boolean
  isFocused: boolean
  isEditing: boolean
  titleButtonRef?: (el: HTMLButtonElement | null) => void
  onMouseEnter: () => void
  onFocus: () => void
  onSelect: () => Promise<void>
  onDelete: () => Promise<void>
  onStartEdit: () => void
  onFinishEdit: (title: string) => Promise<void>
  onCancelEdit: () => void
  onTogglePin?: () => Promise<void>
  onToggleArchive?: () => Promise<void>
}) {
  const itemRef = useRef<HTMLLIElement>(null)
  const renameButtonRef = useRef<HTMLButtonElement>(null)
  const localTitleButtonRef = useRef<HTMLButtonElement | null>(null)
  const restoreFocusTargetRef = useRef<'rename' | 'title' | null>(null)
  const wasEditingRef = useRef(isEditing)

  useEffect(() => {
    if (isFocused && itemRef.current) {
      itemRef.current.scrollIntoView?.({
        block: 'nearest',
      })
    }
  }, [isFocused])

  useEffect(() => {
    if (wasEditingRef.current && !isEditing) {
      if (restoreFocusTargetRef.current === 'rename') {
        renameButtonRef.current?.focus()
      } else if (restoreFocusTargetRef.current === 'title') {
        localTitleButtonRef.current?.focus()
      }
      restoreFocusTargetRef.current = null
    }
    wasEditingRef.current = isEditing
  }, [isEditing])

  const setTitleButtonElement = useCallback(
    (el: HTMLButtonElement | null) => {
      localTitleButtonRef.current = el
      titleButtonRef?.(el)
    },
    [titleButtonRef],
  )

  const formattedTimestamp =
    updatedAt !== undefined ? formatChatTimestamp(updatedAt) : ''

  return (
    <li
      ref={itemRef}
      onMouseEnter={onMouseEnter}
      onFocus={onFocus}
      className={clsx(isFocused && 'selected', pinned && 'pinned')}
    >
      {isEditing ? (
        <TitleInput
          title={title}
          onSubmit={async (newTitle) => {
            restoreFocusTargetRef.current = 'title'
            await onFinishEdit(newTitle)
          }}
          onCancel={() => {
            restoreFocusTargetRef.current = 'rename'
            onCancelEdit()
            renameButtonRef.current?.focus()
          }}
          onBlurCancel={() => {
            restoreFocusTargetRef.current = null
            onCancelEdit()
          }}
        />
      ) : (
        <div className="smtcmp-chat-list-dropdown-item-main">
          <button
            ref={setTitleButtonElement}
            type="button"
            className="smtcmp-chat-list-dropdown-item-title"
            aria-current={isCurrent ? 'true' : undefined}
            onClick={onSelect}
          >
            {title}
          </button>
          {formattedTimestamp && (
            <span className="smtcmp-chat-list-dropdown-item-timestamp">
              {formattedTimestamp}
            </span>
          )}
        </div>
      )}
      <div className="smtcmp-chat-list-dropdown-item-actions">
        {onTogglePin && (
          <button
            type="button"
            aria-label={pinned ? `Unpin ${title}` : `Pin ${title}`}
            onClick={async (e) => {
              e.stopPropagation()
              try {
                await onTogglePin()
              } catch (error) {
                console.error('Failed to update pin status', error)
                new Notice(
                  formatActionErrorNotice(
                    pinned
                      ? 'Failed to unpin conversation'
                      : 'Failed to pin conversation',
                    error,
                  ),
                )
              }
            }}
            className={clsx(
              'clickable-icon smtcmp-chat-list-dropdown-item-icon',
              pinned && 'is-active',
            )}
          >
            {pinned ? (
              <PinOff aria-hidden="true" />
            ) : (
              <Pin aria-hidden="true" />
            )}
          </button>
        )}
        {onToggleArchive && (
          <button
            type="button"
            aria-label={archived ? `Unarchive ${title}` : `Archive ${title}`}
            onClick={async (e) => {
              e.stopPropagation()
              try {
                await onToggleArchive()
              } catch (error) {
                console.error('Failed to update archive status', error)
                new Notice(
                  formatActionErrorNotice(
                    archived
                      ? 'Failed to unarchive conversation'
                      : 'Failed to archive conversation',
                    error,
                  ),
                )
              }
            }}
            className="clickable-icon smtcmp-chat-list-dropdown-item-icon"
          >
            {archived ? (
              <ArchiveRestore aria-hidden="true" />
            ) : (
              <Archive aria-hidden="true" />
            )}
          </button>
        )}
        <button
          ref={renameButtonRef}
          type="button"
          aria-label={`Rename ${title}`}
          onClick={(e) => {
            e.stopPropagation()
            onStartEdit()
          }}
          className="clickable-icon smtcmp-chat-list-dropdown-item-icon"
        >
          <Pencil aria-hidden="true" />
        </button>
        <button
          type="button"
          aria-label={`Delete ${title}`}
          onClick={async (e) => {
            e.stopPropagation()
            try {
              await onDelete()
            } catch (error) {
              console.error('Failed to delete conversation', error)
              new Notice(
                formatActionErrorNotice('Failed to delete conversation', error),
              )
            }
          }}
          className="clickable-icon smtcmp-chat-list-dropdown-item-icon"
        >
          <Trash2 aria-hidden="true" />
        </button>
      </div>
    </li>
  )
}

export function getNextFocusedIndexAfterKey(
  key: string,
  focusedIndex: number,
  listLength: number,
): number | null {
  if (listLength === 0) return null
  if (key === 'ArrowUp') {
    return Math.max(0, focusedIndex - 1)
  }
  if (key === 'ArrowDown') {
    return Math.min(listLength - 1, focusedIndex + 1)
  }
  return null
}

export function getClampedIndexAfterDelete(
  deletedIndex: number,
  remainingLength: number,
): number {
  if (remainingLength <= 0) return 0
  return Math.min(deletedIndex, remainingLength - 1)
}

const FILTER_TABS: { id: ChatListFilterTab; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'pinned', label: 'Pinned' },
  { id: 'archived', label: 'Archived' },
]

export function ChatListDropdown({
  chatList,
  currentConversationId,
  onSelect,
  onDelete,
  onUpdateTitle,
  onTogglePin,
  onToggleArchive,
  children,
}: {
  chatList: ChatConversationMetadata[]
  currentConversationId: string
  onSelect: (conversationId: string) => Promise<void>
  onDelete: (conversationId: string) => Promise<boolean> | Promise<void>
  onUpdateTitle: (conversationId: string, newTitle: string) => Promise<void>
  onTogglePin?: (conversationId: string) => Promise<void>
  onToggleArchive?: (conversationId: string) => Promise<void>
  children: React.ReactNode
}) {
  const [open, setOpen] = useState(false)
  const [searchQuery, setSearchQuery] = useState('')
  const [activeTab, setActiveTab] = useState<ChatListFilterTab>('all')
  const [focusedIndex, setFocusedIndex] = useState<number>(0)
  const [editingId, setEditingId] = useState<string | null>(null)
  const searchInputRef = useRef<HTMLInputElement>(null)
  const titleButtonRefs = useRef<Map<string, HTMLButtonElement>>(new Map())
  const emptyStateRef = useRef<HTMLLIElement>(null)
  const wasOpenRef = useRef(false)
  const pendingDeleteRef = useRef<{ id: string; index: number } | null>(null)

  const filteredChatList = useMemo(
    () => filterChatList(chatList, { query: searchQuery, tab: activeTab }),
    [chatList, searchQuery, activeTab],
  )

  useEffect(() => {
    if (open && !wasOpenRef.current) {
      setSearchQuery('')
      setActiveTab('all')
      const activeChats = filterChatList(chatList, { query: '', tab: 'all' })
      const currentIndex = activeChats.findIndex(
        (chat) => chat.id === currentConversationId,
      )
      setFocusedIndex(currentIndex === -1 ? 0 : currentIndex)
      setEditingId(null)
      pendingDeleteRef.current = null
    }
    wasOpenRef.current = open
  }, [open, chatList, currentConversationId])

  useEffect(() => {
    if (!open) return

    const pendingDelete = pendingDeleteRef.current
    if (
      pendingDelete &&
      !filteredChatList.some((chat) => chat.id === pendingDelete.id)
    ) {
      pendingDeleteRef.current = null
      if (filteredChatList.length === 0) {
        setFocusedIndex(0)
        emptyStateRef.current?.focus()
      } else {
        const nextIndex = getClampedIndexAfterDelete(
          pendingDelete.index,
          filteredChatList.length,
        )
        setFocusedIndex(nextIndex)
        titleButtonRefs.current.get(filteredChatList[nextIndex].id)?.focus()
      }
      return
    }

    if (filteredChatList.length === 0) {
      setFocusedIndex(0)
    } else if (focusedIndex >= filteredChatList.length) {
      setFocusedIndex(filteredChatList.length - 1)
    }
  }, [open, filteredChatList, focusedIndex])

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (filteredChatList.length === 0 || editingId !== null) return

      const target = e.target as HTMLElement | null
      const isInSearchInput = Boolean(
        target?.closest?.('.smtcmp-chat-list-dropdown-search-input'),
      )

      const nextIndex = getNextFocusedIndexAfterKey(
        e.key,
        focusedIndex,
        filteredChatList.length,
      )
      if (nextIndex !== null) {
        e.preventDefault()
        setFocusedIndex(nextIndex)
        if (!isInSearchInput) {
          titleButtonRefs.current.get(filteredChatList[nextIndex].id)?.focus()
        }
        return
      }

      if (e.key === 'Enter') {
        if (!isInSearchInput && target?.closest?.('button, input')) {
          return
        }
        const targetChat = filteredChatList[focusedIndex]
        if (!targetChat) return
        e.preventDefault()
        void onSelect(targetChat.id)
        setOpen(false)
      }
    },
    [filteredChatList, editingId, focusedIndex, onSelect],
  )

  const emptyMessage = getEmptyChatListMessage(activeTab, searchQuery)

  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <button
          type="button"
          className="clickable-icon"
          aria-label="Chat History"
        >
          {children}
        </button>
      </Popover.Trigger>

      <Popover.Portal>
        <Popover.Content
          className="smtcmp-popover smtcmp-chat-list-dropdown-content"
          collisionPadding={8}
          onKeyDown={handleKeyDown}
          onEscapeKeyDown={(e) => {
            if (editingId !== null) {
              e.preventDefault()
            }
          }}
          onOpenAutoFocus={(e) => {
            e.preventDefault()
            if (searchInputRef.current) {
              searchInputRef.current.focus()
              return
            }
            if (filteredChatList.length === 0) {
              emptyStateRef.current?.focus()
              return
            }
            const currentIndex = filteredChatList.findIndex(
              (chat) => chat.id === currentConversationId,
            )
            const initialIndex = currentIndex === -1 ? 0 : currentIndex
            titleButtonRefs.current
              .get(filteredChatList[initialIndex].id)
              ?.focus()
          }}
        >
          <div className="smtcmp-chat-list-dropdown-header">
            <div className="smtcmp-chat-list-dropdown-search">
              <Search
                size={14}
                aria-hidden="true"
                className="smtcmp-chat-list-dropdown-search-icon"
              />
              <input
                ref={searchInputRef}
                type="search"
                aria-label="Search conversations"
                placeholder="Search chats..."
                value={searchQuery}
                className="smtcmp-chat-list-dropdown-search-input"
                onChange={(e) => {
                  setSearchQuery(e.target.value)
                  setFocusedIndex(0)
                }}
              />
            </div>
            <div
              role="tablist"
              aria-label="Filter conversations"
              className="smtcmp-chat-list-dropdown-tabs"
            >
              {FILTER_TABS.map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={activeTab === tab.id}
                  className={clsx(
                    'smtcmp-chat-list-dropdown-tab',
                    activeTab === tab.id && 'is-active',
                  )}
                  onClick={() => {
                    setActiveTab(tab.id)
                    setFocusedIndex(0)
                  }}
                >
                  {tab.label}
                </button>
              ))}
            </div>
          </div>
          <ul aria-label="Conversations">
            {filteredChatList.length === 0 ? (
              <li
                ref={emptyStateRef}
                tabIndex={-1}
                className="smtcmp-chat-list-dropdown-empty"
              >
                {emptyMessage}
              </li>
            ) : (
              filteredChatList.map((chat, index) => (
                <ChatListItem
                  key={chat.id}
                  title={chat.title}
                  updatedAt={chat.updatedAt}
                  pinned={chat.pinned}
                  archived={chat.archived}
                  isCurrent={chat.id === currentConversationId}
                  isFocused={focusedIndex === index}
                  isEditing={editingId === chat.id}
                  titleButtonRef={(el) => {
                    if (el) {
                      titleButtonRefs.current.set(chat.id, el)
                    } else {
                      titleButtonRefs.current.delete(chat.id)
                    }
                  }}
                  onMouseEnter={() => {
                    setFocusedIndex(index)
                  }}
                  onFocus={() => {
                    setFocusedIndex(index)
                  }}
                  onSelect={async () => {
                    await onSelect(chat.id)
                    setOpen(false)
                  }}
                  onDelete={async () => {
                    pendingDeleteRef.current = { id: chat.id, index }
                    if (editingId === chat.id) {
                      setEditingId(null)
                    }
                    try {
                      const deleted = await onDelete(chat.id)
                      if (deleted === false) {
                        pendingDeleteRef.current = null
                      }
                    } catch (error) {
                      pendingDeleteRef.current = null
                      throw error
                    }
                  }}
                  onStartEdit={() => {
                    setEditingId(chat.id)
                  }}
                  onFinishEdit={async (title) => {
                    await finishConversationRename({
                      title,
                      onUpdateTitle: (trimmedTitle) =>
                        onUpdateTitle(chat.id, trimmedTitle),
                      onCloseEdit: () => setEditingId(null),
                    })
                  }}
                  onCancelEdit={() => {
                    setEditingId(null)
                  }}
                  onTogglePin={
                    onTogglePin
                      ? async () => {
                          await onTogglePin(chat.id)
                        }
                      : undefined
                  }
                  onToggleArchive={
                    onToggleArchive
                      ? async () => {
                          await onToggleArchive(chat.id)
                        }
                      : undefined
                  }
                />
              ))
            )}
          </ul>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  )
}
