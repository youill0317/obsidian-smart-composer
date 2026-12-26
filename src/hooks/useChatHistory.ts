import debounce from 'lodash.debounce'
import isEqual from 'lodash.isequal'
import { App, TFile } from 'obsidian'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

import { editorStateToPlainText } from '../components/chat-view/chat-input/utils/editor-state-to-plain-text'
import { useApp } from '../contexts/app-context'
import {
  ChatConversation,
  ChatConversationMetadata,
  ChatSystemPromptConfig,
} from '../database/json/chat/types'
import {
  ChatMessage,
  ChatToolMessage,
  SerializedChatMessage,
} from '../types/chat'
import { Mentionable } from '../types/mentionable'
import { ToolCallResponseStatus } from '../types/tool-call.types'
import {
  ensureVaultFolderExists,
  formatConversationToMarkdown,
  resolveUniqueMarkdownPath,
} from '../utils/chat/export-markdown'
import {
  deserializeMentionable,
  serializeMentionable,
} from '../utils/chat/mentionable'

import { useChatManager } from './useJsonManagers'

export type ExportConversationOptions = {
  exportFolder?: string
  includeThinking?: boolean
}

export type LoadedConversation = {
  messages: ChatMessage[]
  systemPromptConfig?: ChatSystemPromptConfig
}

type UseChatHistory = {
  createOrUpdateConversation: (
    id: string,
    messages: ChatMessage[],
    systemPromptConfig?: ChatSystemPromptConfig,
  ) => Promise<void> | undefined
  saveConversation: (
    id: string,
    messages: ChatMessage[],
    systemPromptConfig?: ChatSystemPromptConfig,
  ) => Promise<void>
  deleteConversation: (id: string) => Promise<void>
  getChatMessagesById: (id: string) => Promise<ChatMessage[] | null>
  getConversationById: (id: string) => Promise<LoadedConversation | null>
  updateConversationSystemPromptConfig: (
    id: string,
    systemPromptConfig?: ChatSystemPromptConfig,
  ) => Promise<void>
  updateConversationTitle: (id: string, title: string) => Promise<void>
  togglePinConversation: (id: string) => Promise<void>
  toggleArchiveConversation: (id: string) => Promise<void>
  exportConversationToMarkdown: (
    id: string,
    options?: ExportConversationOptions,
  ) => Promise<TFile | null>
  chatList: ChatConversationMetadata[]
}

export function useChatHistory(): UseChatHistory {
  const app = useApp()
  const chatManager = useChatManager()
  const [chatList, setChatList] = useState<ChatConversationMetadata[]>([])

  const fetchChatList = useCallback(async () => {
    const list = await chatManager.listChats()
    setChatList(list)
  }, [chatManager])

  useEffect(() => {
    void fetchChatList()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Chats this view loaded or saved. One of them that is missing was deleted,
  // so it is not created again.
  const storedIdsRef = useRef(new Set<string>())
  // The current chat as this view last loaded or saved it. Another view or
  // device may have written the file since, so an unchanged chat is not saved.
  const snapshotRef = useRef<{
    id: string
    serialized: SerializedChatMessage[]
  } | null>(null)
  // An undo may match the saved snapshot while an edit is still being written.
  // Compare against the last write queued for this chat until it settles.
  const pendingSaves = useRef(
    new Map<
      string,
      {
        serialized: SerializedChatMessage[]
        write: Promise<ChatConversation | null>
      }
    >(),
  )

  // Queues its write before the first await, so a load started after it reads
  // what it writes.
  const save = useCallback(
    async (
      id: string,
      messages: ChatMessage[],
      systemPromptConfig?: ChatSystemPromptConfig,
    ): Promise<void> => {
      const serialized = messages.map(serializeChatMessage)
      const pending = pendingSaves.current.get(id)
      const snapshot = snapshotRef.current
      const previous =
        pending?.serialized ??
        (snapshot?.id === id ? snapshot.serialized : undefined)
      if (isEqual(previous, serialized)) {
        await pending?.write
        return
      }

      let write: Promise<ChatConversation | null>
      if (storedIdsRef.current.has(id)) {
        write = chatManager.updateChat(id, { messages: serialized })
      } else {
        const firstUserMessage = messages.find((v) => v.role === 'user')
        // Counted by code point, so a surrogate pair is never split.
        const title = firstUserMessage?.content
          ? Array.from(editorStateToPlainText(firstUserMessage.content))
              .slice(0, 50)
              .join('')
          : ''

        write = chatManager.createChat({
          id,
          title: title || 'New chat',
          messages: serialized,
          ...(systemPromptConfig !== undefined ? { systemPromptConfig } : {}),
        })
      }
      pendingSaves.current.set(id, { serialized, write })
      try {
        if (!(await write)) return
        storedIdsRef.current.add(id)
        snapshotRef.current = { id, serialized }
      } finally {
        if (pendingSaves.current.get(id)?.write === write) {
          pendingSaves.current.delete(id)
        }
      }

      await fetchChatList()
    },
    [chatManager, fetchChatList],
  )

  const createOrUpdateConversation = useMemo(
    () =>
      debounce(
        (
          id: string,
          messages: ChatMessage[],
          systemPromptConfig?: ChatSystemPromptConfig,
        ): Promise<void> =>
          save(id, messages, systemPromptConfig).catch((error) => {
            console.error('Failed to save chat history', error)
          }),
        300,
        {
          maxWait: 1000,
        },
      ),
    [save],
  )

  const saveConversation = useCallback(
    (
      id: string,
      messages: ChatMessage[],
      systemPromptConfig?: ChatSystemPromptConfig,
    ): Promise<void> => {
      // The pending call has older messages of the same chat.
      createOrUpdateConversation.cancel()
      return save(id, messages, systemPromptConfig)
    },
    [createOrUpdateConversation, save],
  )

  const deleteConversation = useCallback(
    async (id: string): Promise<void> => {
      await chatManager.deleteChat(id)
      await fetchChatList()
    },
    [chatManager, fetchChatList],
  )

  const getConversationById = useCallback(
    async (id: string): Promise<LoadedConversation | null> => {
      const conversation = await chatManager.findById(id)
      if (!conversation) {
        return null
      }
      const messages = conversation.messages.map((message) =>
        deserializeChatMessage(message, app),
      )
      storedIdsRef.current.add(id)
      // As a save would write it, e.g. without mentions of deleted files.
      snapshotRef.current = {
        id,
        serialized: messages.map(serializeChatMessage),
      }
      return {
        messages,
        systemPromptConfig: conversation.systemPromptConfig,
      }
    },
    [chatManager, app],
  )

  const getChatMessagesById = useCallback(
    async (id: string): Promise<ChatMessage[] | null> => {
      const conversation = await getConversationById(id)
      return conversation ? conversation.messages : null
    },
    [getConversationById],
  )

  const updateConversationSystemPromptConfig = useCallback(
    async (
      id: string,
      systemPromptConfig?: ChatSystemPromptConfig,
    ): Promise<void> => {
      if (!storedIdsRef.current.has(id) && !pendingSaves.current.has(id)) {
        return
      }
      await chatManager.updateChat(id, { systemPromptConfig })
    },
    [chatManager],
  )

  const updateConversationTitle = useCallback(
    async (id: string, title: string): Promise<void> => {
      if (title.length === 0) {
        throw new Error('Chat title cannot be empty')
      }
      if (!(await chatManager.updateChat(id, { title }))) {
        throw new Error('Conversation not found')
      }
      await fetchChatList()
    },
    [chatManager, fetchChatList],
  )

  const togglePinConversation = useCallback(
    async (id: string): Promise<void> => {
      const conversation = await chatManager.findById(id)
      if (!conversation) {
        throw new Error('Conversation not found')
      }
      await chatManager.updateChat(id, { pinned: !conversation.pinned })
      await fetchChatList()
    },
    [chatManager, fetchChatList],
  )

  const toggleArchiveConversation = useCallback(
    async (id: string): Promise<void> => {
      const conversation = await chatManager.findById(id)
      if (!conversation) {
        throw new Error('Conversation not found')
      }
      await chatManager.updateChat(id, { archived: !conversation.archived })
      await fetchChatList()
    },
    [chatManager, fetchChatList],
  )

  const exportConversationToMarkdown = useCallback(
    async (
      id: string,
      options?: ExportConversationOptions,
    ): Promise<TFile | null> => {
      const conversation = await chatManager.findById(id)
      if (!conversation) {
        return null
      }

      const exportFolder = options?.exportFolder ?? ''
      await ensureVaultFolderExists(app, exportFolder)
      const filePath = await resolveUniqueMarkdownPath(
        app,
        exportFolder,
        conversation.title,
      )
      const markdown = await formatConversationToMarkdown(conversation, {
        app,
        includeThinking: options?.includeThinking ?? false,
      })

      return await app.vault.create(filePath, markdown)
    },
    [app, chatManager],
  )

  return {
    createOrUpdateConversation,
    saveConversation,
    deleteConversation,
    getChatMessagesById,
    getConversationById,
    updateConversationSystemPromptConfig,
    updateConversationTitle,
    togglePinConversation,
    toggleArchiveConversation,
    exportConversationToMarkdown,
    chatList,
  }
}

// A running process cannot be resumed from a saved conversation.
// Persist an interrupted snapshot; a result received while visible replaces it.
const snapshotToolCalls = (toolCalls: ChatToolMessage['toolCalls']) =>
  toolCalls.map((call) =>
    call.response.status === ToolCallResponseStatus.Running
      ? {
          ...call,
          response: { status: ToolCallResponseStatus.Aborted as const },
        }
      : call,
  )

const serializeChatMessage = (message: ChatMessage): SerializedChatMessage => {
  switch (message.role) {
    case 'user':
      return {
        role: 'user',
        content: message.content,
        promptContent: message.promptContent,
        id: message.id,
        mentionables: message.mentionables.map(serializeMentionable),
        similaritySearchResults: message.similaritySearchResults,
        currentFile: message.currentFile,
        liveVoice: message.liveVoice,
      }
    case 'assistant':
      return {
        role: 'assistant',
        content: message.content,
        reasoning: message.reasoning,
        annotations: message.annotations,
        toolCallRequests: message.toolCallRequests,
        id: message.id,
        metadata: message.metadata,
        providerMetadata: message.providerMetadata,
        requestStartId: message.requestStartId,
        requestChars: message.requestChars,
        liveVoice: message.liveVoice,
      }
    case 'tool':
      return {
        role: 'tool',
        toolCalls: snapshotToolCalls(message.toolCalls),
        id: message.id,
      }
  }
}

const deserializeChatMessage = (
  message: SerializedChatMessage,
  app: App,
): ChatMessage => {
  switch (message.role) {
    case 'user': {
      return {
        role: 'user',
        content: message.content,
        promptContent: message.promptContent,
        id: message.id,
        mentionables: message.mentionables
          .map((m) => deserializeMentionable(m, app))
          .filter((m): m is Mentionable => m !== null),
        similaritySearchResults: message.similaritySearchResults,
        currentFile: message.currentFile,
        liveVoice: message.liveVoice,
      }
    }
    case 'assistant':
      return {
        role: 'assistant',
        content: message.content,
        reasoning: message.reasoning,
        annotations: message.annotations,
        toolCallRequests: message.toolCallRequests,
        id: message.id,
        metadata: message.metadata,
        providerMetadata: message.providerMetadata,
        requestStartId: message.requestStartId,
        requestChars: message.requestChars,
        liveVoice: message.liveVoice,
      }
    case 'tool':
      return {
        role: 'tool',
        toolCalls: snapshotToolCalls(message.toolCalls),
        id: message.id,
      }
  }
}
