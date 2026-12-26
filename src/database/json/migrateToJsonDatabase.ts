import { App, normalizePath } from 'obsidian'

import { PGLITE_DB_PATH } from '../../constants'
import { ChatConversationManager } from '../../utils/chat/chatHistoryManager'
import { DatabaseManager } from '../DatabaseManager'
import { DuplicateTemplateException as LegacyDuplicateTemplateException } from '../exception'

import { ChatManager } from './chat/ChatManager'
import { INITIAL_MIGRATION_MARKER, ROOT_DIR } from './constants'
import { DuplicateTemplateException } from './exception'
import { TemplateManager } from './template/TemplateManager'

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

async function transferTemplatesFromPglite(
  app: App,
  getDbManager: () => Promise<DatabaseManager | null>,
): Promise<void> {
  if (!(await app.vault.adapter.exists(normalizePath(PGLITE_DB_PATH)))) {
    return
  }

  const dbManager = await getDbManager()
  if (!dbManager) {
    return
  }
  const jsonTemplateManager = new TemplateManager(app)
  const legacyTemplateManager = dbManager.getTemplateManager()

  const templates = await legacyTemplateManager.findAllTemplates()

  for (const template of templates) {
    try {
      if (await jsonTemplateManager.findByName(template.name)) {
        // Template already exists, skip
        continue
      }
      await jsonTemplateManager.createTemplate({
        name: template.name,
        content: template.content,
      })

      const verifyTemplate = await jsonTemplateManager.findByName(template.name)
      if (!verifyTemplate) {
        throw new Error(
          `Failed to verify migration of template ${template.name}`,
        )
      }

      await legacyTemplateManager.deleteTemplate(template.id)
    } catch (error) {
      if (
        error instanceof DuplicateTemplateException ||
        error instanceof LegacyDuplicateTemplateException
      ) {
        console.log(`Duplicate template found: ${template.name}. Skipping...`)
      } else {
        console.error(`Error migrating template ${template.name}:`, error)
      }
    }
  }

  console.log('Templates migration to JSON database completed')
}

// The legacy database is only opened when the migration still has to run.
export async function migrateToJsonDatabase(
  app: App,
  getDbManager: () => Promise<DatabaseManager | null>,
  onMigrationComplete?: () => void,
): Promise<void> {
  if (await hasMigrationCompleted(app)) {
    return
  }

  await transferChatHistoryFromLegacy(app)
  await transferTemplatesFromPglite(app, getDbManager)
  await markMigrationCompleted(app)
  onMigrationComplete?.()
}
