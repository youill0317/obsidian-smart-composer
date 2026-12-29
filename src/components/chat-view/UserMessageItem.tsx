import * as Tooltip from '@radix-ui/react-tooltip'
import clsx from 'clsx'
import { LexicalEditor, SerializedEditorState } from 'lexical'
import { Check, CopyIcon, Pencil } from 'lucide-react'
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'

import { useApp } from '../../contexts/app-context'
import { ChatUserMessage } from '../../types/chat'
import { Mentionable } from '../../types/mentionable'
import {
  getMentionableKey,
  serializeMentionable,
} from '../../utils/chat/mentionable'
import { getMentionableDisambiguators } from '../../utils/chat/mentionable-path'

import LexicalContentEditable from './chat-input/LexicalContentEditable'
import MentionableBadge from './chat-input/MentionableBadge'
import { MentionableContentPreview } from './chat-input/MentionableContentPreview'
import {
  useMentionableHandlers,
  useMentionablePreview,
} from './chat-input/useMentionableHandlers'
import SimilaritySearchResults from './SimilaritySearchResults'
import {
  extractUserMessageParagraphs,
  userMessageToPlainText,
} from './user-message-content'

type UserMessageItemProps = {
  message: ChatUserMessage
  isEditing: boolean
  hasLaterMessages: boolean
  onEditStart: (messageId: string) => void
  onEditCancel: () => void
  onEditSave: (
    messageId: string,
    content: SerializedEditorState,
    mentionables: Mentionable[],
  ) => void
  onSearchExcludedOnce?: (messageId: string) => void
}

function getVisibleMentionables(mentionables: Mentionable[]): Mentionable[] {
  return mentionables.filter(
    (m) => m.type !== 'current-file' || m.file !== null,
  )
}

function UserMessageReadOnlyBubble({
  message,
  onEditStart,
}: {
  message: ChatUserMessage
  onEditStart: () => void
}) {
  const app = useApp()
  const { displayedMentionableKey, handleMentionableClick } =
    useMentionablePreview({ app })
  const [copied, setCopied] = useState(false)
  const copyTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => {
    return () => {
      if (copyTimeoutRef.current) {
        clearTimeout(copyTimeoutRef.current)
      }
    }
  }, [])

  const visibleMentionables = useMemo(
    () => getVisibleMentionables(message.mentionables),
    [message.mentionables],
  )
  const mentionableDisambiguators = useMemo(
    () => getMentionableDisambiguators(visibleMentionables),
    [visibleMentionables],
  )
  const paragraphs = useMemo(
    () => extractUserMessageParagraphs(message.content),
    [message.content],
  )
  const plainText = useMemo(
    () => userMessageToPlainText(message.content),
    [message.content],
  )

  const handleCopy = async () => {
    await navigator.clipboard.writeText(plainText)
    setCopied(true)
    if (copyTimeoutRef.current) {
      clearTimeout(copyTimeoutRef.current)
    }
    copyTimeoutRef.current = setTimeout(() => {
      setCopied(false)
    }, 1500)
  }

  const actionButtons = (
    <div
      className={clsx(
        'smtcmp-user-message-actions',
        copied && 'smtcmp-user-message-actions--visible',
      )}
    >
      <Tooltip.Provider delayDuration={0}>
        <Tooltip.Root>
          <Tooltip.Trigger asChild>
            <button
              type="button"
              onClick={copied ? undefined : handleCopy}
              className="clickable-icon"
              aria-label="Copy message"
            >
              {copied ? <Check size={12} /> : <CopyIcon size={12} />}
            </button>
          </Tooltip.Trigger>
          <Tooltip.Portal>
            <Tooltip.Content className="smtcmp-tooltip-content">
              Copy message
            </Tooltip.Content>
          </Tooltip.Portal>
        </Tooltip.Root>
        <Tooltip.Root>
          <Tooltip.Trigger asChild>
            <button
              type="button"
              onClick={onEditStart}
              className="clickable-icon"
              aria-label="Edit message"
            >
              <Pencil size={12} />
            </button>
          </Tooltip.Trigger>
          <Tooltip.Portal>
            <Tooltip.Content className="smtcmp-tooltip-content">
              Edit message
            </Tooltip.Content>
          </Tooltip.Portal>
        </Tooltip.Root>
      </Tooltip.Provider>
    </div>
  )

  return (
    <div className="smtcmp-user-message-bubble">
      {visibleMentionables.length > 0 && (
        <div className="smtcmp-user-message-bubble-header">
          <div className="smtcmp-user-message-bubble-pills">
            {visibleMentionables.map((m) => {
              const key = getMentionableKey(serializeMentionable(m))
              return (
                <MentionableBadge
                  key={key}
                  mentionable={m}
                  disambiguator={mentionableDisambiguators.get(key)}
                  readOnly
                  onClick={() => handleMentionableClick(m)}
                  isFocused={key === displayedMentionableKey}
                />
              )
            })}
          </div>
          {actionButtons}
        </div>
      )}

      <MentionableContentPreview
        displayedMentionableKey={displayedMentionableKey}
        mentionables={message.mentionables}
      />

      <div className="smtcmp-user-message-bubble-body">
        <div className="smtcmp-user-message-bubble-text">
          {paragraphs.map((segments, paragraphIndex) => (
            <p
              key={paragraphIndex}
              className="smtcmp-user-message-bubble-paragraph"
            >
              {segments.length === 0 ? (
                <br />
              ) : (
                segments.map((segment, segmentIndex) => {
                  if (segment.type === 'linebreak') {
                    return <br key={segmentIndex} />
                  }
                  if (segment.type === 'mention') {
                    return (
                      <span
                        key={segmentIndex}
                        className="smtcmp-user-message-mention"
                      >
                        {segment.text}
                      </span>
                    )
                  }
                  return <span key={segmentIndex}>{segment.text}</span>
                })
              )}
            </p>
          ))}
        </div>
        {visibleMentionables.length === 0 && actionButtons}
      </div>
    </div>
  )
}

function UserMessageInlineEditor({
  message,
  hasLaterMessages,
  onCancel,
  onSave,
}: {
  message: ChatUserMessage
  hasLaterMessages: boolean
  onCancel: () => void
  onSave: (content: SerializedEditorState, mentionables: Mentionable[]) => void
}) {
  const app = useApp()
  const editorRef = useRef<LexicalEditor | null>(null)
  const contentEditableRef = useRef<HTMLDivElement>(null)
  const containerRef = useRef<HTMLDivElement>(null)

  const [draftContent, setDraftContent] =
    useState<SerializedEditorState | null>(message.content)
  const [draftMentionables, setDraftMentionables] = useState<Mentionable[]>(
    message.mentionables,
  )
  const {
    displayedMentionableKey,
    handleMentionNodeMutation,
    handleCreateImageMentionables,
    handleMentionableDelete,
    handleConvertUrlToPlainText,
    handleMentionableClick,
  } = useMentionableHandlers({
    app,
    editorRef,
    mentionables: draftMentionables,
    setMentionables: setDraftMentionables,
  })

  const visibleMentionables = useMemo(
    () => getVisibleMentionables(draftMentionables),
    [draftMentionables],
  )
  const mentionableDisambiguators = useMemo(
    () => getMentionableDisambiguators(visibleMentionables),
    [visibleMentionables],
  )
  const isSaveDisabled = useMemo(
    () => userMessageToPlainText(draftContent).trim() === '',
    [draftContent],
  )

  const handleSave = () => {
    const content =
      editorRef.current?.getEditorState()?.toJSON() ?? draftContent
    if (!content || userMessageToPlainText(content).trim() === '') return
    onSave(content, draftMentionables)
  }

  const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape' && !event.defaultPrevented) {
      event.preventDefault()
      event.stopPropagation()
      onCancel()
    }
  }

  return (
    <div
      className="smtcmp-user-message-edit"
      ref={containerRef}
      onKeyDown={handleKeyDown}
    >
      {visibleMentionables.length > 0 && (
        <div className="smtcmp-chat-user-input-files">
          {visibleMentionables.map((m) => {
            const mentionableKey = getMentionableKey(serializeMentionable(m))
            return (
              <MentionableBadge
                key={mentionableKey}
                mentionable={m}
                disambiguator={mentionableDisambiguators.get(mentionableKey)}
                hideCurrentFileToggle
                onDelete={() => handleMentionableDelete(m)}
                onClick={() => handleMentionableClick(m)}
                isFocused={mentionableKey === displayedMentionableKey}
              />
            )
          })}
        </div>
      )}

      <MentionableContentPreview
        displayedMentionableKey={displayedMentionableKey}
        mentionables={draftMentionables}
        onConvertUrlToPlainText={handleConvertUrlToPlainText}
        onRemoveMentionable={handleMentionableDelete}
      />

      <LexicalContentEditable
        initialEditorState={(editor) => {
          if (message.content) {
            editor.setEditorState(editor.parseEditorState(message.content))
          }
        }}
        editorRef={editorRef}
        contentEditableRef={contentEditableRef}
        contentEditableClassName="smtcmp-user-message-edit-textarea"
        ariaLabel="Edit message"
        onChange={setDraftContent}
        onMentionNodeMutation={handleMentionNodeMutation}
        onCreateImageMentionables={handleCreateImageMentionables}
        autoFocus
        plugins={{
          templatePopover: {
            anchorElement: containerRef.current,
          },
        }}
      />

      {hasLaterMessages && (
        <div className="smtcmp-user-message-edit-warning" role="note">
          Saving replaces later messages in this chat
        </div>
      )}

      <div className="smtcmp-user-message-edit-actions">
        <button
          type="button"
          className="smtcmp-user-message-edit-cancel"
          onClick={onCancel}
        >
          Cancel
        </button>
        <button
          type="button"
          className="mod-cta smtcmp-user-message-edit-save"
          onClick={handleSave}
          disabled={isSaveDisabled}
        >
          Save &amp; Regenerate
        </button>
      </div>
    </div>
  )
}

const UserMessageItem = memo(function UserMessageItem({
  message,
  isEditing,
  hasLaterMessages,
  onEditStart,
  onEditCancel,
  onEditSave,
  onSearchExcludedOnce,
}: UserMessageItemProps) {
  const handleEditStart = useCallback(() => {
    onEditStart(message.id)
  }, [onEditStart, message.id])

  const handleEditSave = useCallback(
    (content: SerializedEditorState, mentionables: Mentionable[]) => {
      onEditSave(message.id, content, mentionables)
    },
    [onEditSave, message.id],
  )

  const handleSearchExcludedOnce = useCallback(() => {
    onSearchExcludedOnce?.(message.id)
  }, [onSearchExcludedOnce, message.id])

  return (
    <div className="smtcmp-chat-messages-user">
      {isEditing ? (
        <UserMessageInlineEditor
          key={message.id}
          message={message}
          hasLaterMessages={hasLaterMessages}
          onCancel={onEditCancel}
          onSave={handleEditSave}
        />
      ) : (
        <UserMessageReadOnlyBubble
          message={message}
          onEditStart={handleEditStart}
        />
      )}
      {message.similaritySearchResults && (
        <SimilaritySearchResults
          similaritySearchResults={message.similaritySearchResults}
          emptyReason={message.similaritySearchEmptyReason}
          excludedCount={message.similaritySearchExcludedCount}
          onSearchExcludedOnce={
            !isEditing && onSearchExcludedOnce
              ? handleSearchExcludedOnce
              : undefined
          }
        />
      )}
    </div>
  )
})

export default UserMessageItem
