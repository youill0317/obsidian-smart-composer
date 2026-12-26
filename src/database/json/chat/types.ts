import { SerializedChatMessage } from '../../../types/chat'

export const CHAT_SCHEMA_VERSION = 1

export type ChatSystemPromptMode = 'default' | 'preset' | 'custom' | 'off'

export type ChatSystemPromptConfig = {
  mode: ChatSystemPromptMode
  presetPath?: string
  customPrompt?: string
  disableBuiltInPrompt?: boolean
}

export type ChatConversation = {
  id: string
  title: string
  messages: SerializedChatMessage[]
  createdAt: number
  updatedAt: number
  schemaVersion: number
  pinned?: boolean
  archived?: boolean
  systemPromptConfig?: ChatSystemPromptConfig
}

export type ChatConversationMetadata = {
  id: string
  title: string
  updatedAt: number
  schemaVersion: number
  pinned?: boolean
  archived?: boolean
}
