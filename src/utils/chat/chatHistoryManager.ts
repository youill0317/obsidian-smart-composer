/**
 * LEGACY CHAT MANAGER
 * This implementation has been deprecated and replaced by the JSON database implementation
 * in src/database/json/chat/ChatManager.ts
 *
 * This file is kept for backward compatibility and migration purposes.
 */

import { App, normalizePath } from 'obsidian'

import { ChatConversation, ChatConversationMeta } from '../../types/chat'

const SUPPORTED_SCHEMA_VERSION = 2
const CHAT_HISTORY_DIR = '.smtcmp_chat_histories'
const CHAT_LIST_FILE = 'chat_list.json'
const CHAT_ID_PATTERN = /^[A-Za-z0-9_-]+$/

export class ChatConversationManager {
  private app: App

  constructor(app: App) {
    this.app = app
  }

  async deleteChatConversation(id: string): Promise<void> {
    const filePath = this.getChatConversationPath(id)
    await this.app.vault.adapter.remove(filePath)
    const chatList = await this.getChatList()
    const updatedChatList = chatList.filter((chat) => chat.id !== id)
    await this.app.vault.adapter.write(
      this.getChatListPath(),
      JSON.stringify(updatedChatList),
    )
  }

  async findChatConversation(id: string): Promise<ChatConversation | null> {
    const filePath = this.getChatConversationPath(id)
    if (await this.app.vault.adapter.exists(filePath)) {
      const content = await this.app.vault.adapter.read(filePath)
      const chatConversation = JSON.parse(content) as ChatConversation
      return chatConversation
    }
    return null
  }

  async getChatList(): Promise<ChatConversationMeta[]> {
    const chatListPath = this.getChatListPath()
    if (await this.app.vault.adapter.exists(chatListPath)) {
      const content = await this.app.vault.adapter.read(chatListPath)
      const chatList = JSON.parse(content) as ChatConversationMeta[]
      return chatList.filter(
        // TODO: should migrate from 2 to 3
        (chat) => chat.schemaVersion >= SUPPORTED_SCHEMA_VERSION,
      )
    }
    return []
  }

  private getChatListPath(): string {
    return normalizePath(`${CHAT_HISTORY_DIR}/${CHAT_LIST_FILE}`)
  }

  private getChatConversationPath(id: string): string {
    if (typeof id !== 'string' || !CHAT_ID_PATTERN.test(id)) {
      throw new Error(`Invalid chat conversation ID: ${String(id)}`)
    }
    return normalizePath(`${CHAT_HISTORY_DIR}/${id}.json`)
  }
}
