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
import {
  memo,
  useCallback,
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react'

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
  value: controlledValue,
  onChange,
  onSubmit,
  onCancel,
  onBlurCancel,
  selectOnMount = true,
}: {
  title: string
  value?: string
  onChange?: (value: string) => void
  onSubmit: (title: string) => Promise<void>
  onCancel: () => void
  onBlurCancel?: () => void
  selectOnMount?: boolean
}) {
  const [uncontrolledValue, setUncontrolledValue] = useState(title)
  const isControlled = controlledValue !== undefined
  const value = isControlled ? controlledValue : uncontrolledValue
  const inputRef = useRef<HTMLInputElement>(null)
  const finishedRef = useRef(false)
  const selectOnMountRef = useRef(selectOnMount)

  useEffect(() => {
    if (inputRef.current) {
      inputRef.current.focus()
      if (selectOnMountRef.current) {
        inputRef.current.select?.()
        inputRef.current.scrollLeft = 0
      }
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
      onChange={(e) => {
        const nextValue = e.target.value
        if (!isControlled) {
          setUncontrolledValue(nextValue)
        }
        onChange?.(nextValue)
      }}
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

export const ChatListItem = memo(function ChatListItem({
  id,
  index,
  title,
  updatedAt,
  referenceNow,
  pinned,
  archived,
  isCurrent,
  isFocused,
  isEditing,
  editingTitle,
  onEditingTitleChange,
  onTitleButtonRef,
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
  id: string
  index: number
  title: string
  updatedAt?: number
  referenceNow?: number
  pinned?: boolean
  archived?: boolean
  isCurrent: boolean
  isFocused: boolean
  isEditing: boolean
  editingTitle?: string
  onEditingTitleChange?: (value: string) => void
  onTitleButtonRef?: (id: string, el: HTMLButtonElement | null) => void
  onMouseEnter: (index: number) => void
  onFocus: (index: number) => void
  onSelect: (id: string) => Promise<void>
  onDelete: (id: string, index: number) => Promise<void>
  onStartEdit: (id: string) => void
  onFinishEdit: (id: string, title: string) => Promise<void>
  onCancelEdit: () => void
  onTogglePin?: (id: string) => Promise<void>
  onToggleArchive?: (id: string) => Promise<void>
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
      onTitleButtonRef?.(id, el)
    },
    [id, onTitleButtonRef],
  )

  const formattedTimestamp = useMemo(
    () =>
      updatedAt !== undefined
        ? formatChatTimestamp(updatedAt, referenceNow)
        : '',
    [updatedAt, referenceNow],
  )

  return (
    <li
      ref={itemRef}
      onMouseEnter={() => onMouseEnter(index)}
      onFocus={() => onFocus(index)}
      className={clsx(isFocused && 'selected', pinned && 'pinned')}
    >
      {isEditing ? (
        <TitleInput
          title={title}
          value={editingTitle}
          onChange={onEditingTitleChange}
          selectOnMount={editingTitle === undefined || editingTitle === title}
          onSubmit={async (newTitle) => {
            restoreFocusTargetRef.current = 'title'
            await onFinishEdit(id, newTitle)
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
            onClick={async () => {
              await onSelect(id)
            }}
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
              await onTogglePin(id)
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
              await onToggleArchive(id)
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
            onStartEdit(id)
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
            await onDelete(id, index)
          }}
          className="clickable-icon smtcmp-chat-list-dropdown-item-icon"
        >
          <Trash2 aria-hidden="true" />
        </button>
      </div>
    </li>
  )
})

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

export const DEFAULT_VIEWPORT_HEIGHT = 200
export const DEFAULT_ROW_HEIGHT = 40
export const VIRTUAL_OVERSCAN = 6
export const VIRTUALIZATION_THRESHOLD = 20

export function computeVirtualWindow({
  totalCount,
  scrollTop,
  viewportHeight,
  rowHeight,
  overscan = VIRTUAL_OVERSCAN,
}: {
  totalCount: number
  scrollTop: number
  viewportHeight: number
  rowHeight: number
  overscan?: number
}): {
  startIndex: number
  endIndex: number
  topSpacerHeight: number
  bottomSpacerHeight: number
} {
  if (totalCount === 0) {
    return {
      startIndex: 0,
      endIndex: 0,
      topSpacerHeight: 0,
      bottomSpacerHeight: 0,
    }
  }

  if (totalCount <= VIRTUALIZATION_THRESHOLD) {
    return {
      startIndex: 0,
      endIndex: totalCount,
      topSpacerHeight: 0,
      bottomSpacerHeight: 0,
    }
  }

  const safeRowHeight = rowHeight > 0 ? rowHeight : DEFAULT_ROW_HEIGHT
  const safeViewportHeight =
    viewportHeight > 0 ? viewportHeight : DEFAULT_VIEWPORT_HEIGHT
  const maxScrollTop = Math.max(
    0,
    totalCount * safeRowHeight - safeViewportHeight,
  )
  const clampedScrollTop = Math.max(0, Math.min(scrollTop, maxScrollTop))

  const visibleStart = Math.floor(clampedScrollTop / safeRowHeight)
  const visibleEnd = Math.ceil(
    (clampedScrollTop + safeViewportHeight) / safeRowHeight,
  )

  const startIndex = Math.max(0, visibleStart - overscan)
  const endIndex = Math.min(totalCount, visibleEnd + overscan)

  return {
    startIndex,
    endIndex,
    topSpacerHeight: startIndex * safeRowHeight,
    bottomSpacerHeight: Math.max(0, totalCount - endIndex) * safeRowHeight,
  }
}

export function getScrollTopForIndex({
  index,
  totalCount,
  scrollTop,
  viewportHeight,
  rowHeight,
  align = 'nearest',
}: {
  index: number
  totalCount: number
  scrollTop: number
  viewportHeight: number
  rowHeight: number
  align?: 'nearest' | 'center'
}): number {
  if (totalCount <= 0) return 0
  const safeRowHeight = rowHeight > 0 ? rowHeight : DEFAULT_ROW_HEIGHT
  const safeViewportHeight =
    viewportHeight > 0 ? viewportHeight : DEFAULT_VIEWPORT_HEIGHT
  const maxScrollTop = Math.max(
    0,
    totalCount * safeRowHeight - safeViewportHeight,
  )
  const clampedIndex = Math.max(0, Math.min(index, totalCount - 1))
  const itemTop = clampedIndex * safeRowHeight
  const itemBottom = itemTop + safeRowHeight

  if (align === 'center') {
    const centered =
      itemTop - Math.max(0, (safeViewportHeight - safeRowHeight) / 2)
    return Math.max(0, Math.min(centered, maxScrollTop))
  }

  if (itemTop < scrollTop) {
    return Math.max(0, Math.min(itemTop, maxScrollTop))
  }
  if (itemBottom > scrollTop + safeViewportHeight) {
    return Math.max(0, Math.min(itemBottom - safeViewportHeight, maxScrollTop))
  }
  return Math.max(0, Math.min(scrollTop, maxScrollTop))
}

const FILTER_TABS: { id: ChatListFilterTab; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'pinned', label: 'Pinned' },
  { id: 'archived', label: 'Archived' },
]

export const ChatListDropdown = memo(function ChatListDropdown({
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
  const [openTimestamp, setOpenTimestamp] = useState<number>(() => Date.now())
  const [searchQuery, setSearchQuery] = useState('')
  const deferredSearchQuery = useDeferredValue(searchQuery)
  const [activeTab, setActiveTab] = useState<ChatListFilterTab>('all')
  const [focusedIndex, setFocusedIndex] = useState<number>(0)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [editingDraft, setEditingDraft] = useState<string>('')
  const [scrollTop, setScrollTop] = useState<number>(0)
  const [viewportHeight, setViewportHeight] = useState<number>(
    DEFAULT_VIEWPORT_HEIGHT,
  )
  const [rowHeight, setRowHeight] = useState<number>(DEFAULT_ROW_HEIGHT)

  const listRef = useRef<HTMLUListElement>(null)
  const searchInputRef = useRef<HTMLInputElement>(null)
  const titleButtonRefs = useRef<Map<string, HTMLButtonElement>>(new Map())
  const emptyStateRef = useRef<HTMLLIElement>(null)
  const pendingDeleteRef = useRef<{ id: string; index: number } | null>(null)
  const pendingFocusIdRef = useRef<string | null>(null)
  const pendingScrollTopRef = useRef<number | null>(null)
  const chatListRef = useRef(chatList)
  chatListRef.current = chatList
  const searchQueryRef = useRef(searchQuery)
  searchQueryRef.current = searchQuery
  const editingIdRef = useRef<string | null>(editingId)
  editingIdRef.current = editingId
  const scrollTopRef = useRef<number>(scrollTop)
  scrollTopRef.current = scrollTop

  const filteredChatList = useMemo(
    () =>
      filterChatList(chatList, { query: deferredSearchQuery, tab: activeTab }),
    [chatList, deferredSearchQuery, activeTab],
  )

  const { startIndex, endIndex, topSpacerHeight, bottomSpacerHeight } = useMemo(
    () =>
      computeVirtualWindow({
        totalCount: filteredChatList.length,
        scrollTop,
        viewportHeight,
        rowHeight,
      }),
    [filteredChatList.length, scrollTop, viewportHeight, rowHeight],
  )

  const visibleChats = useMemo(
    () => filteredChatList.slice(startIndex, endIndex),
    [filteredChatList, startIndex, endIndex],
  )

  const handleOpenChange = useCallback(
    (nextOpen: boolean) => {
      if (nextOpen && !open) {
        const activeChats = filterChatList(chatList, { query: '', tab: 'all' })
        const currentIndex = activeChats.findIndex(
          (chat) => chat.id === currentConversationId,
        )
        const initialIndex = currentIndex === -1 ? 0 : currentIndex
        const initialScrollTop =
          activeChats.length > VIRTUALIZATION_THRESHOLD
            ? getScrollTopForIndex({
                index: initialIndex,
                totalCount: activeChats.length,
                scrollTop: 0,
                viewportHeight,
                rowHeight,
                align: 'center',
              })
            : 0
        setOpenTimestamp(Date.now())
        searchQueryRef.current = ''
        setSearchQuery('')
        setActiveTab('all')
        setFocusedIndex(initialIndex)
        setEditingId(null)
        setEditingDraft('')
        setScrollTop(initialScrollTop)
        pendingScrollTopRef.current = initialScrollTop
        pendingDeleteRef.current = null
        pendingFocusIdRef.current = null
      } else if (!nextOpen) {
        setEditingId(null)
        setEditingDraft('')
        pendingDeleteRef.current = null
        pendingFocusIdRef.current = null
      }
      setOpen(nextOpen)
    },
    [open, chatList, currentConversationId, viewportHeight, rowHeight],
  )

  useEffect(() => {
    if (!open || pendingScrollTopRef.current === null) return
    const listEl = listRef.current
    if (!listEl) return
    const targetScrollTop = pendingScrollTopRef.current
    pendingScrollTopRef.current = null
    if (listEl.scrollTop !== targetScrollTop) {
      listEl.scrollTop = targetScrollTop
    }
  }, [open, scrollTop])

  useEffect(() => {
    if (!open || filteredChatList.length === 0) return
    const listEl = listRef.current
    if (!listEl) return

    const measuredViewportHeight = listEl.clientHeight ?? 0
    if (
      measuredViewportHeight > 0 &&
      measuredViewportHeight !== viewportHeight
    ) {
      setViewportHeight(measuredViewportHeight)
    }

    const childElements = Array.from(listEl.children ?? [])
    const firstRowEl = childElements.find((child) => {
      const className =
        typeof (child as HTMLElement).className === 'string'
          ? (child as HTMLElement).className
          : ''
      return (
        !className.includes('smtcmp-chat-list-dropdown-spacer') &&
        !className.includes('smtcmp-chat-list-dropdown-empty')
      )
    }) as HTMLElement | undefined

    const measuredRowHeight =
      firstRowEl?.getBoundingClientRect?.().height ||
      firstRowEl?.offsetHeight ||
      0
    if (measuredRowHeight > 0 && Math.abs(measuredRowHeight - rowHeight) >= 1) {
      setRowHeight(measuredRowHeight)
    }
  }, [open, filteredChatList.length, startIndex, viewportHeight, rowHeight])

  useEffect(() => {
    if (!open) return
    const pendingFocusId = pendingFocusIdRef.current
    if (!pendingFocusId) return
    const targetButton = titleButtonRefs.current.get(pendingFocusId)
    if (targetButton) {
      pendingFocusIdRef.current = null
      targetButton.focus()
    }
  }, [open, startIndex, endIndex, filteredChatList])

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
        setScrollTop(0)
        pendingScrollTopRef.current = 0
        pendingFocusIdRef.current = null
        emptyStateRef.current?.focus()
      } else {
        const nextIndex = getClampedIndexAfterDelete(
          pendingDelete.index,
          filteredChatList.length,
        )
        const nextChat = filteredChatList[nextIndex]
        setFocusedIndex(nextIndex)
        const nextScrollTop =
          filteredChatList.length > VIRTUALIZATION_THRESHOLD
            ? getScrollTopForIndex({
                index: nextIndex,
                totalCount: filteredChatList.length,
                scrollTop: scrollTopRef.current,
                viewportHeight,
                rowHeight,
                align: 'nearest',
              })
            : 0
        if (nextScrollTop !== scrollTopRef.current) {
          pendingScrollTopRef.current = nextScrollTop
          setScrollTop(nextScrollTop)
        }
        const targetButton = titleButtonRefs.current.get(nextChat.id)
        if (targetButton) {
          pendingFocusIdRef.current = null
          targetButton.focus()
        } else {
          pendingFocusIdRef.current = nextChat.id
        }
      }
      return
    }

    if (filteredChatList.length === 0) {
      setFocusedIndex(0)
    } else if (focusedIndex >= filteredChatList.length) {
      setFocusedIndex(filteredChatList.length - 1)
    }
  }, [open, filteredChatList, focusedIndex, viewportHeight, rowHeight])

  const handleListScroll = useCallback((e: React.UIEvent<HTMLUListElement>) => {
    const nextScrollTop = e.currentTarget.scrollTop
    setScrollTop((prev) => (prev === nextScrollTop ? prev : nextScrollTop))
  }, [])

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (editingId !== null) return
      if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown' && e.key !== 'Enter') {
        return
      }

      const latestQuery = searchQueryRef.current
      const currentFilteredList =
        latestQuery === deferredSearchQuery
          ? filteredChatList
          : filterChatList(chatList, { query: latestQuery, tab: activeTab })

      if (currentFilteredList.length === 0) return

      const target = e.target as HTMLElement | null
      const isInSearchInput = Boolean(
        target?.closest?.('.smtcmp-chat-list-dropdown-search-input'),
      )

      const effectiveFocusedIndex =
        latestQuery !== searchQuery
          ? 0
          : Math.min(focusedIndex, currentFilteredList.length - 1)

      const nextIndex = getNextFocusedIndexAfterKey(
        e.key,
        effectiveFocusedIndex,
        currentFilteredList.length,
      )
      if (nextIndex !== null) {
        e.preventDefault()
        setFocusedIndex(nextIndex)
        if (currentFilteredList.length > VIRTUALIZATION_THRESHOLD) {
          const nextScrollTop = getScrollTopForIndex({
            index: nextIndex,
            totalCount: currentFilteredList.length,
            scrollTop: scrollTopRef.current,
            viewportHeight,
            rowHeight,
            align: 'nearest',
          })
          if (nextScrollTop !== scrollTopRef.current) {
            pendingScrollTopRef.current = nextScrollTop
            setScrollTop(nextScrollTop)
          }
        }
        if (!isInSearchInput) {
          const nextChat = currentFilteredList[nextIndex]
          const targetButton = titleButtonRefs.current.get(nextChat.id)
          if (targetButton) {
            pendingFocusIdRef.current = null
            targetButton.focus()
          } else {
            pendingFocusIdRef.current = nextChat.id
          }
        }
        return
      }

      if (e.key === 'Enter') {
        if (!isInSearchInput && target?.closest?.('button, input')) {
          return
        }
        const targetChat = currentFilteredList[effectiveFocusedIndex]
        if (!targetChat) return
        e.preventDefault()
        void onSelect(targetChat.id)
        setOpen(false)
      }
    },
    [
      chatList,
      activeTab,
      searchQuery,
      deferredSearchQuery,
      filteredChatList,
      editingId,
      focusedIndex,
      onSelect,
      viewportHeight,
      rowHeight,
    ],
  )

  const handleTitleButtonRef = useCallback(
    (id: string, el: HTMLButtonElement | null) => {
      if (el) {
        titleButtonRefs.current.set(id, el)
      } else {
        titleButtonRefs.current.delete(id)
      }
    },
    [],
  )

  const handleFocusIndex = useCallback((index: number) => {
    setFocusedIndex(index)
  }, [])

  const handleSelectChat = useCallback(
    async (id: string) => {
      await onSelect(id)
      setOpen(false)
    },
    [onSelect],
  )

  const handleDeleteChat = useCallback(
    async (id: string, index: number) => {
      pendingDeleteRef.current = { id, index }
      if (editingIdRef.current === id) {
        setEditingId(null)
        setEditingDraft('')
      }
      try {
        const deleted = await onDelete(id)
        if (deleted === false) {
          pendingDeleteRef.current = null
        }
      } catch (error) {
        pendingDeleteRef.current = null
        throw error
      }
    },
    [onDelete],
  )

  const handleStartEdit = useCallback((id: string) => {
    const targetChat = chatListRef.current.find((chat) => chat.id === id)
    setEditingId(id)
    setEditingDraft(targetChat?.title ?? '')
  }, [])

  const handleChangeEditDraft = useCallback((nextDraft: string) => {
    setEditingDraft(nextDraft)
  }, [])

  const handleFinishEdit = useCallback(
    async (id: string, title: string) => {
      await finishConversationRename({
        title,
        onUpdateTitle: (trimmedTitle) => onUpdateTitle(id, trimmedTitle),
        onCloseEdit: () => {
          setEditingId(null)
          setEditingDraft('')
        },
      })
    },
    [onUpdateTitle],
  )

  const handleCancelEdit = useCallback(() => {
    setEditingId(null)
    setEditingDraft('')
  }, [])

  const emptyMessage =
    chatList.length === 0 &&
    activeTab === 'all' &&
    deferredSearchQuery.trim() === ''
      ? 'No conversations'
      : 'No matching conversations'

  return (
    <Popover.Root open={open} onOpenChange={handleOpenChange}>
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
                  const nextQuery = e.target.value
                  searchQueryRef.current = nextQuery
                  setSearchQuery(nextQuery)
                  setFocusedIndex(0)
                  setScrollTop(0)
                  pendingScrollTopRef.current = 0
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
                    setScrollTop(0)
                    pendingScrollTopRef.current = 0
                  }}
                >
                  {tab.label}
                </button>
              ))}
            </div>
          </div>
          <ul
            ref={listRef}
            aria-label="Conversations"
            onScroll={handleListScroll}
          >
            {filteredChatList.length === 0 ? (
              <li
                ref={emptyStateRef}
                tabIndex={-1}
                className="smtcmp-chat-list-dropdown-empty"
              >
                {emptyMessage}
              </li>
            ) : (
              <>
                {topSpacerHeight > 0 && (
                  <li
                    aria-hidden="true"
                    className="smtcmp-chat-list-dropdown-spacer"
                    style={{ height: `${topSpacerHeight}px` }}
                  />
                )}
                {visibleChats.map((chat, offset) => {
                  const index = startIndex + offset
                  return (
                    <ChatListItem
                      key={chat.id}
                      id={chat.id}
                      index={index}
                      title={chat.title}
                      updatedAt={chat.updatedAt}
                      referenceNow={openTimestamp}
                      pinned={chat.pinned}
                      archived={chat.archived}
                      isCurrent={chat.id === currentConversationId}
                      isFocused={focusedIndex === index}
                      isEditing={editingId === chat.id}
                      editingTitle={
                        editingId === chat.id ? editingDraft : undefined
                      }
                      onEditingTitleChange={handleChangeEditDraft}
                      onTitleButtonRef={handleTitleButtonRef}
                      onMouseEnter={handleFocusIndex}
                      onFocus={handleFocusIndex}
                      onSelect={handleSelectChat}
                      onDelete={handleDeleteChat}
                      onStartEdit={handleStartEdit}
                      onFinishEdit={handleFinishEdit}
                      onCancelEdit={handleCancelEdit}
                      onTogglePin={onTogglePin}
                      onToggleArchive={onToggleArchive}
                    />
                  )
                })}
                {bottomSpacerHeight > 0 && (
                  <li
                    aria-hidden="true"
                    className="smtcmp-chat-list-dropdown-spacer"
                    style={{ height: `${bottomSpacerHeight}px` }}
                  />
                )}
              </>
            )}
          </ul>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  )
})
