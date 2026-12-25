import clsx from 'clsx'
import {
  $createParagraphNode,
  $createTextNode,
  $getRoot,
  $nodesOfType,
  LexicalEditor,
  SerializedEditorState,
} from 'lexical'
import {
  DragEvent,
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from 'react'

import { useApp } from '../../../contexts/app-context'
import {
  Mentionable,
  MentionableImage,
  SerializedMentionable,
} from '../../../types/mentionable'
import {
  hasDraggableVaultItems,
  isPotentialVaultDrag,
  resolveVaultDropMentionables,
} from '../../../utils/chat/drag-drop'
import {
  deserializeMentionable,
  getMentionableKey,
  serializeMentionable,
} from '../../../utils/chat/mentionable'
import { filesToMentionableImages } from '../../../utils/llm/image'
import { openMarkdownFile } from '../../../utils/obsidian'

import { ImageUploadButton } from './ImageUploadButton'
import LexicalContentEditable from './LexicalContentEditable'
import { LiveVoiceButton } from './LiveVoiceButton'
import MentionableBadge from './MentionableBadge'
import { MentionableContentPreview } from './MentionableContentPreview'
import { ModelSelect } from './ModelSelect'
import { MentionNode } from './plugins/mention/MentionNode'
import { NodeMutations } from './plugins/on-mutation/OnMutationPlugin'
import { SubmitButton } from './SubmitButton'
import ToolBadge from './ToolBadge'
import { VaultChatButton } from './VaultChatButton'

export type ChatUserInputRef = {
  focus: () => void
  removeMentionables: (mentionables: Mentionable[]) => void
  setPlainText: (text: string) => void
}

export type ChatUserInputProps = {
  initialSerializedEditorState: SerializedEditorState | null
  onChange: (content: SerializedEditorState) => void
  onSubmit: (content: SerializedEditorState, useVaultSearch?: boolean) => void
  onFocus?: () => void
  mentionables: Mentionable[]
  setMentionables: (mentionables: Mentionable[]) => void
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

    const [isDragOver, setIsDragOver] = useState(false)
    const [displayedMentionableKey, setDisplayedMentionableKey] = useState<
      string | null
    >(addedBlockKey ?? null)

    useEffect(() => {
      if (addedBlockKey) {
        setDisplayedMentionableKey(addedBlockKey)
      }
    }, [addedBlockKey])

    useImperativeHandle(ref, () => ({
      focus: () => {
        contentEditableRef.current?.focus()
      },
      removeMentionables,
      setPlainText: (text: string) => {
        editorRef.current?.update(() => {
          const root = $getRoot()
          root.clear()
          for (const line of text.split('\n')) {
            const paragraph = $createParagraphNode()
            paragraph.append($createTextNode(line))
            root.append(paragraph)
          }
          root.selectEnd()
        })
      },
    }))

    const handleMentionNodeMutation = (
      mutations: NodeMutations<MentionNode>,
    ) => {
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
            // remove mentionable only if it's not present in the editor state
            destroyedMentionableKeys.push(mentionableKey)
          }
        } else if (mutation.mutation === 'created') {
          if (
            mentionables.some(
              (m) =>
                getMentionableKey(serializeMentionable(m)) === mentionableKey,
            ) ||
            addedMentionables.some(
              (m) => getMentionableKey(m) === mentionableKey,
            )
          ) {
            // do nothing if mentionable is already added
            return
          }

          addedMentionables.push(mentionable)
        }
      })

      setMentionables(
        mentionables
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

    const addMentionables = useCallback(
      (incomingMentionables: Mentionable[]) => {
        const existingKeys = new Set(
          mentionables.map((mentionable) =>
            getMentionableKey(serializeMentionable(mentionable)),
          ),
        )
        const newMentionables: Mentionable[] = []
        for (const incoming of incomingMentionables) {
          const key = getMentionableKey(serializeMentionable(incoming))
          if (existingKeys.has(key)) continue
          existingKeys.add(key)
          newMentionables.push(incoming)
        }
        if (newMentionables.length === 0) return
        setMentionables([...mentionables, ...newMentionables])
        setDisplayedMentionableKey(
          getMentionableKey(
            serializeMentionable(newMentionables[newMentionables.length - 1]),
          ),
        )
      },
      [mentionables, setMentionables],
    )

    const handleCreateImageMentionables = useCallback(
      (mentionableImages: MentionableImage[]) => {
        addMentionables(mentionableImages)
      },
      [addMentionables],
    )

    const removeMentionables = (removed: Mentionable[]) => {
      const mentionableKeys = removed.map((mentionable) =>
        getMentionableKey(serializeMentionable(mentionable)),
      )
      setMentionables(
        mentionables.filter(
          (m) =>
            !mentionableKeys.includes(
              getMentionableKey(serializeMentionable(m)),
            ),
        ),
      )

      editorRef.current?.update(() => {
        $nodesOfType(MentionNode).forEach((node) => {
          if (
            mentionableKeys.includes(getMentionableKey(node.getMentionable()))
          ) {
            node.remove()
          }
        })
      })
    }

    const handleMentionableDelete = (mentionable: Mentionable) => {
      removeMentionables([mentionable])
    }

    const handleUploadImages = async (images: File[]) => {
      const mentionableImages = await filesToMentionableImages(images)
      handleCreateImageMentionables(mentionableImages)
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
          {mentionables.map((m) => (
            <MentionableBadge
              key={getMentionableKey(serializeMentionable(m))}
              mentionable={m}
              onDelete={() => handleMentionableDelete(m)}
              onClick={() => {
                const mentionableKey = getMentionableKey(
                  serializeMentionable(m),
                )
                if (
                  (m.type === 'current-file' ||
                    m.type === 'file' ||
                    m.type === 'block') &&
                  m.file &&
                  mentionableKey === displayedMentionableKey
                ) {
                  // open file on click again
                  openMarkdownFile(
                    app,
                    m.file.path,
                    m.type === 'block' ? m.startLine : undefined,
                  )
                } else {
                  setDisplayedMentionableKey(mentionableKey)
                }
              }}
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
