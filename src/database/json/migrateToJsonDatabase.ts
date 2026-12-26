import { App, Notice, normalizePath } from 'obsidian'

import { PGLITE_DB_PATH, VECTOR_STORE_DIR } from '../../constants'
import { ChatConversationManager } from '../../utils/chat/chatHistoryManager'

import { ChatManager } from './chat/ChatManager'
import { INITIAL_MIGRATION_MARKER, ROOT_DIR } from './constants'

const VECTOR_MIGRATION_MARKER = '.migrated_from_pglite'

export const LEGACY_PGLITE_NOTICE_MESSAGE =
  'Automatic PGlite migration has been retired. Run "Rebuild entire vault index" to rebuild embeddings, or install v1.3.29 first to migrate old templates.'

async function hasMigrationCompleted(app: App): Promise<boolean> {
  const markerPath = normalizePath(`${ROOT_DIR}/${INITIAL_MIGRATION_MARKER}`)
  return await app.vault.adapter.exists(markerPath)
}

async function markMigrationCompleted(app: App): Promise<void> {
  const rootDir = normalizePath(ROOT_DIR)
  if (!(await app.vault.adapter.exists(rootDir))) {
    await app.vault.adapter.mkdir(rootDir)
  }
  const markerPath = normalizePath(`${ROOT_DIR}/${INITIAL_MIGRATION_MARKER}`)
  await app.vault.adapter.write(
    markerPath,
    `Migration completed on ${new Date().toISOString()}`,
  )
}

async function transferChatHistoryFromLegacy(app: App): Promise<void> {
  const oldChatManager = new ChatConversationManager(app)
  const newChatManager = new ChatManager(app)

  const chatList = await oldChatManager.getChatList()

  for (const chatMeta of chatList) {
    try {
      const oldChat = await oldChatManager.findChatConversation(chatMeta.id)
      if (!oldChat) {
        continue
      }

      const existingChat = await newChatManager.findById(oldChat.id)
      if (existingChat) {
        continue
      }

      await newChatManager.createChat({
        id: oldChat.id,
        title: oldChat.title,
        messages: oldChat.messages,
        createdAt: oldChat.createdAt,
        updatedAt: oldChat.updatedAt,
      })

      const verifyChat = await newChatManager.findById(oldChat.id)
      if (!verifyChat) {
        throw new Error(`Failed to verify migration of chat ${oldChat.id}`)
      }

      await oldChatManager.deleteChatConversation(oldChat.id)
    } catch (error) {
      console.error(`Error migrating chat ${chatMeta.id}:`, error)
    }
  }

  console.log('Chat history migration to JSON database completed')
}

async function notifyIfUnmigratedLegacyArchive(
  app: App,
  jsonMigrationCompleted: boolean,
): Promise<void> {
  const hasLegacyArchive = await app.vault.adapter.exists(
    normalizePath(PGLITE_DB_PATH),
  )
  if (!hasLegacyArchive) {
    return
  }

  const vectorMigrationCompleted = jsonMigrationCompleted
    ? await app.vault.adapter.exists(
        normalizePath(`${VECTOR_STORE_DIR}/${VECTOR_MIGRATION_MARKER}`),
      )
    : false

  if (!jsonMigrationCompleted || !vectorMigrationCompleted) {
    new Notice(LEGACY_PGLITE_NOTICE_MESSAGE)
  }
}

export async function migrateToJsonDatabase(
  app: App,
  onMigrationComplete?: () => void,
): Promise<void> {
  const jsonMigrationCompleted = await hasMigrationCompleted(app)
  await notifyIfUnmigratedLegacyArchive(app, jsonMigrationCompleted)

  if (jsonMigrationCompleted) {
    return
  }

  await transferChatHistoryFromLegacy(app)
  await markMigrationCompleted(app)
  onMigrationComplete?.()
}
