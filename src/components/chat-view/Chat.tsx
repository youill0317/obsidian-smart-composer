import { useMutation } from '@tanstack/react-query'
import { Book, CircleStop, History, Plus } from 'lucide-react'
import { App, Notice, apiVersion } from 'obsidian'
import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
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
import { useChatHistory } from '../../hooks/useChatHistory'
import {
  AssistantToolMessageGroup,
  ChatMessage,
  ChatToolMessage,
  ChatUserMessage,
} from '../../types/chat'
import {
  MentionableBlock,
  MentionableBlockData,
  MentionableCurrentFile,
} from '../../types/mentionable'
import { applyChangesToFile } from '../../utils/chat/apply'
import {
  NormalizedChatError,
  normalizeChatError,
  openSmartComposerSettings,
} from '../../utils/chat/chat-error'
import {
  getMentionableKey,
  serializeMentionable,
} from '../../utils/chat/mentionable'
import {
  getContinuation,
  getLastRequestMessage,
  mergeCompiledMessages,
} from '../../utils/chat/merge-response-messages'
import { groupAssistantAndToolMessages } from '../../utils/chat/message-groups'
import { PromptGenerator } from '../../utils/chat/promptGenerator'
import { isToolCallFinished } from '../../utils/chat/tool-calls'
import {
  buildDiagnosticsReport,
  collectKnownSecrets,
  diagnosticsBuffer,
  redactText,
} from '../../utils/diagnostics/diagnostics'
import {
  ClassifiedError,
  ErrorCategory,
  classifyError,
} from '../../utils/diagnostics/error-classifier'
import { readTFileContent } from '../../utils/obsidian'
import { TemplateSectionModal } from '../modals/TemplateSectionModal'

import AssistantToolMessageGroupItem from './AssistantToolMessageGroupItem'
import ChatUserInput, { ChatUserInputRef } from './chat-input/ChatUserInput'
import { editorStateToPlainText } from './chat-input/utils/editor-state-to-plain-text'
import { ChatErrorCard } from './ChatErrorCard'
import { ChatListDropdown } from './ChatListDropdown'
import { LiveVoicePanel } from './LiveVoicePanel'
import QueryProgress, { QueryProgressState } from './QueryProgress'
import { ToolCallUpdateHandler } from './ToolMessage'
import { useAutoScroll } from './useAutoScroll'
import {
  SubmitChatVariables,
  useChatStreamManager,
} from './useChatStreamManager'
import { useLiveVoice } from './useLiveVoice'
import UserMessageItem from './UserMessageItem'

type InlineChatError = {
  kind: 'chat' | 'apply'
  category: ErrorCategory
  error: NormalizedChatError
  guidance?: string
  onRetry?: () => void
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

export type ChatRef = {
  openNewChat: (selectedBlock?: MentionableBlockData) => void
  addSelectionToChat: (selectedBlock: MentionableBlockData) => void
  focusMessage: () => void
}

export type ChatProps = {
  selectedBlock?: MentionableBlockData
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
  const [focusedMessageId, setFocusedMessageId] = useState<string | null>(null)
  const [currentConversationId, setCurrentConversationId] =
    useState<string>(uuidv4())
  const [queryProgress, setQueryProgress] = useState<QueryProgressState>({
    type: 'idle',
  })
  const [inlineError, setInlineError] = useState<InlineChatError | null>(null)
  const [isCompiling, setIsCompiling] = useState(false)
  const submitChatMutateRef = useRef<
    ((variables: SubmitChatVariables) => void) | null
  >(null)
  // The state React last rendered can lag behind these two.
  const latestChatMessagesRef = useRef(chatMessages)
  const currentConversationIdRef = useRef(currentConversationId)
  // Set while a conversation loads, so it also tells whether a load is in
  // progress. Each load sets its own object, and an older load is dropped.
  const conversationLoadRef = useRef<object | null>(null)

  const groupedChatMessages: (ChatUserMessage | AssistantToolMessageGroup)[] =
    useMemo(() => {
      return groupAssistantAndToolMessages(chatMessages)
    }, [chatMessages])

  const chatUserInputRefs = useRef<Map<string, ChatUserInputRef>>(new Map())
  const chatMessagesRef = useRef<HTMLDivElement>(null)

  const { autoScrollToBottom, forceScrollToBottom } = useAutoScroll({
    scrollContainerRef: chatMessagesRef,
  })

  const updateChatMessages = useCallback(
    (updater: (messages: ChatMessage[]) => ChatMessage[]) => {
      latestChatMessagesRef.current = updater(latestChatMessagesRef.current)
      setChatMessages(latestChatMessagesRef.current)
    },
    [],
  )

  const sanitizeNormalizedError = useCallback(
    (error: NormalizedChatError): NormalizedChatError => {
      const knownSecrets = collectKnownSecrets(settings)
      return {
        ...error,
        message: redactText(error.message, knownSecrets),
        details: error.details
          ? redactText(error.details, knownSecrets)
          : undefined,
      }
    },
    [settings],
  )

  const handleOpenSettings = useCallback(() => {
    openSmartComposerSettings(app)
  }, [app])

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
    (
      error: Error,
      classified: ClassifiedError,
      variables: SubmitChatVariables,
    ) => {
      const normalized = normalizeChatError(error, { context: 'stream' })
      setInlineError({
        kind: 'chat',
        category: classified.category,
        error: sanitizeNormalizedError({
          ...normalized,
          showSettingsButton:
            normalized.showSettingsButton || classified.openSettingsRecommended,
        }),
        guidance: classified.guidance,
        onRetry: classified.retryable
          ? () => {
              setInlineError(null)
              submitChatMutateRef.current?.(variables)
            }
          : undefined,
      })
      requestAnimationFrame(() => {
        autoScrollToBottom()
      })
    },
    [autoScrollToBottom, sanitizeNormalizedError],
  )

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
  })
  submitChatMutateRef.current = submitChatMutation.mutate

  const liveVoice = useLiveVoice({
    conversationId: currentConversationId,
    chatMessages,
    latestChatMessagesRef,
    updateChatMessages,
    inputMentionables: inputMessage.mentionables,
    // Sent attachments leave the input, as with a typed message. The current
    // file stays, as in a new input.
    onInputMentionablesSent: (sent) => {
      chatUserInputRefs.current
        .get(inputMessage.id)
        ?.removeMentionables(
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

  const registerChatUserInputRef = (
    id: string,
    ref: ChatUserInputRef | null,
  ) => {
    if (ref) {
      chatUserInputRefs.current.set(id, ref)
    } else {
      chatUserInputRefs.current.delete(id)
    }
  }

  const saveCurrentConversation = useCallback(async () => {
    if (latestChatMessagesRef.current.length > 0) {
      await saveConversation(
        currentConversationIdRef.current,
        latestChatMessagesRef.current,
      )
    }
  }, [saveConversation])

  useEffect(() => {
    return () => {
      endLiveVoice()
      saveCurrentConversation().catch(notifySaveError)
    }
  }, [endLiveVoice, saveCurrentConversation])

  const handleLoadConversation = async (conversationId: string) => {
    const load = {}
    conversationLoadRef.current = load
    try {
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
      abortActiveStreams()
      currentConversationIdRef.current = conversationId
      setCurrentConversationId(conversationId)
      updateChatMessages(() => conversation)
      const newInputMessage = getNewInputMessage(app)
      setInputMessage(newInputMessage)
      setFocusedMessageId(newInputMessage.id)
      setIsCompiling(false)
      setQueryProgress({
        type: 'idle',
      })
      setInlineError(null)
    } catch (error) {
      new Notice('Failed to load conversation')
      console.error('Failed to load conversation', error)
    } finally {
      if (conversationLoadRef.current === load) {
        conversationLoadRef.current = null
      }
    }
  }

  const handleNewChat = (selectedBlock?: MentionableBlockData) => {
    conversationLoadRef.current = null
    endLiveVoice()
    abortActiveStreams()
    saveCurrentConversation().catch(notifySaveError)
    const newConversationId = uuidv4()
    currentConversationIdRef.current = newConversationId
    setCurrentConversationId(newConversationId)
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
    setInputMessage(newInputMessage)
    setFocusedMessageId(newInputMessage.id)
    setIsCompiling(false)
    setQueryProgress({
      type: 'idle',
    })
    setInlineError(null)
  }

  // A message that is already in the chat replaces itself and all after it.
  const handleUserMessageSubmit = async (
    message: ChatUserMessage,
    useVaultSearch?: boolean,
    options?: { fromComposer?: boolean },
  ) => {
    if (conversationLoadRef.current) return
    endLiveVoice()
    const requestGeneration = abortActiveStreams({ withdrawApprovals: true })
    setIsCompiling(true)
    setQueryProgress({
      type: 'idle',
    })
    setInlineError(null)

    // Update the chat history to show the new user message
    updateChatMessages((prev) => {
      const index = prev.findIndex(({ id }) => id === message.id)
      return [...(index === -1 ? prev : prev.slice(0, index)), message]
    })
    requestAnimationFrame(() => {
      forceScrollToBottom()
    })

    try {
      const messagesToSend = latestChatMessagesRef.current
      const compiledMessages = await Promise.all(
        messagesToSend.map(async (chatMessage) => {
          if (chatMessage.role !== 'user') return chatMessage
          if (chatMessage.id === message.id) {
            return {
              ...chatMessage,
              ...(await promptGenerator.compileUserMessage({
                message: chatMessage,
                previousMessages: messagesToSend.slice(0, -1),
                useVaultSearch,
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

      // Live voice, a new submission or a conversation switch took over.
      if (!isRequestCurrent(requestGeneration)) return

      if (options?.fromComposer) {
        setInputMessage((prev) =>
          prev.id === message.id ? getNewInputMessage(app) : prev,
        )
      }

      const { chatMessages, requestMessages } = mergeCompiledMessages(
        latestChatMessagesRef.current,
        compiledMessages,
      )
      updateChatMessages(() => chatMessages)
      submitChatMutation.mutate({
        chatMessages: requestMessages,
        conversationId: currentConversationIdRef.current,
      })
    } catch (error) {
      if (!isRequestCurrent(requestGeneration)) return
      console.error('Failed to submit user message', error)
      setQueryProgress({
        type: 'idle',
      })
      const classified = classifyError(error)
      const activeChatModel = settings.chatModels.find(
        (m) => m.id === settings.chatModelId,
      )
      diagnosticsBuffer.recordError(
        {
          source: 'chat',
          category: classified.category,
          providerType: activeChatModel?.providerType,
          modelId: settings.chatModelId,
          message:
            error instanceof Error ? error.message : String(error ?? 'Unknown'),
        },
        collectKnownSecrets(settings),
      )
      const normalized = normalizeChatError(error, {
        context: 'compile',
        useVaultSearch,
      })
      setInlineError({
        kind: 'chat',
        category: classified.category,
        error: sanitizeNormalizedError({
          ...normalized,
          showSettingsButton:
            normalized.showSettingsButton || classified.openSettingsRecommended,
        }),
        guidance: classified.guidance,
        onRetry: () => {
          void handleUserMessageSubmit(message, useVaultSearch, options)
        },
      })
      requestAnimationFrame(() => {
        autoScrollToBottom()
      })
    } finally {
      if (isRequestCurrent(requestGeneration)) {
        setIsCompiling(false)
      }
    }
  }

  const handleRegenerate = (userMessage: ChatUserMessage) => {
    if (isCompiling || submitChatMutation.isPending) return
    const { liveVoice: _, ...messageToRegenerate } = userMessage
    void handleUserMessageSubmit(
      {
        ...messageToRegenerate,
        promptContent: null,
      },
      userMessage.similaritySearchResults !== undefined,
    )
  }

  const applyMutation = useMutation({
    mutationFn: async ({
      blockToApply,
      chatMessages,
    }: {
      blockToApply: string
      chatMessages: ChatMessage[]
    }) => {
      const activeFile = app.workspace.getActiveFile()
      if (!activeFile) {
        throw new Error(
          'No file is currently open to apply changes. Please open a file and try again.',
        )
      }
      const activeFileContent = await readTFileContent(activeFile, app)

      const { providerClient, model } = getChatModelClient({
        modelId: settings.applyModelId,
        settings,
        setSettings,
      })

      const updatedFileContent = await applyChangesToFile({
        blockToApply,
        currentFile: activeFile,
        currentFileContent: activeFileContent,
        chatMessages,
        providerClient,
        model,
      })
      if (!updatedFileContent) {
        throw new Error('Failed to apply changes')
      }

      await app.workspace.getLeaf(true).setViewState({
        type: APPLY_VIEW_TYPE,
        active: true,
        state: {
          file: activeFile,
          originalContent: activeFileContent,
          newContent: updatedFileContent,
        } satisfies ApplyViewState,
      })
    },
    onError: (error, variables) => {
      const classified = classifyError(error)
      const applyModel = settings.chatModels.find(
        (m) => m.id === settings.applyModelId,
      )
      diagnosticsBuffer.recordError(
        {
          source: 'apply',
          category: classified.category,
          providerType: applyModel?.providerType,
          modelId: settings.applyModelId,
          message:
            error instanceof Error ? error.message : String(error ?? 'Unknown'),
        },
        collectKnownSecrets(settings),
      )
      console.error('Failed to apply changes', error)
      const normalized = normalizeChatError(error, { context: 'stream' })
      setInlineError({
        kind: 'apply',
        category: classified.category,
        error: sanitizeNormalizedError({
          title:
            classified.category === 'unknown'
              ? 'Apply failed'
              : normalized.title,
          message:
            classified.category === 'unknown'
              ? classified.message
              : normalized.message,
          details: normalized.details ?? classified.rawMessage,
          showSettingsButton:
            normalized.showSettingsButton || classified.openSettingsRecommended,
        }),
        guidance: classified.guidance,
        onRetry: classified.retryable
          ? () => {
              setInlineError(null)
              applyMutation.mutate(variables)
            }
          : undefined,
      })
      requestAnimationFrame(() => {
        autoScrollToBottom()
      })
    },
  })

  const handleApply = useCallback(
    (blockToApply: string, chatMessages: ChatMessage[]) => {
      setInlineError(null)
      applyMutation.mutate({ blockToApply, chatMessages })
    },
    [applyMutation],
  )

  const handleToolCallUpdate: ToolCallUpdateHandler = (
    messageId,
    toolCallId,
    response,
  ) => {
    const messages = latestChatMessagesRef.current
    const message = messages.find(
      (m): m is ChatToolMessage => m.id === messageId && m.role === 'tool',
    )
    const toolCall = message?.toolCalls.find((t) => t.request.id === toolCallId)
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
    if (liveVoice.handleToolMessage(updatedMessage, continuation)) return
    if (!continuation) return
    submitChatMutation.mutate({
      chatMessages: continuation,
      conversationId: currentConversationIdRef.current,
    })
    requestAnimationFrame(() => {
      forceScrollToBottom()
    })
  }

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
    submitChatMutation.mutate({
      chatMessages: chatMessages.slice(
        0,
        chatMessages.indexOf(lastRequestMessage) + 1,
      ),
      conversationId: currentConversationId,
    })
  }, [
    submitChatMutation,
    chatMessages,
    lastRequestMessage,
    currentConversationId,
  ])

  useEffect(() => {
    setFocusedMessageId(inputMessage.id)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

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

  // Updates the currentFile of the focused message (input or chat history)
  // This happens when active file changes or focused message changes
  const handleActiveFileChange = useCallback(() => {
    const activeFile = app.workspace.getActiveFile()
    if (!activeFile) return
    if (!focusedMessageId) return

    const mentionable: MentionableCurrentFile = {
      type: 'current-file',
      file: activeFile,
    }
    const withActiveFile = (message: ChatUserMessage): ChatUserMessage => ({
      ...message,
      mentionables: [
        mentionable,
        ...message.mentionables.filter(
          (mentionable) => mentionable.type !== 'current-file',
        ),
      ],
    })

    // The input also follows while an earlier message has the focus, unless the
    // mention was removed from it.
    setInputMessage((prevInputMessage) =>
      prevInputMessage.id === focusedMessageId ||
      prevInputMessage.mentionables.some((m) => m.type === 'current-file')
        ? withActiveFile(prevInputMessage)
        : prevInputMessage,
    )
    if (inputMessage.id !== focusedMessageId) {
      updateChatMessages((prevChatHistory) =>
        prevChatHistory.map((message) =>
          message.id === focusedMessageId && message.role === 'user'
            ? withActiveFile(message)
            : message,
        ),
      )
    }
  }, [app.workspace, focusedMessageId, inputMessage.id, updateChatMessages])

  useEffect(() => {
    app.workspace.on('active-leaf-change', handleActiveFileChange)
    app.workspace.on('file-open', handleActiveFileChange)
    return () => {
      app.workspace.off('active-leaf-change', handleActiveFileChange)
      app.workspace.off('file-open', handleActiveFileChange)
    }
  }, [app.workspace, handleActiveFileChange])

  useImperativeHandle(ref, () => ({
    openNewChat: (selectedBlock?: MentionableBlockData) =>
      handleNewChat(selectedBlock),
    addSelectionToChat: (selectedBlock: MentionableBlockData) => {
      const mentionable: Omit<MentionableBlock, 'id'> = {
        type: 'block',
        ...selectedBlock,
      }

      setAddedBlockKey(getMentionableKey(serializeMentionable(mentionable)))

      if (focusedMessageId === inputMessage.id) {
        setInputMessage((prevInputMessage) => {
          const mentionableKey = getMentionableKey(
            serializeMentionable(mentionable),
          )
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
      } else {
        updateChatMessages((prevChatHistory) =>
          prevChatHistory.map((message) => {
            if (message.id === focusedMessageId && message.role === 'user') {
              const mentionableKey = getMentionableKey(
                serializeMentionable(mentionable),
              )
              // Check if mentionable already exists
              if (
                message.mentionables.some(
                  (m) =>
                    getMentionableKey(serializeMentionable(m)) ===
                    mentionableKey,
                )
              ) {
                return message
              }
              return {
                ...message,
                mentionables: [...message.mentionables, mentionable],
              }
            }
            return message
          }),
        )
      }
    },
    focusMessage: () => {
      if (!focusedMessageId) return
      chatUserInputRefs.current.get(focusedMessageId)?.focus()
    },
  }))

  return (
    <div className="smtcmp-chat-container">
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
          <ChatListDropdown
            chatList={chatList}
            currentConversationId={currentConversationId}
            onSelect={async (conversationId) => {
              if (conversationId === currentConversationId) return
              await handleLoadConversation(conversationId)
            }}
            onDelete={async (conversationId) => {
              await deleteConversation(conversationId)
              if (conversationId === currentConversationId) {
                const nextConversation = chatList.find(
                  (chat) => chat.id !== conversationId,
                )
                if (nextConversation) {
                  void handleLoadConversation(nextConversation.id)
                } else {
                  handleNewChat()
                }
              }
            }}
            onUpdateTitle={async (conversationId, newTitle) => {
              await updateConversationTitle(conversationId, newTitle)
            }}
          >
            <History size={18} />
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
          {groupedChatMessages.map((messageOrGroup, index) =>
            !Array.isArray(messageOrGroup) ? (
              <UserMessageItem
                key={messageOrGroup.id}
                message={messageOrGroup}
                chatUserInputRef={(ref) =>
                  registerChatUserInputRef(messageOrGroup.id, ref)
                }
                onInputChange={(content) => {
                  updateChatMessages((prevChatHistory) =>
                    prevChatHistory.map((msg) =>
                      msg.role === 'user' && msg.id === messageOrGroup.id
                        ? {
                            ...msg,
                            content,
                          }
                        : msg,
                    ),
                  )
                }}
                onSubmit={(content, useVaultSearch) => {
                  if (editorStateToPlainText(content).trim() === '') return
                  void handleUserMessageSubmit(
                    {
                      role: 'user',
                      content: content,
                      promptContent: null,
                      id: messageOrGroup.id,
                      mentionables: messageOrGroup.mentionables,
                    },
                    useVaultSearch,
                  )
                  chatUserInputRefs.current.get(inputMessage.id)?.focus()
                }}
                onFocus={() => {
                  setFocusedMessageId(messageOrGroup.id)
                }}
                onMentionablesChange={(mentionables) => {
                  updateChatMessages((prevChatHistory) =>
                    prevChatHistory.map((msg) =>
                      msg.id === messageOrGroup.id
                        ? { ...msg, mentionables }
                        : msg,
                    ),
                  )
                }}
              />
            ) : (
              (() => {
                let precedingUserMessage: ChatUserMessage | undefined
                for (let i = index - 1; i >= 0; i--) {
                  const candidate = groupedChatMessages[i]
                  if (!Array.isArray(candidate)) {
                    precedingUserMessage = candidate
                    break
                  }
                }
                return (
                  <AssistantToolMessageGroupItem
                    key={messageOrGroup.at(0)?.id}
                    messages={messageOrGroup}
                    contextMessages={groupedChatMessages
                      .slice(0, index + 1)
                      .flatMap((messageOrGroup): ChatMessage[] =>
                        !Array.isArray(messageOrGroup)
                          ? [messageOrGroup]
                          : messageOrGroup,
                      )}
                    conversationId={currentConversationId}
                    isApplying={applyMutation.isPending}
                    onApply={handleApply}
                    onToolCallUpdate={handleToolCallUpdate}
                    onRegenerate={
                      precedingUserMessage
                        ? () => handleRegenerate(precedingUserMessage)
                        : undefined
                    }
                    isRegenerateDisabled={
                      isCompiling ||
                      submitChatMutation.isPending ||
                      !precedingUserMessage
                    }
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
              })()
            ),
          )}
          <QueryProgress state={queryProgress} />
          {inlineError && (
            <ChatErrorCard
              kind={inlineError.kind}
              category={inlineError.category}
              error={inlineError.error}
              guidance={inlineError.guidance}
              onRetry={inlineError.onRetry}
              onDismiss={() => setInlineError(null)}
              onOpenSettings={handleOpenSettings}
              onCopyDiagnostics={handleCopyDiagnostics}
              isRetrying={
                inlineError.kind === 'apply'
                  ? applyMutation.isPending
                  : isCompiling || submitChatMutation.isPending
              }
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
        </div>
        {submitChatMutation.isPending && (
          <button onClick={stopActiveStreams} className="smtcmp-stop-gen-btn">
            <CircleStop size={16} />
            <div>Stop Generation</div>
          </button>
        )}
      </div>
      {liveVoice.isActive && <LiveVoicePanel {...liveVoice.panelProps} />}
      <ChatUserInput
        key={inputMessage.id} // this is needed to clear the editor when the user submits a new message
        ref={(ref) => registerChatUserInputRef(inputMessage.id, ref)}
        initialSerializedEditorState={inputMessage.content}
        onChange={(content) => {
          setInputMessage((prevInputMessage) => ({
            ...prevInputMessage,
            content,
          }))
        }}
        onSubmit={(content, useVaultSearch) => {
          if (editorStateToPlainText(content).trim() === '') return
          if (conversationLoadRef.current) return
          void handleUserMessageSubmit(
            { ...inputMessage, content },
            useVaultSearch,
            { fromComposer: true },
          )
        }}
        onFocus={() => {
          setFocusedMessageId(inputMessage.id)
        }}
        mentionables={inputMessage.mentionables}
        setMentionables={(mentionables) => {
          setInputMessage((prevInputMessage) => ({
            ...prevInputMessage,
            mentionables,
          }))
        }}
        autoFocus
        addedBlockKey={addedBlockKey}
        onToggleLiveVoice={() => {
          if (conversationLoadRef.current) return
          liveVoice.toggle()
        }}
        isLiveVoiceActive={liveVoice.isActive}
      />
    </div>
  )
})

Chat.displayName = 'Chat'

export default Chat
