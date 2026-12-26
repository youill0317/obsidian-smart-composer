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
          ...(initialData.systemPromptConfig !== undefined
            ? { systemPromptConfig: initialData.systemPromptConfig }
            : {}),
          updatedAt: Date.now(),
        }
        await this.update(chat, updatedChat)
        return updatedChat
      }

      await this.create(newChat)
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
      return updatedChat
    })
  }

  public async deleteChat(id: string): Promise<boolean> {
    return this.enqueue(async () => {
      const allMetadata = await this.listMetadata()
      const targetMetadata = allMetadata.find((meta) => meta.id === id)
      if (!targetMetadata) return false

      await this.delete(targetMetadata.fileName)
      return true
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

  // Runs inside a queued operation; queuing it again would wait for itself.
  private async readById(id: string): Promise<ChatConversation | null> {
    const allMetadata = await this.listMetadata()
    const targetMetadata = allMetadata.find((meta) => meta.id === id)

    if (!targetMetadata) return null

    return this.read(targetMetadata.fileName)
  }
}
