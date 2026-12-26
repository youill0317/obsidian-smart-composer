import { App } from 'obsidian'
import { v4 as uuidv4 } from 'uuid'

import { AbstractJsonRepository } from '../base'
import { CHAT_DIR, ROOT_DIR } from '../constants'
import { EmptyChatTitleException } from '../exception'

import {
  CHAT_SCHEMA_VERSION,
  ChatConversation,
  ChatConversationMetadata,
} from './types'

// The title is stored encoded in the file name; keep the name well under the
// 255-byte file name limit of common file systems.
const MAX_ENCODED_TITLE_LENGTH = 180

const MAX_CACHED_CONVERSATIONS = 32

const CHAT_FILE_NAME_REGEX = new RegExp(
  `^v${CHAT_SCHEMA_VERSION}_(.+)_(\\d+)(?:_(p|a|pa))?_([0-9a-f-]+)\\.json$`,
)

type ChatCacheEntry = {
  metadata: ChatConversationMetadata
  fileName: string
}

type ChatCacheState = {
  loaded: boolean
  entries: Map<string, ChatCacheEntry>
  conversations: Map<string, ChatConversation>
}

const chatCacheByApp = new WeakMap<App, ChatCacheState>()

export const compareChatMetadata = (
  a: ChatConversationMetadata,
  b: ChatConversationMetadata,
): number =>
  Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)) ||
  b.updatedAt - a.updatedAt

export const toChatMetadata = (
  chat: ChatConversation,
): ChatConversationMetadata => ({
  id: chat.id,
  schemaVersion: chat.schemaVersion,
  title: chat.title,
  updatedAt: chat.updatedAt,
  ...(chat.pinned ? { pinned: true } : {}),
  ...(chat.archived ? { archived: true } : {}),
})

// Cuts at whole characters, since half of a surrogate pair cannot be encoded.
const fitTitleToFileName = (title: string): string => {
  let fitted = ''
  let encodedLength = 0
  for (const char of title) {
    encodedLength += encodeURIComponent(char).length
    if (encodedLength > MAX_ENCODED_TITLE_LENGTH) break
    fitted += char
  }
  return fitted
}

export class ChatManager extends AbstractJsonRepository<
  ChatConversation,
  ChatConversationMetadata
> {
  constructor(app: App) {
    super(app, `${ROOT_DIR}/${CHAT_DIR}`)
  }

  public invalidateCache(): void {
    const state = chatCacheByApp.get(this.app)
    if (!state) return
    state.loaded = false
    state.entries.clear()
    state.conversations.clear()
  }

  protected generateFileName(chat: ChatConversation): string {
    // Format: v{schemaVersion}_{title}_{updatedAt}[_{flags}]_{id}.json
    const encodedTitle = encodeURIComponent(chat.title)
    const flags = `${chat.pinned ? 'p' : ''}${chat.archived ? 'a' : ''}`
    const flagSegment = flags ? `_${flags}` : ''
    return `v${chat.schemaVersion}_${encodedTitle}_${chat.updatedAt}${flagSegment}_${chat.id}.json`
  }

  protected parseFileName(fileName: string): ChatConversationMetadata | null {
    // Parse: v{schemaVersion}_{title}_{updatedAt}[_{flags}]_{id}.json
    const match = fileName.match(CHAT_FILE_NAME_REGEX)
    if (!match) return null

    const title = decodeURIComponent(match[1])
    const updatedAt = parseInt(match[2], 10)
    const flags = match[3] ?? ''
    const id = match[4]

    return {
      id,
      schemaVersion: CHAT_SCHEMA_VERSION,
      title,
      updatedAt,
      ...(flags.includes('p') ? { pinned: true } : {}),
      ...(flags.includes('a') ? { archived: true } : {}),
    }
  }

  public async createChat(
    initialData: Partial<ChatConversation>,
  ): Promise<ChatConversation> {
    if (initialData.title && initialData.title.length === 0) {
      throw new EmptyChatTitleException()
    }

    const now = Date.now()
    const newChat: ChatConversation = {
      id: uuidv4(),
      title: 'New chat',
      messages: [],
      createdAt: now,
      updatedAt: now,
      schemaVersion: CHAT_SCHEMA_VERSION,
      ...initialData,
    }
    newChat.title = fitTitleToFileName(newChat.title)

    return this.enqueue(async () => {
      const state = this.getCacheState()
      await this.ensureCacheLoaded(state)

      // A create decided before an earlier create of the same chat finished
      // updates that chat rather than adding a second file for it.
      if (state.entries.has(newChat.id)) {
        const existing = await this.readEntryById(newChat.id, true)
        if (existing) {
          const updatedChat: ChatConversation = {
            ...existing.chat,
            messages: newChat.messages,
            updatedAt: Date.now(),
          }
          await this.writeFile(existing.fileName, updatedChat)
          state.entries.set(updatedChat.id, {
            metadata: toChatMetadata(updatedChat),
            fileName: existing.fileName,
          })
          this.setCachedConversation(state, updatedChat)
          return updatedChat
        }
      }

      await this.create(newChat)
      const fileName = this.generateFileName(newChat)
      state.entries.set(newChat.id, {
        metadata: toChatMetadata(newChat),
        fileName,
      })
      this.setCachedConversation(state, newChat)
      return newChat
    })
  }

  public async findById(id: string): Promise<ChatConversation | null> {
    return this.enqueue(async () => {
      const existing = await this.readEntryById(id, false)
      return existing ? existing.chat : null
    })
  }

  public async updateChat(
    id: string,
    updates: Partial<
      Omit<ChatConversation, 'id' | 'createdAt' | 'updatedAt' | 'schemaVersion'>
    >,
  ): Promise<ChatConversation | null> {
    return this.enqueue(async () => {
      const existing = await this.readEntryById(id, true)
      if (!existing) return null

      const { chat, fileName: existingFileName } = existing

      if (updates.title !== undefined && updates.title.length === 0) {
        throw new EmptyChatTitleException()
      }

      const shouldBumpUpdatedAt =
        updates.messages !== undefined || updates.title !== undefined
      const updatedChat: ChatConversation = {
        ...chat,
        ...updates,
        updatedAt: shouldBumpUpdatedAt ? Date.now() : chat.updatedAt,
      }
      if (updates.title !== undefined) {
        updatedChat.title = fitTitleToFileName(updates.title)
      }

      const titleChanged =
        updates.title !== undefined && updatedChat.title !== chat.title
      const flagsChanged =
        Boolean(updatedChat.pinned) !== Boolean(chat.pinned) ||
        Boolean(updatedChat.archived) !== Boolean(chat.archived)

      const nextFileName =
        titleChanged || flagsChanged
          ? this.generateFileName(updatedChat)
          : existingFileName

      await this.writeFile(nextFileName, updatedChat)
      if (nextFileName !== existingFileName) {
        await this.delete(existingFileName)
      }

      const state = this.getCacheState()
      state.entries.set(updatedChat.id, {
        metadata: toChatMetadata(updatedChat),
        fileName: nextFileName,
      })
      this.setCachedConversation(state, updatedChat)

      return updatedChat
    })
  }

  public async deleteChat(id: string): Promise<boolean> {
    return this.enqueue(async () => {
      const state = this.getCacheState()
      let refreshed = await this.ensureCacheLoaded(state)
      let entry = state.entries.get(id)

      if (!entry && !refreshed) {
        await this.refreshCache(state)
        refreshed = true
        entry = state.entries.get(id)
      }

      if (!entry) return false

      let deleted = await this.deleteIfExists(entry.fileName)
      if (!deleted && !refreshed) {
        await this.refreshCache(state)
        entry = state.entries.get(id)
        if (entry) {
          deleted = await this.deleteIfExists(entry.fileName)
        }
      }

      state.entries.delete(id)
      state.conversations.delete(id)
      return deleted
    })
  }

  public async listChats(): Promise<ChatConversationMetadata[]> {
    return this.enqueue(async () => {
      const state = this.getCacheState()
      await this.syncCacheFromDisk(state)
      return Array.from(state.entries.values(), (entry) => ({
        ...entry.metadata,
      })).sort(compareChatMetadata)
    })
  }

  private getCacheState(): ChatCacheState {
    let state = chatCacheByApp.get(this.app)
    if (!state) {
      state = {
        loaded: false,
        entries: new Map(),
        conversations: new Map(),
      }
      chatCacheByApp.set(this.app, state)
    }
    return state
  }

  private setCachedConversation(
    state: ChatCacheState,
    chat: ChatConversation,
  ): void {
    state.conversations.delete(chat.id)
    state.conversations.set(chat.id, chat)
    if (state.conversations.size > MAX_CACHED_CONVERSATIONS) {
      const oldestEntry = state.conversations.keys().next()
      if (!oldestEntry.done) {
        state.conversations.delete(oldestEntry.value)
      }
    }
  }

  private async syncCacheFromDisk(state: ChatCacheState): Promise<void> {
    const allMetadata = await this.listMetadata()
    const prevEntries = state.entries
    const nextEntries = new Map<string, ChatCacheEntry>()

    for (const { fileName, ...metadata } of allMetadata) {
      const existing = nextEntries.get(metadata.id)
      if (!existing || metadata.updatedAt >= existing.metadata.updatedAt) {
        nextEntries.set(metadata.id, { metadata, fileName })
      }
    }

    for (const [id, nextEntry] of nextEntries) {
      const prevEntry = prevEntries.get(id)
      if (prevEntry && prevEntry.fileName === nextEntry.fileName) {
        // Keep newer updatedAt from in-place saves and keep cached conversation warm.
        if (prevEntry.metadata.updatedAt > nextEntry.metadata.updatedAt) {
          nextEntry.metadata = {
            ...nextEntry.metadata,
            updatedAt: prevEntry.metadata.updatedAt,
          }
        }
      } else {
        // File was externally created or renamed; drop any stale conversation body.
        state.conversations.delete(id)
      }
    }

    for (const id of state.conversations.keys()) {
      if (!nextEntries.has(id)) {
        state.conversations.delete(id)
      }
    }

    state.entries = nextEntries
    state.loaded = true
  }

  private async refreshCache(state: ChatCacheState): Promise<void> {
    await this.syncCacheFromDisk(state)
  }

  private async ensureCacheLoaded(state: ChatCacheState): Promise<boolean> {
    if (state.loaded) return false
    await this.refreshCache(state)
    return true
  }

  private async tryReadFile(
    fileName: string,
  ): Promise<ChatConversation | null> {
    try {
      return await this.read(fileName)
    } catch (error) {
      if (error instanceof SyntaxError) {
        throw error
      }
      return null
    }
  }

  // Runs inside a queued operation; queuing it again would wait for itself.
  private async readEntryById(
    id: string,
    useConversationCache: boolean,
  ): Promise<{ chat: ChatConversation; fileName: string } | null> {
    const state = this.getCacheState()
    if (useConversationCache && state.loaded) {
      const entry = state.entries.get(id)
      const cached = state.conversations.get(id)
      if (entry && cached) {
        return { chat: cached, fileName: entry.fileName }
      }
    }

    let refreshed = await this.ensureCacheLoaded(state)
    let entry = state.entries.get(id)

    if (!entry && !refreshed) {
      await this.refreshCache(state)
      refreshed = true
      entry = state.entries.get(id)
    }

    if (!entry) return null

    let chat = await this.tryReadFile(entry.fileName)
    if (!chat && !refreshed) {
      await this.refreshCache(state)
      refreshed = true
      entry = state.entries.get(id)
      if (!entry) return null
      chat = await this.tryReadFile(entry.fileName)
    }

    if (!chat) {
      state.entries.delete(id)
      state.conversations.delete(id)
      return null
    }

    entry.metadata = toChatMetadata(chat)
    this.setCachedConversation(state, chat)
    return { chat, fileName: entry.fileName }
  }
}
