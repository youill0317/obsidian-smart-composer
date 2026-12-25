import * as Tooltip from '@radix-ui/react-tooltip'
import clsx from 'clsx'
import { $nodesOfType, LexicalEditor, SerializedEditorState } from 'lexical'
import { Check, CopyIcon, Pencil } from 'lucide-react'
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'

import { useApp } from '../../contexts/app-context'
import { ChatUserMessage } from '../../types/chat'
import {
  Mentionable,
  MentionableImage,
  SerializedMentionable,
} from '../../types/mentionable'
import {
  deserializeMentionable,
  getMentionableKey,
  serializeMentionable,
} from '../../utils/chat/mentionable'
import { openMarkdownFile } from '../../utils/obsidian'

import LexicalContentEditable from './chat-input/LexicalContentEditable'
import MentionableBadge from './chat-input/MentionableBadge'
import { MentionableContentPreview } from './chat-input/MentionableContentPreview'
import { MentionNode } from './chat-input/plugins/mention/MentionNode'
import { NodeMutations } from './chat-input/plugins/on-mutation/OnMutationPlugin'
import SimilaritySearchResults from './SimilaritySearchResults'
import {
  extractUserMessageParagraphs,
  userMessageToPlainText,
} from './user-message-content'

export type UserMessageItemProps = {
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
  const [displayedMentionableKey, setDisplayedMentionableKey] = useState<
    string | null
  >(null)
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

  const handleMentionableClick = (mentionable: Mentionable) => {
    const mentionableKey = getMentionableKey(serializeMentionable(mentionable))
    if (
      (mentionable.type === 'current-file' ||
        mentionable.type === 'file' ||
        mentionable.type === 'block') &&
      mentionable.file &&
      mentionableKey === displayedMentionableKey
    ) {
      openMarkdownFile(
        app,
        mentionable.file.path,
        mentionable.type === 'block' ? mentionable.startLine : undefined,
      )
    } else if (mentionableKey === displayedMentionableKey) {
      setDisplayedMentionableKey(null)
    } else {
      setDisplayedMentionableKey(mentionableKey)
    }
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
  const [displayedMentionableKey, setDisplayedMentionableKey] = useState<
    string | null
  >(null)

  const visibleMentionables = useMemo(
    () => getVisibleMentionables(draftMentionables),
    [draftMentionables],
  )
  const isSaveDisabled = useMemo(
    () => userMessageToPlainText(draftContent).trim() === '',
    [draftContent],
  )

  const handleMentionNodeMutation = (mutations: NodeMutations<MentionNode>) => {
    const destroyedMentionableKeys: string[] = []
    const addedMentionables: SerializedMentionable[] = []
    mutations.forEach((mutation) => {
      const mentionable = mutation.node.getMentionable()
      const mentionableKey = getMentionableKey(mentionable)

      if (mutation.mutation === 'destroyed') {
        const nodeWithSameMentionable = editorRef.current?.read(() =>
          $nodesOfType(MentionNode).find(
            (node) =>
              getMentionableKey(node.getMentionable()) === mentionableKey,
          ),
        )
        if (!nodeWithSameMentionable) {
          destroyedMentionableKeys.push(mentionableKey)
        }
      } else if (mutation.mutation === 'created') {
        if (
          draftMentionables.some(
            (m) =>
              getMentionableKey(serializeMentionable(m)) === mentionableKey,
          ) ||
          addedMentionables.some((m) => getMentionableKey(m) === mentionableKey)
        ) {
          return
        }
        addedMentionables.push(mentionable)
      }
    })

    setDraftMentionables((prev) =>
      prev
        .filter(
          (m) =>
            !destroyedMentionableKeys.includes(
              getMentionableKey(serializeMentionable(m)),
            ),
        )
        .concat(
          addedMentionables
            .map((m) => deserializeMentionable(m, app))
            .filter((v) => !!v),
        ),
    )
    if (addedMentionables.length > 0) {
      setDisplayedMentionableKey(
        getMentionableKey(addedMentionables[addedMentionables.length - 1]),
      )
    }
  }

  const handleCreateImageMentionables = useCallback(
    (mentionableImages: MentionableImage[]) => {
      setDraftMentionables((prev) => {
        const newMentionableImages = mentionableImages.filter(
          (m) =>
            !prev.some(
              (mentionable) =>
                getMentionableKey(serializeMentionable(mentionable)) ===
                getMentionableKey(serializeMentionable(m)),
            ),
        )
        if (newMentionableImages.length === 0) return prev
        setDisplayedMentionableKey(
          getMentionableKey(
            serializeMentionable(
              newMentionableImages[newMentionableImages.length - 1],
            ),
          ),
        )
        return [...prev, ...newMentionableImages]
      })
    },
    [],
  )

  const handleMentionableDelete = (mentionable: Mentionable) => {
    const mentionableKey = getMentionableKey(serializeMentionable(mentionable))
    setDraftMentionables((prev) =>
      prev.filter(
        (m) => getMentionableKey(serializeMentionable(m)) !== mentionableKey,
      ),
    )
    editorRef.current?.update(() => {
      $nodesOfType(MentionNode).forEach((node) => {
        if (getMentionableKey(node.getMentionable()) === mentionableKey) {
          node.remove()
        }
      })
    })
  }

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
                hideCurrentFileToggle
                onDelete={() => handleMentionableDelete(m)}
                onClick={() => {
                  if (
                    (m.type === 'current-file' ||
                      m.type === 'file' ||
                      m.type === 'block') &&
                    m.file &&
                    mentionableKey === displayedMentionableKey
                  ) {
                    openMarkdownFile(
                      app,
                      m.file.path,
                      m.type === 'block' ? m.startLine : undefined,
                    )
                  } else if (mentionableKey === displayedMentionableKey) {
                    setDisplayedMentionableKey(null)
                  } else {
                    setDisplayedMentionableKey(mentionableKey)
                  }
                }}
                isFocused={mentionableKey === displayedMentionableKey}
              />
            )
          })}
        </div>
      )}

      <MentionableContentPreview
        displayedMentionableKey={displayedMentionableKey}
        mentionables={draftMentionables}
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
        />
      )}
    </div>
  )
})

export default UserMessageItem
