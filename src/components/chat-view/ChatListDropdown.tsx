import * as Popover from '@radix-ui/react-popover'
import { clsx } from 'clsx'
import {
  Archive,
  ArchiveRestore,
  Link2,
  ListChecks,
  Pencil,
  Pin,
  PinOff,
  Search,
  Trash2,
  X,
} from 'lucide-react'
import { Notice } from 'obsidian'
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'

import {
  ChatBodySearchMatch,
  ChatBodySearchOptions,
} from '../../database/json/chat/ChatManager'
import { ChatConversationMetadata } from '../../database/json/chat/types'

export type ChatListFilterTab = 'all' | 'pinned' | 'archived'
export const BODY_SEARCH_DEBOUNCE_MS = 150

const EMPTY_BODY_MATCHES: ReadonlyMap<string, ChatBodySearchMatch> = new Map()

type BodySearchResultState = {
  query: string
  tab: ChatListFilterTab
  matches: Map<string, ChatBodySearchMatch>
}

const EMPTY_BODY_SEARCH_STATE: BodySearchResultState = {
  query: '',
  tab: 'all',
  matches: new Map(),
}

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

export function computeRangeSelection(
  list: readonly ChatConversationMetadata[],
  anchorId: string | null,
  targetId: string,
): string[] {
  const targetIndex = list.findIndex((chat) => chat.id === targetId)
  if (targetIndex === -1) return []
  if (!anchorId) return [targetId]
  const anchorIndex = list.findIndex((chat) => chat.id === anchorId)
  if (anchorIndex === -1) return [targetId]
  const start = Math.min(anchorIndex, targetIndex)
  const end = Math.max(anchorIndex, targetIndex)
  return list.slice(start, end + 1).map((chat) => chat.id)
}

export const ChatListItem = memo(function ChatListItem({
  id,
  index,
  title,
  snippet,
  updatedAt,
  referenceNow,
  pinned,
  archived,
  isCurrent,
  isFocused,
  isEditing,
  isMultiSelected,
  isMultiSelectActive,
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
  onCopyLink,
}: {
  id: string
  index: number
  title: string
  snippet?: string
  updatedAt?: number
  referenceNow?: number
  pinned?: boolean
  archived?: boolean
  isCurrent: boolean
  isFocused: boolean
  isEditing: boolean
  isMultiSelected?: boolean
  isMultiSelectActive?: boolean
  onTitleButtonRef?: (id: string, el: HTMLButtonElement | null) => void
  onMouseEnter: (index: number) => void
  onFocus: (index: number) => void
  onSelect: (id: string, e?: React.MouseEvent) => Promise<void>
  onDelete: (id: string, index: number) => Promise<void>
  onStartEdit: (id: string) => void
  onFinishEdit: (id: string, title: string) => Promise<void>
  onCancelEdit: () => void
  onTogglePin?: (id: string) => Promise<void>
  onToggleArchive?: (id: string) => Promise<void>
  onCopyLink?: (id: string) => Promise<void>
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
      className={clsx(
        isFocused && 'selected',
        pinned && 'pinned',
        isMultiSelected && 'is-multi-selected',
      )}
    >
      {isMultiSelectActive && !isEditing && (
        <input
          type="checkbox"
          tabIndex={-1}
          aria-label={`Select ${title}`}
          checked={Boolean(isMultiSelected)}
          onChange={() => {}}
          onClick={(e) => {
            e.stopPropagation()
            void onSelect(id, e)
          }}
          className="smtcmp-chat-list-dropdown-item-checkbox"
        />
      )}
      {isEditing ? (
        <TitleInput
          title={title}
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
            onClick={async (e) => {
              await onSelect(id, e)
            }}
          >
            {title}
          </button>
          {snippet && (
            <span className="smtcmp-chat-list-dropdown-item-snippet">
              {snippet}
            </span>
          )}
          {formattedTimestamp && (
            <span className="smtcmp-chat-list-dropdown-item-timestamp">
              {formattedTimestamp}
            </span>
          )}
        </div>
      )}
      <div className="smtcmp-chat-list-dropdown-item-actions">
        {onCopyLink && (
          <button
            type="button"
            aria-label={`Copy link to ${title}`}
            onClick={async (e) => {
              e.stopPropagation()
              await onCopyLink(id)
            }}
            className="clickable-icon smtcmp-chat-list-dropdown-item-icon"
          >
            <Link2 aria-hidden="true" />
          </button>
        )}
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
  onSearchBodies,
  onBulkArchive,
  onBulkDelete,
  onCopyLink,
  children,
}: {
  chatList: ChatConversationMetadata[]
  currentConversationId: string
  onSelect: (conversationId: string) => Promise<void>
  onDelete: (conversationId: string) => Promise<boolean> | Promise<void>
  onUpdateTitle: (conversationId: string, newTitle: string) => Promise<void>
  onTogglePin?: (conversationId: string) => Promise<void>
  onToggleArchive?: (conversationId: string) => Promise<void>
  onSearchBodies?: (
    query: string,
    options?: ChatBodySearchOptions,
  ) => Promise<Map<string, ChatBodySearchMatch>>
  onBulkArchive?: (
    conversationIds: string[],
    archived: boolean,
  ) => Promise<void>
  onBulkDelete?: (conversationIds: string[]) => Promise<boolean>
  onCopyLink?: (conversationId: string) => Promise<void>
  children: React.ReactNode
}) {
  const [open, setOpen] = useState(false)
  const [openTimestamp, setOpenTimestamp] = useState<number>(() => Date.now())
  const [searchQuery, setSearchQuery] = useState('')
  const [activeTab, setActiveTab] = useState<ChatListFilterTab>('all')
  const [focusedIndex, setFocusedIndex] = useState<number>(0)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [bodySearchState, setBodySearchState] = useState<BodySearchResultState>(
    EMPTY_BODY_SEARCH_STATE,
  )
  const [isSelectionMode, setIsSelectionMode] = useState(false)
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set())
  const [isBulkPending, setIsBulkPending] = useState(false)
  const searchInputRef = useRef<HTMLInputElement>(null)
  const titleButtonRefs = useRef<Map<string, HTMLButtonElement>>(new Map())
  const emptyStateRef = useRef<HTMLLIElement>(null)
  const wasOpenRef = useRef(false)
  const pendingDeleteRef = useRef<{ id: string; index: number } | null>(null)
  const searchRequestIdRef = useRef(0)
  const lastSelectedIdRef = useRef<string | null>(null)

  const trimmedSearchQuery = searchQuery.trim()

  const tabChatList = useMemo(
    () => filterChatList(chatList, { query: '', tab: activeTab }),
    [chatList, activeTab],
  )

  const titleMatchedChatList = useMemo(
    () => filterChatList(chatList, { query: searchQuery, tab: activeTab }),
    [chatList, searchQuery, activeTab],
  )

  const nonTitleCandidateIds = useMemo(() => {
    if (trimmedSearchQuery.length === 0) return []
    const titleMatchedIds = new Set(titleMatchedChatList.map((chat) => chat.id))
    return tabChatList
      .filter((chat) => !titleMatchedIds.has(chat.id))
      .map((chat) => chat.id)
  }, [tabChatList, titleMatchedChatList, trimmedSearchQuery])

  const activeBodyMatches = useMemo(() => {
    if (
      trimmedSearchQuery.length === 0 ||
      bodySearchState.query !== trimmedSearchQuery ||
      bodySearchState.tab !== activeTab
    ) {
      return EMPTY_BODY_MATCHES
    }
    return bodySearchState.matches
  }, [trimmedSearchQuery, activeTab, bodySearchState])

  const filteredChatList = useMemo(() => {
    if (trimmedSearchQuery.length === 0 || activeBodyMatches.size === 0) {
      return titleMatchedChatList
    }
    const titleMatchedIds = new Set(titleMatchedChatList.map((chat) => chat.id))
    const bodyMatchedChats = tabChatList.filter(
      (chat) => !titleMatchedIds.has(chat.id) && activeBodyMatches.has(chat.id),
    )
    if (bodyMatchedChats.length === 0) {
      return titleMatchedChatList
    }
    return [...titleMatchedChatList, ...bodyMatchedChats]
  }, [tabChatList, titleMatchedChatList, trimmedSearchQuery, activeBodyMatches])

  const filteredChatListRef = useRef(filteredChatList)
  filteredChatListRef.current = filteredChatList
  const isSelectionModeRef = useRef(isSelectionMode)
  isSelectionModeRef.current = isSelectionMode
  const selectedIdsRef = useRef(selectedIds)
  selectedIdsRef.current = selectedIds

  const isMultiSelectActive = isSelectionMode || selectedIds.size > 0

  useEffect(() => {
    if (
      !open ||
      trimmedSearchQuery.length === 0 ||
      !onSearchBodies ||
      nonTitleCandidateIds.length === 0
    ) {
      searchRequestIdRef.current += 1
      setBodySearchState((prev) =>
        prev.matches.size === 0 && prev.query === ''
          ? prev
          : EMPTY_BODY_SEARCH_STATE,
      )
      return
    }

    const requestId = ++searchRequestIdRef.current
    const controller = new AbortController()
    setBodySearchState((prev) =>
      prev.query === trimmedSearchQuery && prev.tab === activeTab
        ? prev
        : EMPTY_BODY_SEARCH_STATE,
    )
    const timeoutId = setTimeout(() => {
      void (async () => {
        try {
          const matches = await onSearchBodies(trimmedSearchQuery, {
            candidateIds: nonTitleCandidateIds,
            signal: controller.signal,
          })
          if (
            controller.signal.aborted ||
            searchRequestIdRef.current !== requestId
          ) {
            return
          }
          setBodySearchState({
            query: trimmedSearchQuery,
            tab: activeTab,
            matches,
          })
        } catch (error) {
          if (
            !controller.signal.aborted &&
            searchRequestIdRef.current === requestId
          ) {
            console.error('Failed to search chat bodies', error)
            setBodySearchState(EMPTY_BODY_SEARCH_STATE)
          }
        }
      })()
    }, BODY_SEARCH_DEBOUNCE_MS)

    return () => {
      clearTimeout(timeoutId)
      controller.abort()
    }
  }, [
    open,
    trimmedSearchQuery,
    activeTab,
    onSearchBodies,
    nonTitleCandidateIds,
  ])

  useEffect(() => {
    if (open && !wasOpenRef.current) {
      setOpenTimestamp(Date.now())
      setSearchQuery('')
      setActiveTab('all')
      setBodySearchState(EMPTY_BODY_SEARCH_STATE)
      setIsSelectionMode(false)
      setSelectedIds(new Set())
      lastSelectedIdRef.current = null
      const activeChats = filterChatList(chatList, { query: '', tab: 'all' })
      const currentIndex = activeChats.findIndex(
        (chat) => chat.id === currentConversationId,
      )
      setFocusedIndex(currentIndex === -1 ? 0 : currentIndex)
      setEditingId(null)
      pendingDeleteRef.current = null
    } else if (!open && wasOpenRef.current) {
      searchRequestIdRef.current += 1
      setBodySearchState(EMPTY_BODY_SEARCH_STATE)
      setIsSelectionMode(false)
      setSelectedIds(new Set())
      lastSelectedIdRef.current = null
    }
    wasOpenRef.current = open
  }, [open, chatList, currentConversationId])

  useEffect(() => {
    setSelectedIds((prev) => {
      if (prev.size === 0) return prev
      const validIds = new Set(filteredChatList.map((chat) => chat.id))
      const next = new Set<string>()
      for (const id of prev) {
        if (validIds.has(id)) {
          next.add(id)
        }
      }
      return next.size === prev.size ? prev : next
    })
  }, [filteredChatList])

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
    async (id: string, e?: React.MouseEvent) => {
      const isToggleModifier = Boolean(e?.metaKey || e?.ctrlKey)
      const isRangeModifier = Boolean(e?.shiftKey)

      if (isRangeModifier) {
        const rangeIds = computeRangeSelection(
          filteredChatListRef.current,
          lastSelectedIdRef.current,
          id,
        )
        setSelectedIds((prev) => {
          const next = new Set(prev)
          for (const rangeId of rangeIds) {
            next.add(rangeId)
          }
          return next
        })
        if (!lastSelectedIdRef.current) {
          lastSelectedIdRef.current = id
        }
        return
      }

      if (
        isToggleModifier ||
        isSelectionModeRef.current ||
        selectedIdsRef.current.size > 0
      ) {
        setSelectedIds((prev) => {
          const next = new Set(prev)
          if (next.has(id)) {
            next.delete(id)
          } else {
            next.add(id)
          }
          return next
        })
        lastSelectedIdRef.current = id
        return
      }

      await onSelect(id)
      setOpen(false)
    },
    [onSelect],
  )

  const handleClearSelection = useCallback(() => {
    setSelectedIds(new Set())
    setIsSelectionMode(false)
    lastSelectedIdRef.current = null
  }, [])

  const handleToggleSelectionMode = useCallback(() => {
    setIsSelectionMode((prev) => {
      if (prev) {
        setSelectedIds(new Set())
        lastSelectedIdRef.current = null
      }
      return !prev
    })
  }, [])

  const handleBulkArchive = useCallback(async () => {
    if (!onBulkArchive || selectedIdsRef.current.size === 0) return
    const visibleIds = new Set(
      filteredChatListRef.current.map((chat) => chat.id),
    )
    const ids = Array.from(selectedIdsRef.current).filter((id) =>
      visibleIds.has(id),
    )
    if (ids.length === 0) return
    const shouldArchive = activeTab !== 'archived'
    setIsBulkPending(true)
    try {
      await onBulkArchive(ids, shouldArchive)
      setSelectedIds(new Set())
      setIsSelectionMode(false)
      lastSelectedIdRef.current = null
    } finally {
      setIsBulkPending(false)
    }
  }, [activeTab, onBulkArchive])

  const handleBulkDelete = useCallback(async () => {
    if (!onBulkDelete || selectedIdsRef.current.size === 0) return
    const visibleIds = new Set(
      filteredChatListRef.current.map((chat) => chat.id),
    )
    const ids = Array.from(selectedIdsRef.current).filter((id) =>
      visibleIds.has(id),
    )
    if (ids.length === 0) return
    setIsBulkPending(true)
    try {
      const deleted = await onBulkDelete(ids)
      if (deleted) {
        setSelectedIds(new Set())
        setIsSelectionMode(false)
        lastSelectedIdRef.current = null
      }
    } finally {
      setIsBulkPending(false)
    }
  }, [onBulkDelete])

  const handleDeleteChat = useCallback(
    async (id: string, index: number) => {
      pendingDeleteRef.current = { id, index }
      setEditingId((current) => (current === id ? null : current))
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
    setEditingId(id)
  }, [])

  const handleFinishEdit = useCallback(
    async (id: string, title: string) => {
      await finishConversationRename({
        title,
        onUpdateTitle: (trimmedTitle) => onUpdateTitle(id, trimmedTitle),
        onCloseEdit: () => setEditingId(null),
      })
    },
    [onUpdateTitle],
  )

  const handleCancelEdit = useCallback(() => {
    setEditingId(null)
  }, [])

  const emptyMessage =
    chatList.length === 0 && activeTab === 'all' && searchQuery.trim() === ''
      ? 'No conversations'
      : 'No matching conversations'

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
              return
            }
            if (isSelectionMode || selectedIds.size > 0) {
              e.preventDefault()
              handleClearSelection()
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
            <div className="smtcmp-chat-list-dropdown-search-row">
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
              <button
                type="button"
                aria-label="Select conversations"
                aria-pressed={isSelectionMode}
                className={clsx(
                  'clickable-icon smtcmp-chat-list-dropdown-select-toggle',
                  isSelectionMode && 'is-active',
                )}
                onClick={handleToggleSelectionMode}
              >
                <ListChecks size={14} aria-hidden="true" />
              </button>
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
                    setSelectedIds(new Set())
                    lastSelectedIdRef.current = null
                    setFocusedIndex(0)
                  }}
                >
                  {tab.label}
                </button>
              ))}
            </div>
            {selectedIds.size > 0 && (
              <div
                className="smtcmp-chat-list-dropdown-bulk-bar"
                role="toolbar"
                aria-label="Bulk conversation actions"
              >
                <span className="smtcmp-chat-list-dropdown-bulk-count">
                  {selectedIds.size} selected
                </span>
                <div className="smtcmp-chat-list-dropdown-bulk-actions">
                  {onBulkArchive && (
                    <button
                      type="button"
                      disabled={isBulkPending}
                      className="smtcmp-chat-list-dropdown-bulk-btn"
                      onClick={() => {
                        void handleBulkArchive()
                      }}
                    >
                      {activeTab === 'archived' ? (
                        <>
                          <ArchiveRestore size={13} aria-hidden="true" />
                          <span>Unarchive</span>
                        </>
                      ) : (
                        <>
                          <Archive size={13} aria-hidden="true" />
                          <span>Archive</span>
                        </>
                      )}
                    </button>
                  )}
                  {onBulkDelete && (
                    <button
                      type="button"
                      disabled={isBulkPending}
                      className="smtcmp-chat-list-dropdown-bulk-btn is-danger"
                      onClick={() => {
                        void handleBulkDelete()
                      }}
                    >
                      <Trash2 size={13} aria-hidden="true" />
                      <span>Delete</span>
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={isBulkPending}
                    aria-label="Clear selection"
                    className="clickable-icon smtcmp-chat-list-dropdown-bulk-clear"
                    onClick={handleClearSelection}
                  >
                    <X size={13} aria-hidden="true" />
                  </button>
                </div>
              </div>
            )}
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
                  id={chat.id}
                  index={index}
                  title={chat.title}
                  snippet={activeBodyMatches.get(chat.id)?.snippet}
                  updatedAt={chat.updatedAt}
                  referenceNow={openTimestamp}
                  pinned={chat.pinned}
                  archived={chat.archived}
                  isCurrent={chat.id === currentConversationId}
                  isFocused={focusedIndex === index}
                  isEditing={editingId === chat.id}
                  isMultiSelected={selectedIds.has(chat.id)}
                  isMultiSelectActive={isMultiSelectActive}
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
                  onCopyLink={onCopyLink}
                />
              ))
            )}
          </ul>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  )
})
