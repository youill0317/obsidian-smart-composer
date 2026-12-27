import { App } from 'obsidian'
import { v4 as uuidv4 } from 'uuid'

import { editorStateToPlainText } from '../../../components/chat-view/chat-input/utils/editor-state-to-plain-text'
import { SerializedChatMessage } from '../../../types/chat'
import { mapWithConcurrency } from '../../../utils/common/bounded-concurrency'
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

const DEFAULT_SEARCH_BATCH_SIZE = 12
const SEARCH_READ_CONCURRENCY = 4
const DEFAULT_SNIPPET_LENGTH = 90

const SMTCMP_BLOCK_TAG_REGEX = /<\/?smtcmp_block\b[^>]*>/gi
const THINK_TAG_REGEX = /<\/?think>/gi
const DATA_URI_REGEX = /data:[a-z0-9.+-]+\/[a-z0-9.+-]+;base64,[a-z0-9+/=]+/gi

type ChatSearchIndexEntry = {
  updatedAt: number
  bodyText: string
  bodyTextLower: string
}

export type ChatBodySearchMatch = {
  id: string
  snippet: string
}

export type ChatBodySearchOptions = {
  candidateIds?: readonly string[]
  signal?: AbortSignal
  batchSize?: number
}

// Shared across ChatManager instances for the same App while keeping each App
// (including unit test mocks) isolated and automatically garbage-collected.
const searchIndexByApp = new WeakMap<App, Map<string, ChatSearchIndexEntry>>()

const getSearchIndexForApp = (app: App): Map<string, ChatSearchIndexEntry> => {
  let index = searchIndexByApp.get(app)
  if (!index) {
    index = new Map<string, ChatSearchIndexEntry>()
    searchIndexByApp.set(app, index)
  }
  return index
}

const normalizeWhitespace = (text: string): string =>
  text.replace(/\s+/g, ' ').trim()

const cleanAssistantContentForSearch = (content: string): string =>
  content
    .replace(DATA_URI_REGEX, ' ')
    .replace(SMTCMP_BLOCK_TAG_REGEX, ' ')
    .replace(THINK_TAG_REGEX, ' ')

export const extractConversationBodyText = (
  messages: readonly SerializedChatMessage[],
): string => {
  const parts: string[] = []
  for (const message of messages) {
    if (message.role === 'user') {
      if (message.content) {
        const plainText = normalizeWhitespace(
          editorStateToPlainText(message.content),
        )
        if (plainText) {
          parts.push(plainText)
        }
      }
    } else if (message.role === 'assistant') {
      if (message.content) {
        const cleaned = normalizeWhitespace(
          cleanAssistantContentForSearch(message.content),
        )
        if (cleaned) {
          parts.push(cleaned)
        }
      }
    }
  }
  return parts.join(' ')
}

export const extractBodyMatchSnippet = (
  bodyText: string,
  bodyTextLower: string,
  normalizedQuery: string,
  maxLength = DEFAULT_SNIPPET_LENGTH,
): string | null => {
  if (!normalizedQuery || !bodyTextLower) return null
  const matchIndex = bodyTextLower.indexOf(normalizedQuery)
  if (matchIndex === -1) return null

  const contextBefore = Math.max(
    12,
    Math.floor((maxLength - normalizedQuery.length) / 3),
  )
  let start = Math.max(0, matchIndex - contextBefore)
  let end = Math.min(bodyText.length, start + maxLength)
  if (end - start < maxLength && start > 0) {
    start = Math.max(0, end - maxLength)
  }

  if (start > 0) {
    const nextSpace = bodyText.indexOf(' ', start)
    if (nextSpace !== -1 && nextSpace < matchIndex) {
      start = nextSpace + 1
    }
  }
  if (end < bodyText.length) {
    const prevSpace = bodyText.lastIndexOf(' ', end)
    if (prevSpace > matchIndex + normalizedQuery.length) {
      end = prevSpace
    }
  }

  const slice = bodyText.slice(start, end).trim()
  const prefix = start > 0 ? '…' : ''
  const suffix = end < bodyText.length ? '…' : ''
  return `${prefix}${slice}${suffix}`
}

const buildSearchIndexEntry = (
  chat: ChatConversation,
): ChatSearchIndexEntry => {
  const bodyText = extractConversationBodyText(chat.messages)
  return {
    updatedAt: chat.updatedAt,
    bodyText,
    bodyTextLower: bodyText.toLowerCase(),
  }
}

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

  private get searchIndex(): Map<string, ChatSearchIndexEntry> {
    return getSearchIndexForApp(this.app)
  }

  private updateSearchIndexEntry(chat: ChatConversation): void {
    const existing = this.searchIndex.get(chat.id)
    if (!existing || existing.updatedAt <= chat.updatedAt) {
      this.searchIndex.set(chat.id, buildSearchIndexEntry(chat))
    }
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
    const regex = new RegExp(
      `^v${CHAT_SCHEMA_VERSION}_(.+)_(\\d+)(?:_(p|a|pa))?_([0-9a-f-]+)\\.json$`,
    )
    const match = fileName.match(regex)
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
      // A create decided before an earlier create of the same chat finished
      // updates that chat rather than adding a second file for it.
      const chat = await this.readById(newChat.id)
      if (chat) {
        const updatedChat: ChatConversation = {
          ...chat,
          messages: newChat.messages,
          updatedAt: Date.now(),
        }
        await this.update(chat, updatedChat)
        this.updateSearchIndexEntry(updatedChat)
        return updatedChat
      }

      await this.create(newChat)
      this.updateSearchIndexEntry(newChat)
      return newChat
    })
  }

  public async findById(id: string): Promise<ChatConversation | null> {
    return this.enqueue(() => this.readById(id))
  }

  public async updateChat(
    id: string,
    updates: Partial<
      Omit<ChatConversation, 'id' | 'createdAt' | 'updatedAt' | 'schemaVersion'>
    >,
  ): Promise<ChatConversation | null> {
    return this.enqueue(async () => {
      const chat = await this.readById(id)
      if (!chat) return null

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

      await this.update(chat, updatedChat)
      if (updates.messages !== undefined || this.searchIndex.has(id)) {
        this.updateSearchIndexEntry(updatedChat)
      }
      return updatedChat
    })
  }

  public async setArchivedChats(
    ids: readonly string[],
    archived: boolean,
  ): Promise<string[]> {
    const uniqueIds = Array.from(new Set(ids))
    if (uniqueIds.length === 0) return []

    return this.enqueue(async () => {
      const allMetadata = await this.listMetadata()
      const metadataById = new Map(allMetadata.map((meta) => [meta.id, meta]))
      const updatedIds: string[] = []

      for (const id of uniqueIds) {
        const targetMetadata = metadataById.get(id)
        if (!targetMetadata) continue
        const chat = await this.read(targetMetadata.fileName)
        if (!chat) continue
        if (Boolean(chat.archived) === archived) {
          updatedIds.push(id)
          continue
        }
        const updatedChat: ChatConversation = {
          ...chat,
          archived,
        }
        await this.update(chat, updatedChat)
        updatedIds.push(id)
      }

      return updatedIds
    })
  }

  public async deleteChat(id: string): Promise<boolean> {
    return this.enqueue(async () => {
      const allMetadata = await this.listMetadata()
      const targetMetadata = allMetadata.find((meta) => meta.id === id)
      if (!targetMetadata) return false

      await this.delete(targetMetadata.fileName)
      this.searchIndex.delete(id)
      return true
    })
  }

  public async deleteChats(ids: readonly string[]): Promise<string[]> {
    const uniqueIds = Array.from(new Set(ids))
    if (uniqueIds.length === 0) return []

    return this.enqueue(async () => {
      const allMetadata = await this.listMetadata()
      const metadataById = new Map(allMetadata.map((meta) => [meta.id, meta]))
      const deletedIds: string[] = []

      for (const id of uniqueIds) {
        const targetMetadata = metadataById.get(id)
        if (!targetMetadata) continue
        await this.delete(targetMetadata.fileName)
        this.searchIndex.delete(id)
        deletedIds.push(id)
      }

      return deletedIds
    })
  }

  public async listChats(): Promise<ChatConversationMetadata[]> {
    return this.enqueue(async () => {
      const metadata = await this.listMetadata()
      return metadata.sort(
        (a, b) =>
          Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)) ||
          b.updatedAt - a.updatedAt,
      )
    })
  }

  public async searchChatBodies(
    query: string,
    options?: ChatBodySearchOptions,
  ): Promise<Map<string, ChatBodySearchMatch>> {
    const normalizedQuery = query.trim().toLowerCase()
    const matches = new Map<string, ChatBodySearchMatch>()
    if (!normalizedQuery || options?.signal?.aborted) {
      return matches
    }

    const allMetadata = await this.listMetadata()
    if (options?.signal?.aborted) {
      return matches
    }

    const existingIds = new Set(allMetadata.map((meta) => meta.id))
    for (const cachedId of this.searchIndex.keys()) {
      if (!existingIds.has(cachedId)) {
        this.searchIndex.delete(cachedId)
      }
    }

    const candidateSet = options?.candidateIds
      ? new Set(options.candidateIds)
      : null
    const targetMetadata = candidateSet
      ? allMetadata.filter((meta) => candidateSet.has(meta.id))
      : allMetadata

    const staleMetadata = targetMetadata.filter((meta) => {
      const cached = this.searchIndex.get(meta.id)
      return !cached || cached.updatedAt !== meta.updatedAt
    })

    const batchSize = Math.max(
      1,
      Math.trunc(options?.batchSize ?? DEFAULT_SEARCH_BATCH_SIZE),
    )
    for (let i = 0; i < staleMetadata.length; i += batchSize) {
      if (options?.signal?.aborted) {
        return matches
      }
      const batch = staleMetadata.slice(i, i + batchSize)
      await mapWithConcurrency(
        batch,
        Math.min(SEARCH_READ_CONCURRENCY, batch.length),
        async (meta) => {
          if (options?.signal?.aborted) return
          try {
            const chat = await this.read(meta.fileName)
            if (chat) {
              this.updateSearchIndexEntry(chat)
            }
          } catch {
            // Skip unreadable or concurrently deleted files
          }
        },
        { shouldContinue: () => !options?.signal?.aborted },
      )
    }

    if (options?.signal?.aborted) {
      return matches
    }

    for (const meta of targetMetadata) {
      const entry = this.searchIndex.get(meta.id)
      if (!entry) continue
      const snippet = extractBodyMatchSnippet(
        entry.bodyText,
        entry.bodyTextLower,
        normalizedQuery,
      )
      if (snippet !== null) {
        matches.set(meta.id, { id: meta.id, snippet })
      }
    }

    return matches
  }

  // Runs inside a queued operation; queuing it again would wait for itself.
  private async readById(id: string): Promise<ChatConversation | null> {
    const allMetadata = await this.listMetadata()
    const targetMetadata = allMetadata.find((meta) => meta.id === id)

    if (!targetMetadata) return null

    return this.read(targetMetadata.fileName)
  }
}
