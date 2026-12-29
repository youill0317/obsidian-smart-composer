import clsx from 'clsx'
import { LexicalEditor, SerializedEditorState } from 'lexical'
import {
  Dispatch,
  DragEvent,
  SetStateAction,
  forwardRef,
  memo,
  useCallback,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from 'react'

import { useApp } from '../../../contexts/app-context'
import { SendShortcut } from '../../../settings/schema/setting.types'
import { Mentionable, MentionableCurrentFile } from '../../../types/mentionable'
import {
  hasDraggableVaultItems,
  isPotentialVaultDrag,
  resolveVaultDropMentionables,
} from '../../../utils/chat/drag-drop'
import {
  getMentionableKey,
  serializeMentionable,
} from '../../../utils/chat/mentionable'
import { getMentionableDisambiguators } from '../../../utils/chat/mentionable-path'
import { filesToMentionableImages } from '../../../utils/llm/image'

import { ImageUploadButton } from './ImageUploadButton'
import LexicalContentEditable from './LexicalContentEditable'
import { LiveVoiceButton } from './LiveVoiceButton'
import MentionableBadge from './MentionableBadge'
import { MentionableContentPreview } from './MentionableContentPreview'
import { ModelSelect } from './ModelSelect'
import { SubmitButton } from './SubmitButton'
import ToolBadge from './ToolBadge'
import { useMentionableHandlers } from './useMentionableHandlers'
import { VaultChatButton } from './VaultChatButton'

export type ChatUserInputRef = {
  focus: () => void
  removeMentionables: (mentionables: Mentionable[]) => void
}

type ChatUserInputProps = {
  initialSerializedEditorState: SerializedEditorState | null
  onChange: (content: SerializedEditorState) => void
  onSubmit: (content: SerializedEditorState, useVaultSearch?: boolean) => void
  onFocus?: () => void
  mentionables: Mentionable[]
  setMentionables: Dispatch<SetStateAction<Mentionable[]>>
  onPinCurrentFile?: () => void
  autoFocus?: boolean
  addedBlockKey?: string | null
  onToggleLiveVoice?: () => void
  isLiveVoiceActive?: boolean
  sendShortcut?: SendShortcut
}

const ChatUserInput = memo(
  forwardRef<ChatUserInputRef, ChatUserInputProps>(
    (
      {
        initialSerializedEditorState,
        onChange,
        onSubmit,
        onFocus,
        mentionables,
        setMentionables,
        onPinCurrentFile,
        autoFocus = false,
        addedBlockKey,
        onToggleLiveVoice,
        isLiveVoiceActive = false,
        sendShortcut = 'enter',
      },
      ref,
    ) => {
      const app = useApp()

      const editorRef = useRef<LexicalEditor | null>(null)
      const contentEditableRef = useRef<HTMLDivElement>(null)
      const containerRef = useRef<HTMLDivElement>(null)
      const dragCounterRef = useRef(0)

      const [isDragOver, setIsDragOver] = useState(false)
      const mentionableDisambiguators = useMemo(
        () => getMentionableDisambiguators(mentionables),
        [mentionables],
      )
      const {
        displayedMentionableKey,
        setDisplayedMentionableKey,
        handleMentionNodeMutation,
        addMentionables,
        handleCreateImageMentionables,
        removeMentionables,
        handleMentionableDelete,
        handleConvertUrlToPlainText,
        handleMentionableClick,
      } = useMentionableHandlers({
        app,
        editorRef,
        mentionables,
        setMentionables,
        addedBlockKey,
      })

      const handlePinCurrentFile = useCallback(
        (mentionable: MentionableCurrentFile) => {
          if (!mentionable.file || !onPinCurrentFile) return
          const currentFileKey = getMentionableKey(
            serializeMentionable(mentionable),
          )
          const pinnedFileKey = getMentionableKey(
            serializeMentionable({ type: 'file', file: mentionable.file }),
          )
          setDisplayedMentionableKey((prev) =>
            prev === currentFileKey ? pinnedFileKey : prev,
          )
          onPinCurrentFile()
        },
        [onPinCurrentFile, setDisplayedMentionableKey],
      )

      useImperativeHandle(
        ref,
        () => ({
          focus: () => {
            contentEditableRef.current?.focus()
          },
          removeMentionables,
        }),
        [removeMentionables],
      )

      const handleUploadImages = async (images: File[]) => {
        const mentionableImages = await filesToMentionableImages(images)
        handleCreateImageMentionables(mentionableImages)
      }

      const handleSubmit = (options: { useVaultSearch?: boolean } = {}) => {
        const content = editorRef.current?.getEditorState()?.toJSON()
        if (content) {
          onSubmit(content, options.useVaultSearch)
        }
      }
      const handleSubmitRef = useRef(handleSubmit)
      handleSubmitRef.current = handleSubmit

      const handleEnter = useCallback(() => {
        handleSubmitRef.current({ useVaultSearch: false })
      }, [])

      const handleVaultChat = useCallback(() => {
        handleSubmitRef.current({ useVaultSearch: true })
      }, [])

      const handleDragEnter = (event: DragEvent<HTMLDivElement>) => {
        if (!isPotentialVaultDrag(app, event.dataTransfer)) return
        dragCounterRef.current += 1
        setIsDragOver(true)
      }

      const handleDragOver = (event: DragEvent<HTMLDivElement>) => {
        if (hasDraggableVaultItems(app)) {
          event.preventDefault()
          event.dataTransfer.dropEffect = 'copy'
          return
        }
        if (isPotentialVaultDrag(app, event.dataTransfer)) {
          event.preventDefault()
          return
        }
        const types = Array.from(event.dataTransfer.types)
        if (
          !contentEditableRef.current?.contains(event.target as Node) &&
          types.includes('text/plain') &&
          !types.includes('Files')
        ) {
          event.preventDefault()
        }
      }

      const handleDragLeave = (event: DragEvent<HTMLDivElement>) => {
        if (!isPotentialVaultDrag(app, event.dataTransfer)) return
        dragCounterRef.current = Math.max(0, dragCounterRef.current - 1)
        if (dragCounterRef.current === 0) {
          setIsDragOver(false)
        }
      }

      const handleDrop = (event: DragEvent<HTMLDivElement>) => {
        dragCounterRef.current = 0
        setIsDragOver(false)

        const droppedMentionables = resolveVaultDropMentionables(
          app,
          event.dataTransfer,
        )
        if (droppedMentionables.length === 0) return

        event.preventDefault()
        event.stopPropagation()
        addMentionables(droppedMentionables)
      }

      return (
        <div
          className={clsx(
            'smtcmp-chat-user-input-container',
            isDragOver && 'smtcmp-chat-user-input-container--drag-over',
          )}
          ref={containerRef}
          onDragEnter={handleDragEnter}
          onDragOver={handleDragOver}
          onDragLeave={handleDragLeave}
          onDrop={handleDrop}
        >
          <div className="smtcmp-chat-user-input-files">
            <ToolBadge />
            {mentionables.map((m) => {
              const key = getMentionableKey(serializeMentionable(m))
              return (
                <MentionableBadge
                  key={key}
                  mentionable={m}
                  disambiguator={mentionableDisambiguators.get(key)}
                  onDelete={() => handleMentionableDelete(m)}
                  onPin={
                    m.type === 'current-file' && onPinCurrentFile
                      ? () => handlePinCurrentFile(m)
                      : undefined
                  }
                  onClick={() => handleMentionableClick(m)}
                  isFocused={key === displayedMentionableKey}
                />
              )
            })}
          </div>

          <MentionableContentPreview
            displayedMentionableKey={displayedMentionableKey}
            mentionables={mentionables}
            onConvertUrlToPlainText={handleConvertUrlToPlainText}
            onRemoveMentionable={handleMentionableDelete}
          />

          <LexicalContentEditable
            initialEditorState={(editor) => {
              if (initialSerializedEditorState) {
                editor.setEditorState(
                  editor.parseEditorState(initialSerializedEditorState),
                )
              }
            }}
            editorRef={editorRef}
            contentEditableRef={contentEditableRef}
            onChange={onChange}
            onEnter={handleEnter}
            onFocus={onFocus}
            onMentionNodeMutation={handleMentionNodeMutation}
            onCreateImageMentionables={handleCreateImageMentionables}
            autoFocus={autoFocus}
            ariaLabel="Chat message"
            enableCompactCommand
            plugins={{
              onEnter: {
                onVaultChat: handleVaultChat,
                sendShortcut,
              },
              templatePopover: {
                anchorElement: containerRef.current,
              },
            }}
          />

          <div className="smtcmp-chat-user-input-controls">
            <div className="smtcmp-chat-user-input-controls__model-select-container">
              <ModelSelect />
            </div>
            <div className="smtcmp-chat-user-input-controls__buttons">
              {onToggleLiveVoice && (
                <LiveVoiceButton
                  isActive={isLiveVoiceActive}
                  onClick={onToggleLiveVoice}
                />
              )}
              <ImageUploadButton onUpload={handleUploadImages} />
              <SubmitButton onClick={() => handleSubmit()} />
              <VaultChatButton
                onClick={() => {
                  handleSubmit({ useVaultSearch: true })
                }}
              />
            </div>
          </div>
        </div>
      )
    },
  ),
)

ChatUserInput.displayName = 'ChatUserInput'

export default ChatUserInput
