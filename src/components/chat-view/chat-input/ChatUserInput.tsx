import { clsx } from 'clsx'
import { LexicalEditor, SerializedEditorState } from 'lexical'
import { Notice } from 'obsidian'
import {
  Dispatch,
  DragEvent,
  SetStateAction,
  forwardRef,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from 'react'

import { useApp } from '../../../contexts/app-context'
import { Mentionable } from '../../../types/mentionable'
import {
  hasDraggableVaultItems,
  isPotentialVaultDrag,
  resolveVaultDrop,
} from '../../../utils/chat/drag-drop'
import {
  getMentionableKey,
  serializeMentionable,
} from '../../../utils/chat/mentionable'
import {
  filesToMentionableImages,
  vaultFilesToMentionableImages,
} from '../../../utils/llm/image'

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

export type ChatUserInputProps = {
  initialSerializedEditorState: SerializedEditorState | null
  onChange: (content: SerializedEditorState) => void
  onSubmit: (content: SerializedEditorState, useVaultSearch?: boolean) => void
  onFocus?: () => void
  mentionables: Mentionable[]
  setMentionables: Dispatch<SetStateAction<Mentionable[]>>
  autoFocus?: boolean
  addedBlockKey?: string | null
  onToggleLiveVoice?: () => void
  isLiveVoiceActive?: boolean
}

const ChatUserInput = forwardRef<ChatUserInputRef, ChatUserInputProps>(
  (
    {
      initialSerializedEditorState,
      onChange,
      onSubmit,
      onFocus,
      mentionables,
      setMentionables,
      autoFocus = false,
      addedBlockKey,
      onToggleLiveVoice,
      isLiveVoiceActive = false,
    },
    ref,
  ) => {
    const app = useApp()

    const editorRef = useRef<LexicalEditor | null>(null)
    const contentEditableRef = useRef<HTMLDivElement>(null)
    const containerRef = useRef<HTMLDivElement>(null)
    const dragCounterRef = useRef(0)
    const isMountedRef = useRef(true)

    const [isDragOver, setIsDragOver] = useState(false)
    const {
      displayedMentionableKey,
      handleMentionNodeMutation,
      addMentionables,
      handleCreateImageMentionables,
      removeMentionables,
      handleMentionableDelete,
      handleMentionableClick,
    } = useMentionableHandlers({
      app,
      editorRef,
      mentionables,
      setMentionables,
      addedBlockKey,
    })

    const handleCreateImageMentionablesRef = useRef(
      handleCreateImageMentionables,
    )
    handleCreateImageMentionablesRef.current = handleCreateImageMentionables

    useEffect(() => {
      isMountedRef.current = true
      return () => {
        isMountedRef.current = false
      }
    }, [])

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
      try {
        const mentionableImages = await filesToMentionableImages(images)
        if (!isMountedRef.current) return
        if (mentionableImages.length > 0) {
          handleCreateImageMentionablesRef.current(mentionableImages)
        }
      } catch (error) {
        if (!isMountedRef.current) return
        console.error('Failed to read uploaded images', error)
        new Notice('Failed to attach image.')
      }
    }

    const handleSubmit = (options: { useVaultSearch?: boolean } = {}) => {
      const content = editorRef.current?.getEditorState()?.toJSON()
      content && onSubmit(content, options.useVaultSearch)
    }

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

      const {
        mentionables: droppedMentionables,
        imageFiles,
        unsupportedFiles,
      } = resolveVaultDrop(app, event.dataTransfer)
      if (
        droppedMentionables.length === 0 &&
        imageFiles.length === 0 &&
        unsupportedFiles.length === 0
      ) {
        return
      }

      event.preventDefault()
      event.stopPropagation()

      if (droppedMentionables.length > 0) {
        addMentionables(droppedMentionables)
      }

      if (unsupportedFiles.length > 0) {
        const skippedNames = unsupportedFiles
          .map((file) => file.name)
          .join(', ')
        new Notice(
          `Skipped unsupported file${unsupportedFiles.length > 1 ? 's' : ''}: ${skippedNames}. Only Markdown notes and images are supported.`,
        )
      }

      if (imageFiles.length > 0) {
        void (async () => {
          try {
            const mentionableImages = await vaultFilesToMentionableImages(
              imageFiles,
              app,
            )
            if (!isMountedRef.current) return
            if (mentionableImages.length > 0) {
              handleCreateImageMentionablesRef.current(mentionableImages)
            }
          } catch (error) {
            if (!isMountedRef.current) return
            console.error('Failed to read dropped vault images', error)
            new Notice('Failed to attach dropped image.')
          }
        })()
      }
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
          {mentionables.map((m) => (
            <MentionableBadge
              key={getMentionableKey(serializeMentionable(m))}
              mentionable={m}
              onDelete={() => handleMentionableDelete(m)}
              onClick={() => handleMentionableClick(m)}
              isFocused={
                getMentionableKey(serializeMentionable(m)) ===
                displayedMentionableKey
              }
            />
          ))}
        </div>

        <MentionableContentPreview
          displayedMentionableKey={displayedMentionableKey}
          mentionables={mentionables}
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
          onEnter={() => handleSubmit({ useVaultSearch: false })}
          onFocus={onFocus}
          onMentionNodeMutation={handleMentionNodeMutation}
          onCreateImageMentionables={handleCreateImageMentionables}
          autoFocus={autoFocus}
          ariaLabel="Chat message"
          plugins={{
            onEnter: {
              onVaultChat: () => {
                handleSubmit({ useVaultSearch: true })
              },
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
)

ChatUserInput.displayName = 'ChatUserInput'

export default ChatUserInput
