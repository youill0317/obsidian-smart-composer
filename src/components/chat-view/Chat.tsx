import * as Tooltip from '@radix-ui/react-tooltip'
import { SerializedEditorState } from 'lexical'
import {
  ArrowDown,
  Book,
  CircleStop,
  Download,
  History,
  Plus,
} from 'lucide-react'
import { App, Notice, apiVersion } from 'obsidian'
import {
  Dispatch,
  Fragment,
  KeyboardEvent as ReactKeyboardEvent,
  SetStateAction,
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import { v4 as uuidv4 } from 'uuid'

import { ApplyViewState } from '../../ApplyView'
import { APPLY_VIEW_TYPE } from '../../constants'
import { useApp } from '../../contexts/app-context'
import { usePlugin } from '../../contexts/plugin-context'
import { useRAG } from '../../contexts/rag-context'
import { useSettings } from '../../contexts/settings-context'
import { getChatModelClient } from '../../core/llm/manager'
import { RAGException, classifyRAGError } from '../../core/rag/ragErrors'
import { useChatHistory } from '../../hooks/useChatHistory'
import {
  AssistantToolMessageGroup,
  ChatAssistantMessage,
  ChatMessage,
  ChatToolMessage,
  ChatUserMessage,
} from '../../types/chat'
import {
  Mentionable,
  MentionableBlock,
  MentionableBlockData,
  MentionableCurrentFile,
  MentionableFile,
  MentionableFolder,
} from '../../types/mentionable'
import {
  applyChangesToFile,
  isAbortError,
  resolveApplyTargetFile,
} from '../../utils/chat/apply'
import {
  applyClientCompactionToMessages,
  isClientCompactionOnlyMessage,
  parseCompactCommand,
  summarizeConversation,
} from '../../utils/chat/compaction'
import {
  getMentionableKey,
  mergeUniqueMentionables,
  serializeMentionable,
} from '../../utils/chat/mentionable'
import {
  getContinuation,
  getLastRequestMessage,
  mergeCompiledMessages,
} from '../../utils/chat/merge-response-messages'
import {
  getContextMessagesForMessage,
  groupAssistantAndToolMessages,
} from '../../utils/chat/message-groups'
import { PromptGenerator } from '../../utils/chat/promptGenerator'
import { AutoCompactionProgress } from '../../utils/chat/responseGenerator'
import { isToolCallFinished } from '../../utils/chat/tool-calls'
import {
  buildDiagnosticsReport,
  collectKnownSecrets,
  diagnosticsBuffer,
  redactText,
} from '../../utils/diagnostics/diagnostics'
import {
  ClassifiedError,
  classifyError,
} from '../../utils/diagnostics/error-classifier'
import { openMarkdownFile, readTFileContent } from '../../utils/obsidian'
import { confirmAsync } from '../modals/ConfirmModal'
import { TemplateSectionModal } from '../modals/TemplateSectionModal'

import { ApplyProgressContext, ApplyProgressStore } from './applyProgressStore'
import { ApplyBlockRequest } from './AssistantMessageContent'
import AssistantToolMessageGroupItem from './AssistantToolMessageGroupItem'
import ChatUserInput, { ChatUserInputRef } from './chat-input/ChatUserInput'
import { editorStateToPlainText } from './chat-input/utils/editor-state-to-plain-text'
import { ChatBusyContext } from './chatBusyContext'
import {
  clearConversationDraft,
  restoreConversationDraft,
  saveConversationDraft,
} from './chatDrafts'
import ChatErrorCard from './ChatErrorCard'
import { reportChatError } from './chatErrorReporting'
import { ChatListDropdown } from './ChatListDropdown'
import CompactionDivider from './CompactionDivider'
import { LiveVoicePanel } from './LiveVoicePanel'
import QueryProgress, { QueryProgressState } from './QueryProgress'
import { ToolCallUpdateHandler } from './ToolMessage'
import { useAutoScroll } from './useAutoScroll'
import {
  StoppedStreamInfo,
  SubmitChatVariables,
  useChatStreamManager,
} from './useChatStreamManager'
import { useLiveVoice } from './useLiveVoice'
import UserMessageItem from './UserMessageItem'

type InlineChatError =
  | {
      kind: 'chat'
      classified: ClassifiedError
      retryPayload?: SubmitChatVariables
      retryUserMessage?: {
        message: ChatUserMessage
        useVaultSearch?: boolean
      }
      retryCompaction?: {
        customInstructions?: string
      }
    }
  | {
      kind: 'apply'
      classified: ClassifiedError
      retryPayload: ApplyBlockRequest
    }

const notifySaveError = (error: unknown) => {
  new Notice('Failed to save chat history')
  console.error('Failed to save chat history', error)
}

// Add an empty line here
const getNewInputMessage = (app: App): ChatUserMessage => {
  return {
    role: 'user',
    content: null,
    promptContent: null,
    id: uuidv4(),
    mentionables: [
      {
        type: 'current-file',
        file: app.workspace.getActiveFile(),
      },
    ],
  }
}

export const INITIAL_VISIBLE_MESSAGE_GROUPS = 40
export const OLDER_MESSAGE_GROUPS_BATCH_SIZE = 40

export type ChatRef = {
  openNewChat: (selectedBlock?: MentionableBlockData) => void
  addSelectionToChat: (selectedBlock: MentionableBlockData) => void
  addMentionablesToChat: (
    mentionables: (MentionableFile | MentionableFolder)[],
  ) => void
  focusMessage: () => void
  stopGeneration: () => boolean
  hasActiveGeneration: () => boolean
}

export type ChatProps = {
  selectedBlock?: MentionableBlockData
  initialMentionables?: (MentionableFile | MentionableFolder)[]
}

const Chat = forwardRef<ChatRef, ChatProps>((props, ref) => {
  const app = useApp()
  const plugin = usePlugin()
  const { settings, setSettings } = useSettings()
  const { getRAGEngine } = useRAG()

  const {
    createOrUpdateConversation,
    saveConversation,
    deleteConversation,
    getChatMessagesById,
    updateConversationTitle,
    togglePinConversation,
    toggleArchiveConversation,
    exportConversationToMarkdown,
    chatList,
  } = useChatHistory()
  const promptGenerator = useMemo(() => {
    return new PromptGenerator(getRAGEngine, app, settings)
  }, [getRAGEngine, app, settings])

  const [inputMessage, setInputMessage] = useState<ChatUserMessage>(() => {
    const newMessage = getNewInputMessage(app)
    if (props.selectedBlock) {
      newMessage.mentionables = [
        ...newMessage.mentionables,
        {
          type: 'block',
          ...props.selectedBlock,
        },
      ]
    }
    if (props.initialMentionables?.length) {
      newMessage.mentionables = mergeUniqueMentionables(
        newMessage.mentionables,
        props.initialMentionables,
      )
    }
    return newMessage
  })
  const [addedBlockKey, setAddedBlockKey] = useState<string | null>(
    props.selectedBlock
      ? getMentionableKey(
          serializeMentionable({
            type: 'block',
            ...props.selectedBlock,
          }),
        )
      : null,
  )
  const [chatMessages, setChatMessages] = useState<ChatMessage[]>([])
  const [windowStartIndex, setWindowStartIndex] = useState(0)
  const [editingMessageId, setEditingMessageId] = useState<string | null>(null)
  const [currentConversationId, setCurrentConversationId] =
    useState<string>(uuidv4())
  const [queryProgress, setQueryProgress] = useState<QueryProgressState>({
    type: 'idle',
  })
  const [failedSubmission, setFailedSubmission] = useState<{
    message: ChatUserMessage
    useVaultSearch?: boolean
  } | null>(null)
  const [inlineError, setInlineError] = useState<InlineChatError | null>(null)
  const [interruptedTurn, setInterruptedTurn] =
    useState<StoppedStreamInfo | null>(null)
  const [isManualCompacting, setIsManualCompacting] = useState(false)
  const [autoCompactionProgress, setAutoCompactionProgress] =
    useState<AutoCompactionProgress | null>(null)
  const activeManualCompactionRef = useRef<{
    id: number
    controller: AbortController
  } | null>(null)
  const nextManualCompactionIdRef = useRef(0)
  // The state React last rendered can lag behind these refs.
  const latestChatMessagesRef = useRef(chatMessages)
  const latestInputMessageRef = useRef(inputMessage)
  const currentConversationIdRef = useRef(currentConversationId)
  const draftsByConversationIdRef = useRef<Map<string, ChatUserMessage>>(
    new Map(),
  )
  // Set while a conversation loads, so it also tells whether a load is in
  // progress. Each load sets its own object, and an older load is dropped.
  const conversationLoadRef = useRef<object | null>(null)
  const isRegenerateConfirmOpenRef = useRef(false)
  const previousGroupedChatMessagesRef = useRef<
    (ChatUserMessage | AssistantToolMessageGroup)[]
  >([])

  const groupedChatMessages: (ChatUserMessage | AssistantToolMessageGroup)[] =
    useMemo(() => {
      const nextGroups = groupAssistantAndToolMessages(
        chatMessages,
        previousGroupedChatMessagesRef.current,
      )
      previousGroupedChatMessagesRef.current = nextGroups
      return nextGroups
    }, [chatMessages])

  const effectiveWindowStartIndex =
    groupedChatMessages.length === 0
      ? 0
      : Math.min(windowStartIndex, groupedChatMessages.length - 1)
  const hasHiddenOlderMessages = effectiveWindowStartIndex > 0
  const visibleGroupedChatMessages = useMemo(
    () =>
      effectiveWindowStartIndex === 0
        ? groupedChatMessages
        : groupedChatMessages.slice(effectiveWindowStartIndex),
    [groupedChatMessages, effectiveWindowStartIndex],
  )

  useEffect(() => {
    if (effectiveWindowStartIndex !== windowStartIndex) {
      setWindowStartIndex(effectiveWindowStartIndex)
    }
  }, [effectiveWindowStartIndex, windowStartIndex])
  const firstUserGroupIndex = useMemo(
    () =>
      groupedChatMessages.findIndex(
        (messageOrGroup) => !Array.isArray(messageOrGroup),
      ),
    [groupedChatMessages],
  )

  const editingGroupIndex = useMemo(() => {
    if (!editingMessageId) return -1
    return groupedChatMessages.findIndex(
      (messageOrGroup) =>
        !Array.isArray(messageOrGroup) &&
        messageOrGroup.id === editingMessageId,
    )
  }, [editingMessageId, groupedChatMessages])

  const bottomComposerRef = useRef<ChatUserInputRef>(null)
  const chatMessagesRef = useRef<HTMLDivElement>(null)
  const topSentinelRef = useRef<HTMLDivElement>(null)
  const pendingPrependAnchorRef = useRef<{
    prevScrollHeight: number
    prevScrollTop: number
  } | null>(null)

  const {
    autoScrollToBottom,
    forceScrollToBottom,
    resetAutoScroll,
    preserveScrollPositionOnPrepend,
    isScrolledAway,
  } = useAutoScroll({
    scrollContainerRef: chatMessagesRef,
  })

  const handleLoadOlderMessages = useCallback(() => {
    if (!hasHiddenOlderMessages) return
    const scrollContainer = chatMessagesRef.current
    if (scrollContainer && pendingPrependAnchorRef.current === null) {
      pendingPrependAnchorRef.current = {
        prevScrollHeight: scrollContainer.scrollHeight,
        prevScrollTop: scrollContainer.scrollTop,
      }
    }
    setWindowStartIndex(
      Math.max(0, effectiveWindowStartIndex - OLDER_MESSAGE_GROUPS_BATCH_SIZE),
    )
  }, [effectiveWindowStartIndex, hasHiddenOlderMessages])

  useLayoutEffect(() => {
    const anchor = pendingPrependAnchorRef.current
    const scrollContainer = chatMessagesRef.current
    if (!anchor || !scrollContainer) return
    pendingPrependAnchorRef.current = null
    const heightDelta = scrollContainer.scrollHeight - anchor.prevScrollHeight
    if (heightDelta > 0) {
      preserveScrollPositionOnPrepend(anchor.prevScrollTop, heightDelta)
    }
  }, [effectiveWindowStartIndex, preserveScrollPositionOnPrepend])

  useEffect(() => {
    if (
      !hasHiddenOlderMessages ||
      !isScrolledAway ||
      typeof IntersectionObserver !== 'function'
    ) {
      return
    }
    const scrollContainer = chatMessagesRef.current
    const sentinel = topSentinelRef.current
    if (!scrollContainer || !sentinel) return

    const observer = new IntersectionObserver(
      (entries) => {
        if (
          entries.some((entry) => entry.isIntersecting) &&
          pendingPrependAnchorRef.current === null
        ) {
          handleLoadOlderMessages()
        }
      },
      {
        root: scrollContainer,
        rootMargin: '120px 0px 0px 0px',
        threshold: 0,
      },
    )
    observer.observe(sentinel)
    return () => {
      observer.disconnect()
    }
  }, [hasHiddenOlderMessages, isScrolledAway, handleLoadOlderMessages])

  const updateChatMessages = useCallback(
    (updater: (messages: ChatMessage[]) => ChatMessage[]) => {
      latestChatMessagesRef.current = updater(latestChatMessagesRef.current)
      setChatMessages(latestChatMessagesRef.current)
    },
    [],
  )

  const updateInputMessage = useCallback(
    (
      updater: ChatUserMessage | ((prev: ChatUserMessage) => ChatUserMessage),
    ) => {
      const next =
        typeof updater === 'function'
          ? updater(latestInputMessageRef.current)
          : updater
      latestInputMessageRef.current = next
      setInputMessage(next)
    },
    [],
  )

  const handleInputContentChange = useCallback(
    (content: SerializedEditorState) => {
      latestInputMessageRef.current = {
        ...latestInputMessageRef.current,
        content,
      }
    },
    [],
  )

  const handleSetMentionables: Dispatch<SetStateAction<Mentionable[]>> =
    useCallback(
      (mentionablesOrUpdater) => {
        updateInputMessage((prevInputMessage) => ({
          ...prevInputMessage,
          mentionables:
            typeof mentionablesOrUpdater === 'function'
              ? mentionablesOrUpdater(prevInputMessage.mentionables)
              : mentionablesOrUpdater,
        }))
      },
      [updateInputMessage],
    )

  const sanitizeClassifiedError = useCallback(
    (classified: ClassifiedError): ClassifiedError => {
      const knownSecrets = collectKnownSecrets(settings)
      return {
        ...classified,
        message: redactText(classified.message, knownSecrets),
      }
    },
    [settings],
  )

  const handleOpenSettings = useCallback(() => {
    plugin.openSettings()
  }, [plugin])

  const handleCopyDiagnostics = useCallback(async () => {
    const report = buildDiagnosticsReport({
      pluginVersion: plugin.manifest.version,
      obsidianVersion: apiVersion,
      settings,
      recentErrors: diagnosticsBuffer.getEntries(),
    })
    await navigator.clipboard.writeText(report)
    new Notice('Diagnostics copied to clipboard')
  }, [plugin.manifest.version, settings])

  const handleStreamError = useCallback(
    (classified: ClassifiedError, variables: SubmitChatVariables) => {
      setInterruptedTurn(null)
      setInlineError({
        kind: 'chat',
        classified: sanitizeClassifiedError(classified),
        retryPayload: variables,
      })
      requestAnimationFrame(() => {
        autoScrollToBottom()
      })
    },
    [autoScrollToBottom, sanitizeClassifiedError],
  )

  const handleStreamStopped = useCallback((info: StoppedStreamInfo) => {
    if (info.conversationId !== currentConversationIdRef.current) return
    setInterruptedTurn(info)
  }, [])

  const handleAutoCompactionFallback = useCallback(() => {
    new Notice('Auto-compaction failed; trimmed earlier messages instead.')
  }, [])

  const cancelActiveManualCompaction = useCallback(() => {
    if (activeManualCompactionRef.current) {
      activeManualCompactionRef.current.controller.abort()
      activeManualCompactionRef.current = null
    }
    setIsManualCompacting(false)
  }, [])

  const {
    abortActiveStreams,
    stopActiveStreams,
    isRequestCurrent,
    isResponding,
    submitChatMutation,
  } = useChatStreamManager({
    setChatMessages: updateChatMessages,
    latestChatMessagesRef,
    autoScrollToBottom,
    promptGenerator,
    onStreamError: handleStreamError,
    onStreamStopped: handleStreamStopped,
    onAutoCompactionStateChange: setAutoCompactionProgress,
    onAutoCompactionFallback: handleAutoCompactionFallback,
  })

  const liveVoice = useLiveVoice({
    conversationId: currentConversationId,
    chatMessages,
    latestChatMessagesRef,
    updateChatMessages,
    inputMentionables: inputMessage.mentionables,
    // Sent attachments leave the input, as with a typed message. The current
    // file stays, as in a new input.
    onInputMentionablesSent: (sent) => {
      bottomComposerRef.current?.removeMentionables(
        sent.filter((mentionable) => mentionable.type !== 'current-file'),
      )
    },
    onQueryProgressChange: setQueryProgress,
    promptGenerator,
    submitChatMutation,
    abortActiveStreams,
    isResponding,
    autoScrollToBottom,
  })
  const { end: endLiveVoice } = liveVoice

  const saveCurrentConversation = useCallback(async () => {
    if (latestChatMessagesRef.current.length > 0) {
      await saveConversation(
        currentConversationIdRef.current,
        latestChatMessagesRef.current,
      )
    }
  }, [saveConversation])

  const handleExportConversation = useCallback(async () => {
    if (latestChatMessagesRef.current.length === 0) {
      new Notice('No messages to export')
      return
    }
    try {
      await saveCurrentConversation()
      const exportedFile = await exportConversationToMarkdown(
        currentConversationIdRef.current,
        {
          exportFolder: settings.chatOptions.exportFolder,
          includeThinking: settings.chatOptions.includeThinkingInExport,
        },
      )
      if (!exportedFile) {
        new Notice('Failed to export conversation')
        return
      }

      const fragment = document.createDocumentFragment()
      fragment.appendText('Exported chat to ')
      const link = fragment.createEl('a', {
        text: exportedFile.path,
        href: '#',
      })
      link.addEventListener('click', (event) => {
        event.preventDefault()
        openMarkdownFile(app, exportedFile.path)
      })
      new Notice(fragment, 6000)
    } catch (error) {
      new Notice('Failed to export conversation')
      console.error('Failed to export conversation', error)
    }
  }, [
    app,
    exportConversationToMarkdown,
    saveCurrentConversation,
    settings.chatOptions.exportFolder,
    settings.chatOptions.includeThinkingInExport,
  ])

  const [applyingBlockId, setApplyingBlockId] = useState<string | null>(null)
  const [applyProgressStore] = useState(() => new ApplyProgressStore())
  const activeApplyRef = useRef<{
    id: number
    blockId: string
    controller: AbortController
  } | null>(null)
  const nextApplyRequestIdRef = useRef(0)

  const cancelActiveApply = useCallback(() => {
    if (activeApplyRef.current) {
      activeApplyRef.current.controller.abort()
      activeApplyRef.current = null
    }
    setApplyingBlockId(null)
    applyProgressStore.reset()
  }, [applyProgressStore])

  useEffect(() => {
    return () => {
      applyProgressStore.dispose()
      cancelActiveApply()
      cancelActiveManualCompaction()
      endLiveVoice()
      saveCurrentConversation().catch(notifySaveError)
    }
  }, [
    applyProgressStore,
    cancelActiveApply,
    cancelActiveManualCompaction,
    endLiveVoice,
    saveCurrentConversation,
  ])

  const handleLoadConversation = async (
    conversationId: string,
    options?: { skipSaveCurrentDraft?: boolean },
  ) => {
    const load = {}
    conversationLoadRef.current = load
    try {
      cancelActiveApply()
      cancelActiveManualCompaction()
      setAutoCompactionProgress(null)
      endLiveVoice()
      abortActiveStreams()
      try {
        await saveCurrentConversation()
      } catch (error) {
        notifySaveError(error)
        return
      }
      if (conversationLoadRef.current !== load) return
      const conversation = await getChatMessagesById(conversationId)
      if (conversationLoadRef.current !== load) return
      if (!conversation) {
        throw new Error('Conversation not found')
      }
      // Drop anything started for the previous conversation during the load.
      cancelActiveApply()
      cancelActiveManualCompaction()
      setAutoCompactionProgress(null)
      abortActiveStreams()
      if (!options?.skipSaveCurrentDraft) {
        saveConversationDraft(
          draftsByConversationIdRef.current,
          currentConversationIdRef.current,
          latestInputMessageRef.current,
        )
      }
      currentConversationIdRef.current = conversationId
      setCurrentConversationId(conversationId)
      setEditingMessageId(null)
      pendingPrependAnchorRef.current = null
      const nextGroupCount = groupAssistantAndToolMessages(conversation).length
      setWindowStartIndex(
        Math.max(0, nextGroupCount - INITIAL_VISIBLE_MESSAGE_GROUPS),
      )
      updateChatMessages(() => conversation)
      const restoredInputMessage = restoreConversationDraft(
        draftsByConversationIdRef.current,
        conversationId,
        () => getNewInputMessage(app),
      )
      updateInputMessage(restoredInputMessage)
      setQueryProgress({
        type: 'idle',
      })
      setFailedSubmission(null)
      setInlineError(null)
      setInterruptedTurn(null)
      requestAnimationFrame(() => {
        forceScrollToBottom()
      })
    } catch (error) {
      new Notice('Failed to load conversation')
      console.error('Failed to load conversation', error)
    } finally {
      if (conversationLoadRef.current === load) {
        conversationLoadRef.current = null
      }
    }
  }

  const handleNewChat = (
    selectedBlock?: MentionableBlockData,
    options?: { skipSaveCurrentDraft?: boolean },
  ) => {
    conversationLoadRef.current = null
    cancelActiveApply()
    cancelActiveManualCompaction()
    setAutoCompactionProgress(null)
    endLiveVoice()
    abortActiveStreams()
    saveCurrentConversation().catch(notifySaveError)
    if (!options?.skipSaveCurrentDraft) {
      saveConversationDraft(
        draftsByConversationIdRef.current,
        currentConversationIdRef.current,
        latestInputMessageRef.current,
      )
    }
    const newConversationId = uuidv4()
    currentConversationIdRef.current = newConversationId
    setCurrentConversationId(newConversationId)
    setEditingMessageId(null)
    pendingPrependAnchorRef.current = null
    setWindowStartIndex(0)
    updateChatMessages(() => [])
    const newInputMessage = getNewInputMessage(app)
    if (selectedBlock) {
      const mentionableBlock: MentionableBlock = {
        type: 'block',
        ...selectedBlock,
      }
      newInputMessage.mentionables = [
        ...newInputMessage.mentionables,
        mentionableBlock,
      ]
      setAddedBlockKey(
        getMentionableKey(serializeMentionable(mentionableBlock)),
      )
    }
    updateInputMessage(newInputMessage)
    setQueryProgress({
      type: 'idle',
    })
    setFailedSubmission(null)
    setInlineError(null)
    setInterruptedTurn(null)
    resetAutoScroll()
  }

  // A message that is already in the chat replaces itself and all after it.
  const handleUserMessageSubmit = async (
    message: ChatUserMessage,
    useVaultSearch?: boolean,
  ) => {
    if (conversationLoadRef.current) return
    endLiveVoice()
    cancelActiveManualCompaction()
    setAutoCompactionProgress(null)
    const requestGeneration = abortActiveStreams({ withdrawApprovals: true })
    setQueryProgress({
      type: 'idle',
    })
    setFailedSubmission(null)
    setInlineError(null)
    setInterruptedTurn(null)

    const effectiveUseVaultSearch =
      useVaultSearch === false
        ? false
        : Boolean(useVaultSearch ?? message.useVaultSearch)
    const {
      useVaultSearch: _ignoredUseVaultSearch,
      ...messageWithoutVaultSearch
    } = message
    const submittedMessage: ChatUserMessage = effectiveUseVaultSearch
      ? { ...messageWithoutVaultSearch, useVaultSearch: true }
      : messageWithoutVaultSearch

    // Update the chat history to show the new user message
    updateChatMessages((prev) => {
      const index = prev.findIndex(({ id }) => id === submittedMessage.id)
      return [...(index === -1 ? prev : prev.slice(0, index)), submittedMessage]
    })
    requestAnimationFrame(() => {
      forceScrollToBottom()
    })

    const messagesToSend = latestChatMessagesRef.current
    let compiledMessages: ChatMessage[]
    try {
      compiledMessages = await Promise.all(
        messagesToSend.map(async (chatMessage) => {
          if (chatMessage.role !== 'user') return chatMessage
          if (chatMessage.id === submittedMessage.id) {
            return {
              ...chatMessage,
              ...(await promptGenerator.compileUserMessage({
                message: chatMessage,
                previousMessages: messagesToSend.slice(0, -1),
                useVaultSearch: effectiveUseVaultSearch,
                onQueryProgressChange: (state) => {
                  if (isRequestCurrent(requestGeneration)) {
                    setQueryProgress(state)
                  }
                },
              })),
            }
          }
          if (!chatMessage.promptContent) {
            // Ensure all user messages have prompt content
            // This is a fallback for cases where compilation was missed earlier in the process
            const { promptContent, similaritySearchResults } =
              await promptGenerator.compileUserMessagePrompt({
                message: chatMessage,
              })
            return { ...chatMessage, promptContent, similaritySearchResults }
          }
          return chatMessage
        }),
      )
    } catch (error) {
      if (!isRequestCurrent(requestGeneration)) return
      const classified = classifyError(error)
      if (effectiveUseVaultSearch || error instanceof RAGException) {
        const activeEmbeddingModel = settings.embeddingModels.find(
          (m) => m.id === settings.embeddingModelId,
        )
        diagnosticsBuffer.recordError(
          {
            source: 'vector',
            category: classified.category,
            providerType: activeEmbeddingModel?.providerType,
            modelId: settings.embeddingModelId,
            message:
              error instanceof Error
                ? error.message
                : String(error ?? 'Unknown'),
          },
          collectKnownSecrets(settings),
        )
        const summary = classifyRAGError(error, {
          modelId: settings.embeddingModelId,
        })
        setFailedSubmission({
          message: submittedMessage,
          useVaultSearch: effectiveUseVaultSearch,
        })
        setQueryProgress({
          type: 'error',
          error: summary,
        })
        return
      }
      setQueryProgress({ type: 'idle' })
      reportChatError({
        app,
        settings,
        error,
        source: 'chat',
        modelId: settings.chatModelId,
        classified,
        logMessage: 'Failed to compile message',
        onNonAuthError: (resolvedClassified) => {
          setInlineError({
            kind: 'chat',
            classified: sanitizeClassifiedError(resolvedClassified),
            retryUserMessage: {
              message: submittedMessage,
              useVaultSearch: effectiveUseVaultSearch,
            },
          })
        },
      })
      return
    }

    // Live voice, a new submission or a conversation switch took over.
    if (!isRequestCurrent(requestGeneration)) return

    const { chatMessages, requestMessages } = mergeCompiledMessages(
      latestChatMessagesRef.current,
      compiledMessages,
    )
    updateChatMessages(() => chatMessages)
    submitChatMutation.mutate({
      chatMessages: requestMessages,
      conversationId: currentConversationIdRef.current,
    })
  }

  const handleManualCompaction = useCallback(
    async (
      customInstructions?: string,
      options?: { clearComposer?: boolean },
    ) => {
      if (conversationLoadRef.current) return
      if (activeManualCompactionRef.current) return
      if (latestChatMessagesRef.current.length === 0) {
        new Notice('No conversation history to compact')
        return
      }
      endLiveVoice()
      setAutoCompactionProgress(null)
      abortActiveStreams({ withdrawApprovals: true })
      setEditingMessageId(null)
      setQueryProgress({ type: 'idle' })
      setFailedSubmission(null)
      setInlineError(null)
      setInterruptedTurn(null)
      if (options?.clearComposer !== false) {
        clearConversationDraft(
          draftsByConversationIdRef.current,
          currentConversationIdRef.current,
        )
        updateInputMessage(getNewInputMessage(app))
      }

      const controller = new AbortController()
      const requestId = ++nextManualCompactionIdRef.current
      activeManualCompactionRef.current = { id: requestId, controller }
      setIsManualCompacting(true)
      requestAnimationFrame(() => {
        autoScrollToBottom()
      })

      const isCurrent = () =>
        activeManualCompactionRef.current?.id === requestId &&
        !controller.signal.aborted

      try {
        const { providerClient, model } = getChatModelClient({
          modelId: settings.chatModelId,
          settings,
          setSettings,
        })
        const summary = await summarizeConversation({
          providerClient,
          model,
          messages: latestChatMessagesRef.current,
          promptGenerator,
          customInstructions,
          abortSignal: controller.signal,
        })
        if (!isCurrent()) return

        updateChatMessages((prev) =>
          applyClientCompactionToMessages(
            prev,
            {
              summary,
              customInstructions,
              mode: 'manual',
            },
            model,
          ),
        )
        requestAnimationFrame(() => {
          autoScrollToBottom()
        })
      } catch (error) {
        if (!isCurrent() || isAbortError(error)) {
          return
        }
        reportChatError({
          app,
          settings,
          error,
          source: 'chat',
          modelId: settings.chatModelId,
          logMessage: 'Failed to compact conversation',
          onNonAuthError: (classified) => {
            setInlineError({
              kind: 'chat',
              classified: sanitizeClassifiedError(classified),
              retryCompaction: { customInstructions },
            })
            requestAnimationFrame(() => {
              autoScrollToBottom()
            })
          },
        })
      } finally {
        if (activeManualCompactionRef.current?.id === requestId) {
          activeManualCompactionRef.current = null
          setIsManualCompacting(false)
        }
      }
    },
    [
      abortActiveStreams,
      app,
      autoScrollToBottom,
      endLiveVoice,
      promptGenerator,
      sanitizeClassifiedError,
      setSettings,
      settings,
      updateChatMessages,
      updateInputMessage,
    ],
  )

  const handleApply = useCallback(
    async ({
      messageId,
      blockId,
      blockToApply,
      filename,
    }: ApplyBlockRequest) => {
      setInlineError(null)
      cancelActiveApply()

      const controller = new AbortController()
      const requestId = ++nextApplyRequestIdRef.current
      activeApplyRef.current = { id: requestId, blockId, controller }
      setApplyingBlockId(blockId)
      applyProgressStore.reset()

      const isCurrent = () =>
        activeApplyRef.current?.id === requestId && !controller.signal.aborted

      try {
        const targetFile = await resolveApplyTargetFile({
          app,
          filename,
          confirmFallback: (options) => confirmAsync(app, options),
        })
        if (!targetFile || !isCurrent()) {
          return
        }

        const originalContent = await readTFileContent(targetFile, app)
        const originalMtime = targetFile.stat.mtime
        if (!isCurrent()) {
          return
        }

        const { providerClient, model } = getChatModelClient({
          modelId: settings.applyModelId,
          settings,
          setSettings,
        })

        const contextMessages = getContextMessagesForMessage(
          latestChatMessagesRef.current,
          messageId,
        )

        const applyResult = await applyChangesToFile({
          blockToApply,
          currentFile: targetFile,
          currentFileContent: originalContent,
          chatMessages: contextMessages,
          providerClient,
          model,
          signal: controller.signal,
          onProgress: (charsReceived) => {
            if (isCurrent()) {
              applyProgressStore.setCharsReceived(charsReceived)
            }
          },
        })
        if (!isCurrent()) {
          return
        }
        if (!applyResult?.content) {
          throw new Error('Failed to apply changes')
        }

        await app.workspace.getLeaf(true).setViewState({
          type: APPLY_VIEW_TYPE,
          active: true,
          state: {
            file: targetFile,
            originalContent,
            originalMtime,
            newContent: applyResult.content,
            truncationWarning: applyResult.truncationWarning,
          } satisfies ApplyViewState,
        })
      } catch (error) {
        if (!isCurrent() || isAbortError(error)) {
          return
        }
        reportChatError({
          app,
          settings,
          error,
          source: 'apply',
          modelId: settings.applyModelId,
          logMessage: 'Failed to apply changes',
          onNonAuthError: (classified) => {
            setInlineError({
              kind: 'apply',
              classified: sanitizeClassifiedError(classified),
              retryPayload: {
                messageId,
                blockId,
                blockToApply,
                filename,
              },
            })
            requestAnimationFrame(() => {
              autoScrollToBottom()
            })
          },
        })
      } finally {
        if (activeApplyRef.current?.id === requestId) {
          activeApplyRef.current = null
          setApplyingBlockId(null)
          applyProgressStore.reset()
        }
      }
    },
    [
      app,
      applyProgressStore,
      autoScrollToBottom,
      cancelActiveApply,
      sanitizeClassifiedError,
      settings,
      setSettings,
    ],
  )

  const handleRetryError = () => {
    if (!inlineError) return
    const currentError = inlineError
    setInlineError(null)
    setInterruptedTurn(null)

    if (currentError.kind === 'apply') {
      void handleApply(currentError.retryPayload)
      return
    }
    if (currentError.retryPayload) {
      submitChatMutation.mutate(currentError.retryPayload)
      return
    }
    if (currentError.retryUserMessage) {
      void handleUserMessageSubmit(
        currentError.retryUserMessage.message,
        currentError.retryUserMessage.useVaultSearch,
      )
      return
    }
    if (currentError.retryCompaction) {
      void handleManualCompaction(
        currentError.retryCompaction.customInstructions,
        { clearComposer: false },
      )
    }
  }

  const liveVoiceRef = useRef(liveVoice)
  liveVoiceRef.current = liveVoice
  const submitChatMutateRef = useRef(submitChatMutation.mutate)
  submitChatMutateRef.current = submitChatMutation.mutate
  const isSubmitPendingRef = useRef(submitChatMutation.isPending)
  isSubmitPendingRef.current = submitChatMutation.isPending
  const isManualCompactingRef = useRef(isManualCompacting)
  isManualCompactingRef.current = isManualCompacting
  const handleUserMessageSubmitRef = useRef(handleUserMessageSubmit)
  handleUserMessageSubmitRef.current = handleUserMessageSubmit
  const handleManualCompactionRef = useRef(handleManualCompaction)
  handleManualCompactionRef.current = handleManualCompaction
  const handleLoadConversationRef = useRef(handleLoadConversation)
  handleLoadConversationRef.current = handleLoadConversation
  const handleNewChatRef = useRef(handleNewChat)
  handleNewChatRef.current = handleNewChat

  const chatHistoryIcon = useMemo(() => <History size={18} />, [])

  const handleSelectConversation = useCallback(
    async (conversationId: string) => {
      if (conversationId === currentConversationIdRef.current) return
      await handleLoadConversationRef.current(conversationId)
    },
    [],
  )

  const handleDeleteConversation = useCallback(
    async (conversationId: string) => {
      const target = chatList.find((chat) => chat.id === conversationId)
      const confirmed = await confirmAsync(app, {
        title: 'Delete conversation',
        message: target
          ? `Delete "${target.title}"?`
          : 'Delete this conversation?',
        ctaText: 'Delete',
      })
      if (!confirmed) return false

      await deleteConversation(conversationId)
      clearConversationDraft(draftsByConversationIdRef.current, conversationId)
      if (conversationId === currentConversationIdRef.current) {
        const nextConversation = chatList.find(
          (chat) => chat.id !== conversationId,
        )
        if (nextConversation) {
          void handleLoadConversationRef.current(nextConversation.id, {
            skipSaveCurrentDraft: true,
          })
        } else {
          handleNewChatRef.current(undefined, { skipSaveCurrentDraft: true })
        }
      }
      return true
    },
    [app, chatList, deleteConversation],
  )

  const handleUpdateConversationTitle = useCallback(
    async (conversationId: string, newTitle: string) => {
      await updateConversationTitle(conversationId, newTitle)
    },
    [updateConversationTitle],
  )

  const handleTogglePinConversation = useCallback(
    async (conversationId: string) => {
      await togglePinConversation(conversationId)
    },
    [togglePinConversation],
  )

  const handleToggleArchiveConversation = useCallback(
    async (conversationId: string) => {
      await toggleArchiveConversation(conversationId)
    },
    [toggleArchiveConversation],
  )

  const handleComposerSubmit = useCallback(
    (content: SerializedEditorState, useVaultSearch?: boolean) => {
      const plainText = editorStateToPlainText(content).trim()
      if (plainText === '') return
      if (conversationLoadRef.current) return
      const compactCommand = parseCompactCommand(plainText)
      if (compactCommand) {
        void handleManualCompactionRef.current(
          compactCommand.customInstructions,
        )
        return
      }
      setEditingMessageId(null)
      clearConversationDraft(
        draftsByConversationIdRef.current,
        currentConversationIdRef.current,
      )
      void handleUserMessageSubmitRef.current(
        { ...latestInputMessageRef.current, content },
        useVaultSearch,
      )
      updateInputMessage(getNewInputMessage(app))
    },
    [app, updateInputMessage],
  )

  const handleToggleLiveVoice = useCallback(() => {
    if (conversationLoadRef.current) return
    liveVoiceRef.current.toggle()
  }, [])

  const handleUserMessageEditStart = useCallback((messageId: string) => {
    setEditingMessageId(messageId)
  }, [])

  const handleUserMessageEditCancel = useCallback(() => {
    setEditingMessageId(null)
  }, [])

  const handleUserMessageEditSave = useCallback(
    (
      messageId: string,
      content: SerializedEditorState,
      mentionables: Mentionable[],
    ) => {
      if (editorStateToPlainText(content).trim() === '') return
      setEditingMessageId(null)
      const originalMessage = latestChatMessagesRef.current.find(
        (message): message is ChatUserMessage =>
          message.role === 'user' && message.id === messageId,
      )
      const preservedUseVaultSearch = originalMessage?.useVaultSearch
      void handleUserMessageSubmitRef.current(
        {
          role: 'user',
          content,
          promptContent: null,
          id: messageId,
          mentionables,
          ...(preservedUseVaultSearch ? { useVaultSearch: true } : {}),
        },
        preservedUseVaultSearch,
      )
      bottomComposerRef.current?.focus()
    },
    [],
  )

  const handleRegenerate = useCallback(
    async (group: AssistantToolMessageGroup) => {
      if (
        isSubmitPendingRef.current ||
        isManualCompactingRef.current ||
        conversationLoadRef.current ||
        isRegenerateConfirmOpenRef.current
      ) {
        return
      }
      const firstGroupMessage = group[0]
      const lastGroupMessage = group[group.length - 1]
      if (!firstGroupMessage || !lastGroupMessage) return

      const messages = latestChatMessagesRef.current
      const groupStartIndex = messages.findIndex(
        (message) => message.id === firstGroupMessage.id,
      )
      const groupEndIndex = messages.findIndex(
        (message) => message.id === lastGroupMessage.id,
      )
      if (groupStartIndex <= 0 || groupEndIndex < groupStartIndex) return

      let precedingUserMessage: ChatUserMessage | null = null
      for (let i = groupStartIndex - 1; i >= 0; i--) {
        const candidate = messages[i]
        if (candidate.role === 'user') {
          precedingUserMessage = candidate
          break
        }
      }
      if (!precedingUserMessage) return

      const hasLaterMessages = groupEndIndex < messages.length - 1
      let messageToRegenerate: ChatUserMessage = precedingUserMessage

      if (hasLaterMessages) {
        const conversationId = currentConversationIdRef.current
        const targetUserMessageId = precedingUserMessage.id
        isRegenerateConfirmOpenRef.current = true
        let confirmed = false
        try {
          confirmed = await confirmAsync(app, {
            title: 'Regenerate earlier response',
            message:
              'Regenerating this response will remove all later messages in this chat.',
            ctaText: 'Regenerate',
          })
        } finally {
          isRegenerateConfirmOpenRef.current = false
        }
        if (!confirmed) return
        if (
          currentConversationIdRef.current !== conversationId ||
          isSubmitPendingRef.current ||
          isManualCompactingRef.current ||
          conversationLoadRef.current
        ) {
          return
        }
        const currentUserMessage = latestChatMessagesRef.current.find(
          (message): message is ChatUserMessage =>
            message.role === 'user' && message.id === targetUserMessageId,
        )
        if (!currentUserMessage) return
        messageToRegenerate = currentUserMessage
      }

      void handleUserMessageSubmitRef.current(
        {
          ...messageToRegenerate,
          promptContent: null,
        },
        messageToRegenerate.useVaultSearch,
      )
    },
    [app],
  )

  const handleToolCallUpdate: ToolCallUpdateHandler = useCallback(
    (messageId, toolCallId, response) => {
      const messages = latestChatMessagesRef.current
      const message = messages.find(
        (m): m is ChatToolMessage => m.id === messageId && m.role === 'tool',
      )
      const toolCall = message?.toolCalls.find(
        (t) => t.request.id === toolCallId,
      )
      // The result of a stopped call comes late, maybe into another conversation.
      if (!message || !toolCall || isToolCallFinished(toolCall.response)) return

      const updatedMessage: ChatToolMessage = {
        ...message,
        toolCalls: message.toolCalls.map((t) =>
          t === toolCall ? { ...t, response } : t,
        ),
      }
      updateChatMessages((prev) =>
        prev.map((m) => (m === message ? updatedMessage : m)),
      )

      // A response that is still being generated goes on from these calls.
      if (isResponding()) return
      // Resume the chat automatically if the request ends with this tool message
      // and all tool calls have completed. Live voice follows its own requests.
      const continuation = getContinuation(
        latestChatMessagesRef.current,
        messageId,
      )
      if (liveVoiceRef.current.handleToolMessage(updatedMessage, continuation))
        return
      if (!continuation) return
      setInterruptedTurn(null)
      submitChatMutateRef.current({
        chatMessages: continuation,
        conversationId: currentConversationIdRef.current,
      })
      requestAnimationFrame(() => {
        forceScrollToBottom()
      })
    },
    [forceScrollToBottom, isResponding, updateChatMessages],
  )

  // What the chat model answers. Live voice turns after it are answered by the
  // voice.
  const lastRequestMessage = useMemo(
    () => getLastRequestMessage(chatMessages),
    [chatMessages],
  )

  const showContinueResponseButton = useMemo(() => {
    /**
     * Display the button to continue response when:
     * 1. There is no ongoing generation
     * 2. The request ends with a tool message
     * 3. All tool calls within that message have completed
     */

    if (submitChatMutation.isPending) return false

    if (lastRequestMessage?.role !== 'tool') return false

    return lastRequestMessage.toolCalls.every((toolCall) =>
      isToolCallFinished(toolCall.response),
    )
  }, [submitChatMutation.isPending, lastRequestMessage])

  const handleContinueResponse = useCallback(() => {
    if (!lastRequestMessage) return
    setInlineError(null)
    setInterruptedTurn(null)
    submitChatMutation.mutate({
      chatMessages: chatMessages.slice(
        0,
        chatMessages.indexOf(lastRequestMessage) + 1,
      ),
      conversationId: currentConversationId,
    })
    requestAnimationFrame(() => {
      forceScrollToBottom()
    })
  }, [
    submitChatMutation,
    chatMessages,
    lastRequestMessage,
    currentConversationId,
    forceScrollToBottom,
  ])

  const activeInterruptedTurn = useMemo(() => {
    if (
      submitChatMutation.isPending ||
      isManualCompacting ||
      inlineError !== null ||
      showContinueResponseButton ||
      !interruptedTurn ||
      !lastRequestMessage
    ) {
      return null
    }
    if (
      interruptedTurn.conversationId !== currentConversationId ||
      interruptedTurn.lastMessageId !== lastRequestMessage.id
    ) {
      return null
    }
    if (
      interruptedTurn.kind === 'before-response' &&
      lastRequestMessage.role !== 'user'
    ) {
      return null
    }
    if (
      interruptedTurn.kind === 'partial-response' &&
      lastRequestMessage.role !== 'assistant'
    ) {
      return null
    }
    return interruptedTurn
  }, [
    submitChatMutation.isPending,
    isManualCompacting,
    inlineError,
    showContinueResponseButton,
    interruptedTurn,
    lastRequestMessage,
    currentConversationId,
  ])

  const handleRetryInterruptedTurn = useCallback(() => {
    if (isSubmitPendingRef.current || isManualCompactingRef.current) return
    if (!lastRequestMessage || lastRequestMessage.role !== 'user') return
    setInterruptedTurn(null)
    setInlineError(null)
    void handleUserMessageSubmitRef.current(
      {
        ...lastRequestMessage,
        promptContent: null,
      },
      lastRequestMessage.useVaultSearch,
    )
  }, [lastRequestMessage])

  const handleContinueInterruptedTurn = useCallback(() => {
    if (isSubmitPendingRef.current || isManualCompactingRef.current) return
    if (!lastRequestMessage || lastRequestMessage.role !== 'assistant') return
    setInterruptedTurn(null)
    setInlineError(null)
    submitChatMutation.mutate({
      chatMessages: chatMessages.slice(
        0,
        chatMessages.indexOf(lastRequestMessage) + 1,
      ),
      conversationId: currentConversationId,
      continueFromPartialAssistant: true,
    })
    requestAnimationFrame(() => {
      forceScrollToBottom()
    })
  }, [
    submitChatMutation,
    chatMessages,
    lastRequestMessage,
    currentConversationId,
    forceScrollToBottom,
  ])

  useEffect(() => {
    const updateConversationAsync = async () => {
      try {
        if (chatMessages.length > 0) {
          createOrUpdateConversation(currentConversationId, chatMessages)
        }
      } catch (error) {
        new Notice('Failed to save chat history')
        console.error('Failed to save chat history', error)
      }
    }
    updateConversationAsync()
  }, [currentConversationId, chatMessages, createOrUpdateConversation])

  // Updates the currentFile of the bottom composer when the active file changes
  const handleActiveFileChange = useCallback(() => {
    const activeFile = app.workspace.getActiveFile()
    if (!activeFile) return

    const mentionable: MentionableCurrentFile = {
      type: 'current-file',
      file: activeFile,
    }
    updateInputMessage((prevInputMessage) => ({
      ...prevInputMessage,
      mentionables: [
        mentionable,
        ...prevInputMessage.mentionables.filter(
          (m) => m.type !== 'current-file',
        ),
      ],
    }))
  }, [app.workspace, updateInputMessage])

  useEffect(() => {
    app.workspace.on('active-leaf-change', handleActiveFileChange)
    app.workspace.on('file-open', handleActiveFileChange)
    return () => {
      app.workspace.off('active-leaf-change', handleActiveFileChange)
      app.workspace.off('file-open', handleActiveFileChange)
    }
  }, [app.workspace, handleActiveFileChange])

  const hasActiveGeneration = useCallback(
    () => isSubmitPendingRef.current || isManualCompactingRef.current,
    [],
  )

  const stopGeneration = useCallback(() => {
    if (!isSubmitPendingRef.current && !isManualCompactingRef.current) {
      return false
    }
    cancelActiveManualCompaction()
    stopActiveStreams()
    return true
  }, [cancelActiveManualCompaction, stopActiveStreams])

  const handleChatContainerKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLDivElement>) => {
      if (
        event.key !== 'Escape' ||
        event.defaultPrevented ||
        event.nativeEvent?.isComposing ||
        event.nativeEvent?.keyCode === 229
      ) {
        return
      }
      if (!hasActiveGeneration()) {
        return
      }
      event.preventDefault()
      event.stopPropagation()
      stopGeneration()
    },
    [hasActiveGeneration, stopGeneration],
  )

  useImperativeHandle(ref, () => ({
    openNewChat: (selectedBlock?: MentionableBlockData) =>
      handleNewChat(selectedBlock),
    addSelectionToChat: (selectedBlock: MentionableBlockData) => {
      const mentionable: Omit<MentionableBlock, 'id'> = {
        type: 'block',
        ...selectedBlock,
      }

      const mentionableKey = getMentionableKey(
        serializeMentionable(mentionable),
      )
      setAddedBlockKey(mentionableKey)

      updateInputMessage((prevInputMessage) => {
        // Check if mentionable already exists
        if (
          prevInputMessage.mentionables.some(
            (m) =>
              getMentionableKey(serializeMentionable(m)) === mentionableKey,
          )
        ) {
          return prevInputMessage
        }
        return {
          ...prevInputMessage,
          mentionables: [...prevInputMessage.mentionables, mentionable],
        }
      })
    },
    addMentionablesToChat: (
      mentionables: (MentionableFile | MentionableFolder)[],
    ) => {
      if (mentionables.length === 0) return

      updateInputMessage((prevInputMessage) => {
        const mergedMentionables = mergeUniqueMentionables(
          prevInputMessage.mentionables,
          mentionables,
        )
        if (
          mergedMentionables.length === prevInputMessage.mentionables.length
        ) {
          return prevInputMessage
        }
        return {
          ...prevInputMessage,
          mentionables: mergedMentionables,
        }
      })
    },
    focusMessage: () => {
      bottomComposerRef.current?.focus()
    },
    stopGeneration,
    hasActiveGeneration,
  }))

  // User message IDs where older turns were dropped via requestStartId cutoff
  // without a preceding clientCompaction summary anchor.
  const trimmedStartUserMessageIds = useMemo(() => {
    const ids = new Set<string>()
    for (const message of chatMessages) {
      if (message.role !== 'assistant' || !message.requestStartId) continue
      const targetIndex = chatMessages.findIndex(
        (m) => m.id === message.requestStartId,
      )
      if (targetIndex <= 0 || chatMessages[targetIndex].role !== 'user') {
        continue
      }
      let hasPrecedingClientCompaction = false
      for (let i = targetIndex - 1; i >= 0; i--) {
        const prev = chatMessages[i]
        if (prev.role === 'user') break
        if (prev.role === 'assistant' && prev.clientCompaction) {
          hasPrecedingClientCompaction = true
          break
        }
      }
      if (!hasPrecedingClientCompaction) {
        ids.add(message.requestStartId)
      }
    }
    return ids
  }, [chatMessages])

  const isChatBusy = submitChatMutation.isPending || isManualCompacting

  return (
    <ApplyProgressContext.Provider value={applyProgressStore}>
      <ChatBusyContext.Provider value={isChatBusy}>
        <Tooltip.Provider delayDuration={0}>
          <div
            className="smtcmp-chat-container"
            onKeyDown={handleChatContainerKeyDown}
          >
            <div className="smtcmp-chat-header">
              <h1 className="smtcmp-chat-header-title">Chat</h1>
              <div className="smtcmp-chat-header-buttons">
                <button
                  onClick={() => handleNewChat()}
                  className="clickable-icon"
                  aria-label="New Chat"
                >
                  <Plus size={18} />
                </button>
                <button
                  type="button"
                  onClick={() => {
                    void handleExportConversation()
                  }}
                  disabled={chatMessages.length === 0}
                  className="clickable-icon"
                  aria-label="Export to Markdown"
                >
                  <Download size={18} />
                </button>
                <ChatListDropdown
                  chatList={chatList}
                  currentConversationId={currentConversationId}
                  onSelect={handleSelectConversation}
                  onDelete={handleDeleteConversation}
                  onUpdateTitle={handleUpdateConversationTitle}
                  onTogglePin={handleTogglePinConversation}
                  onToggleArchive={handleToggleArchiveConversation}
                >
                  {chatHistoryIcon}
                </ChatListDropdown>
                <button
                  onClick={() => {
                    new TemplateSectionModal(app).open()
                  }}
                  className="clickable-icon"
                  aria-label="Prompt Templates"
                >
                  <Book size={18} />
                </button>
              </div>
            </div>
            <div className="smtcmp-chat-messages-container">
              <div className="smtcmp-chat-messages" ref={chatMessagesRef}>
                {hasHiddenOlderMessages && (
                  <div
                    ref={topSentinelRef}
                    className="smtcmp-chat-load-older-container"
                  >
                    <button
                      type="button"
                      className="smtcmp-chat-load-older-btn"
                      onClick={handleLoadOlderMessages}
                    >
                      Load earlier messages
                    </button>
                  </div>
                )}
                {visibleGroupedChatMessages.map(
                  (messageOrGroup, sliceIndex) => {
                    const fullIndex = effectiveWindowStartIndex + sliceIndex
                    const isDimmed =
                      editingGroupIndex !== -1 && fullIndex > editingGroupIndex
                    const isUserMessage = !Array.isArray(messageOrGroup)
                    const hasPrecedingUserMessage =
                      firstUserGroupIndex !== -1 &&
                      fullIndex > firstUserGroupIndex

                    const isApplyingInGroup =
                      !isUserMessage &&
                      applyingBlockId !== null &&
                      messageOrGroup.some((message) =>
                        applyingBlockId.startsWith(`${message.id}:`),
                      )

                    if (isUserMessage) {
                      const preUserDividerLabel =
                        autoCompactionProgress?.targetUserMessageId ===
                        messageOrGroup.id
                          ? 'Compacting earlier messages…'
                          : trimmedStartUserMessageIds.has(messageOrGroup.id)
                            ? 'Earlier messages trimmed from context'
                            : null

                      const userItem = (
                        <UserMessageItem
                          key={messageOrGroup.id}
                          message={messageOrGroup}
                          isEditing={editingMessageId === messageOrGroup.id}
                          hasLaterMessages={
                            fullIndex < groupedChatMessages.length - 1
                          }
                          onEditStart={handleUserMessageEditStart}
                          onEditCancel={handleUserMessageEditCancel}
                          onEditSave={handleUserMessageEditSave}
                        />
                      )

                      const content = isDimmed ? (
                        <div
                          key={`dimmed-${messageOrGroup.id}`}
                          className="smtcmp-chat-message-dimmed"
                        >
                          {userItem}
                        </div>
                      ) : (
                        userItem
                      )

                      return preUserDividerLabel ? (
                        <Fragment key={`user-boundary-${messageOrGroup.id}`}>
                          <CompactionDivider label={preUserDividerLabel} />
                          {content}
                        </Fragment>
                      ) : (
                        content
                      )
                    }

                    const groupCompaction = [...messageOrGroup]
                      .reverse()
                      .find(
                        (message): message is ChatAssistantMessage =>
                          message.role === 'assistant' &&
                          Boolean(message.clientCompaction),
                      )?.clientCompaction
                    const compactionDividerLabel = groupCompaction
                      ? groupCompaction.mode === 'manual'
                        ? 'Conversation compacted'
                        : 'Earlier messages compacted'
                      : null
                    const isCompactionOnlyGroup = messageOrGroup.every(
                      isClientCompactionOnlyMessage,
                    )

                    if (isCompactionOnlyGroup && compactionDividerLabel) {
                      const divider = (
                        <CompactionDivider
                          key={`compaction-${messageOrGroup[0]?.id ?? fullIndex}`}
                          label={compactionDividerLabel}
                          summary={groupCompaction?.summary}
                          customInstructions={
                            groupCompaction?.customInstructions
                          }
                        />
                      )
                      return isDimmed ? (
                        <div
                          key={`dimmed-${messageOrGroup[0]?.id ?? fullIndex}`}
                          className="smtcmp-chat-message-dimmed"
                        >
                          {divider}
                        </div>
                      ) : (
                        divider
                      )
                    }

                    const item = (
                      <AssistantToolMessageGroupItem
                        key={messageOrGroup[0]?.id}
                        messages={messageOrGroup}
                        conversationId={currentConversationId}
                        applyingBlockId={
                          isApplyingInGroup ? applyingBlockId : null
                        }
                        onApply={handleApply}
                        onCancelApply={cancelActiveApply}
                        onToolCallUpdate={handleToolCallUpdate}
                        onRegenerate={handleRegenerate}
                        canRegenerate={hasPrecedingUserMessage}
                        streamStartedAt={
                          submitChatMutation.isPending &&
                          messageOrGroup.some(
                            (message) => message === lastRequestMessage,
                          )
                            ? submitChatMutation.submittedAt
                            : undefined
                        }
                      />
                    )

                    const groupContent = isDimmed ? (
                      <div
                        key={`dimmed-${messageOrGroup[0]?.id ?? fullIndex}`}
                        className="smtcmp-chat-message-dimmed"
                      >
                        {item}
                      </div>
                    ) : (
                      item
                    )

                    return compactionDividerLabel ? (
                      <Fragment
                        key={`group-boundary-${messageOrGroup[0]?.id ?? fullIndex}`}
                      >
                        {groupContent}
                        <CompactionDivider
                          label={compactionDividerLabel}
                          summary={groupCompaction?.summary}
                          customInstructions={
                            groupCompaction?.customInstructions
                          }
                        />
                      </Fragment>
                    ) : (
                      groupContent
                    )
                  },
                )}
                {isManualCompacting && (
                  <CompactionDivider label="Compacting conversation…" />
                )}
                <QueryProgress
                  state={queryProgress}
                  onOpenSettings={() => {
                    plugin.openSettings('rag')
                  }}
                  onRetry={
                    failedSubmission
                      ? () => {
                          void handleUserMessageSubmit(
                            failedSubmission.message,
                            failedSubmission.useVaultSearch,
                          )
                        }
                      : undefined
                  }
                  onSendWithoutVaultSearch={
                    failedSubmission?.useVaultSearch
                      ? () => {
                          void handleUserMessageSubmit(
                            failedSubmission.message,
                            false,
                          )
                        }
                      : undefined
                  }
                />
                {inlineError && (
                  <ChatErrorCard
                    kind={inlineError.kind}
                    classified={inlineError.classified}
                    onRetry={
                      inlineError.kind === 'apply' ||
                      inlineError.retryPayload ||
                      inlineError.retryUserMessage ||
                      inlineError.retryCompaction
                        ? handleRetryError
                        : undefined
                    }
                    isRetrying={
                      inlineError.kind === 'apply'
                        ? applyingBlockId !== null
                        : submitChatMutation.isPending || isManualCompacting
                    }
                    onOpenSettings={handleOpenSettings}
                    onCopyDiagnostics={handleCopyDiagnostics}
                    onDismiss={() => setInlineError(null)}
                  />
                )}
                {showContinueResponseButton && (
                  <div className="smtcmp-continue-response-button-container">
                    <button
                      className="smtcmp-continue-response-button"
                      onClick={handleContinueResponse}
                    >
                      <div>Continue Response</div>
                    </button>
                  </div>
                )}
                {activeInterruptedTurn && (
                  <div className="smtcmp-continue-response-button-container">
                    <button
                      type="button"
                      className="smtcmp-continue-response-button"
                      onClick={
                        activeInterruptedTurn.kind === 'before-response'
                          ? handleRetryInterruptedTurn
                          : handleContinueInterruptedTurn
                      }
                    >
                      <div>
                        {activeInterruptedTurn.kind === 'before-response'
                          ? 'Retry'
                          : 'Continue'}
                      </div>
                    </button>
                  </div>
                )}
              </div>
              {(submitChatMutation.isPending ||
                isManualCompacting ||
                isScrolledAway) && (
                <div className="smtcmp-chat-floating-controls">
                  {(submitChatMutation.isPending || isManualCompacting) && (
                    <button
                      onClick={() => {
                        stopGeneration()
                      }}
                      className="smtcmp-stop-gen-btn"
                    >
                      <CircleStop size={16} />
                      <div>
                        {isManualCompacting
                          ? 'Stop Compacting'
                          : 'Stop Generation'}
                      </div>
                    </button>
                  )}
                  {isScrolledAway && (
                    <button
                      type="button"
                      onClick={forceScrollToBottom}
                      className="smtcmp-scroll-to-bottom-btn"
                      aria-label="Scroll to bottom"
                    >
                      <ArrowDown size={16} />
                    </button>
                  )}
                </div>
              )}
            </div>
            {liveVoice.isActive && <LiveVoicePanel {...liveVoice.panelProps} />}
            <ChatUserInput
              key={inputMessage.id} // this is needed to clear the editor when the user submits a new message
              ref={bottomComposerRef}
              initialSerializedEditorState={inputMessage.content}
              onChange={handleInputContentChange}
              onSubmit={handleComposerSubmit}
              mentionables={inputMessage.mentionables}
              setMentionables={handleSetMentionables}
              autoFocus
              addedBlockKey={addedBlockKey}
              onToggleLiveVoice={handleToggleLiveVoice}
              isLiveVoiceActive={liveVoice.isActive}
              sendShortcut={settings.chatOptions.sendShortcut}
            />
          </div>
        </Tooltip.Provider>
      </ChatBusyContext.Provider>
    </ApplyProgressContext.Provider>
  )
})

Chat.displayName = 'Chat'

export default Chat
