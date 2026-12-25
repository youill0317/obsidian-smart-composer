import * as Popover from '@radix-ui/react-popover'
import { Pencil, Trash2 } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'

import { ChatConversationMetadata } from '../../database/json/chat/types'

export function handleTitleInputKeyDown(
  e: Pick<React.KeyboardEvent, 'key' | 'preventDefault' | 'stopPropagation'>,
  value: string,
  onSubmit: (title: string) => Promise<void>,
  onCancel: () => void,
) {
  e.stopPropagation()
  if (e.key === 'Enter') {
    e.preventDefault()
    void onSubmit(value)
  } else if (e.key === 'Escape') {
    e.preventDefault()
    onCancel()
  }
}

export function TitleInput({
  title,
  onSubmit,
  onCancel,
}: {
  title: string
  onSubmit: (title: string) => Promise<void>
  onCancel: () => void
}) {
  const [value, setValue] = useState(title)
  const inputRef = useRef<HTMLInputElement>(null)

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
      onKeyDown={(e) => handleTitleInputKeyDown(e, value, onSubmit, onCancel)}
      maxLength={100}
    />
  )
}

export function ChatListItem({
  title,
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
}: {
  title: string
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

  return (
    <li
      ref={itemRef}
      onMouseEnter={onMouseEnter}
      onFocus={onFocus}
      className={isFocused ? 'selected' : ''}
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
        />
      ) : (
        <button
          ref={setTitleButtonElement}
          type="button"
          className="smtcmp-chat-list-dropdown-item-title"
          aria-current={isCurrent ? 'true' : undefined}
          onClick={onSelect}
        >
          {title}
        </button>
      )}
      <div className="smtcmp-chat-list-dropdown-item-actions">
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
            await onDelete()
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

export function ChatListDropdown({
  chatList,
  currentConversationId,
  onSelect,
  onDelete,
  onUpdateTitle,
  children,
}: {
  chatList: ChatConversationMetadata[]
  currentConversationId: string
  onSelect: (conversationId: string) => Promise<void>
  onDelete: (conversationId: string) => Promise<void>
  onUpdateTitle: (conversationId: string, newTitle: string) => Promise<void>
  children: React.ReactNode
}) {
  const [open, setOpen] = useState(false)
  const [focusedIndex, setFocusedIndex] = useState<number>(0)
  const [editingId, setEditingId] = useState<string | null>(null)
  const titleButtonRefs = useRef<Map<string, HTMLButtonElement>>(new Map())
  const emptyStateRef = useRef<HTMLLIElement>(null)
  const wasOpenRef = useRef(false)
  const pendingDeleteRef = useRef<{ id: string; index: number } | null>(null)

  useEffect(() => {
    if (open && !wasOpenRef.current) {
      const currentIndex = chatList.findIndex(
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
      !chatList.some((chat) => chat.id === pendingDelete.id)
    ) {
      pendingDeleteRef.current = null
      if (chatList.length === 0) {
        setFocusedIndex(0)
        emptyStateRef.current?.focus()
      } else {
        const nextIndex = getClampedIndexAfterDelete(
          pendingDelete.index,
          chatList.length,
        )
        setFocusedIndex(nextIndex)
        titleButtonRefs.current.get(chatList[nextIndex].id)?.focus()
      }
      return
    }

    if (chatList.length === 0) {
      setFocusedIndex(0)
    } else if (focusedIndex >= chatList.length) {
      setFocusedIndex(chatList.length - 1)
    }
  }, [open, chatList, focusedIndex])

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (chatList.length === 0 || editingId !== null) return

      const nextIndex = getNextFocusedIndexAfterKey(
        e.key,
        focusedIndex,
        chatList.length,
      )
      if (nextIndex !== null) {
        e.preventDefault()
        setFocusedIndex(nextIndex)
        titleButtonRefs.current.get(chatList[nextIndex].id)?.focus()
        return
      }

      if (e.key === 'Enter') {
        const target = e.target as HTMLElement | null
        if (target?.closest?.('button, input')) {
          return
        }
        const targetChat = chatList[focusedIndex]
        if (!targetChat) return
        e.preventDefault()
        onSelect(targetChat.id)
        setOpen(false)
      }
    },
    [chatList, editingId, focusedIndex, onSelect],
  )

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
          onKeyDown={handleKeyDown}
          onEscapeKeyDown={(e) => {
            if (editingId !== null) {
              e.preventDefault()
            }
          }}
          onOpenAutoFocus={(e) => {
            e.preventDefault()
            if (chatList.length === 0) {
              emptyStateRef.current?.focus()
              return
            }
            const currentIndex = chatList.findIndex(
              (chat) => chat.id === currentConversationId,
            )
            const initialIndex = currentIndex === -1 ? 0 : currentIndex
            titleButtonRefs.current.get(chatList[initialIndex].id)?.focus()
          }}
        >
          <ul aria-label="Conversations">
            {chatList.length === 0 ? (
              <li
                ref={emptyStateRef}
                tabIndex={-1}
                className="smtcmp-chat-list-dropdown-empty"
              >
                No conversations
              </li>
            ) : (
              chatList.map((chat, index) => (
                <ChatListItem
                  key={chat.id}
                  title={chat.title}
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
                      await onDelete(chat.id)
                    } catch (error) {
                      pendingDeleteRef.current = null
                      throw error
                    }
                  }}
                  onStartEdit={() => {
                    setEditingId(chat.id)
                  }}
                  onFinishEdit={async (title) => {
                    await onUpdateTitle(chat.id, title)
                    setEditingId(null)
                  }}
                  onCancelEdit={() => {
                    setEditingId(null)
                  }}
                />
              ))
            )}
          </ul>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  )
}
