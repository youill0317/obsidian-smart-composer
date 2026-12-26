import { SerializedEditorState } from 'lexical'

import { SelectEmbedding } from '../database/schema'

import { ChatModel } from './chat-model.types'
import { ContentPart, RequestProviderMetadata } from './llm/request'
import { Annotation, ResponseUsage } from './llm/response'
import { Mentionable, SerializedMentionable } from './mentionable'
import { ToolCallRequest, ToolCallResponse } from './tool-call.types'

// Content of the open note captured when the user message was submitted
export type CurrentFileCapture = {
  path: string
  content: string
}

export type ClientCompaction = {
  summary: string
  customInstructions?: string
  mode: 'manual' | 'auto'
}

export type ChatUserMessage = {
  role: 'user'
  content: SerializedEditorState | null
  promptContent: string | ContentPart[] | null
  id: string
  mentionables: Mentionable[]
  similaritySearchResults?: (Omit<SelectEmbedding, 'embedding'> & {
    similarity: number
  })[]
  currentFile?: CurrentFileCapture
  // Said in Live voice and answered there. The chat model only reads it as
  // part of the conversation.
  liveVoice?: true
}
export type ChatAssistantMessage = {
  role: 'assistant'
  content: string
  reasoning?: string
  annotations?: Annotation[]
  toolCallRequests?: ToolCallRequest[]
  id: string
  metadata?: {
    usage?: ResponseUsage
    model?: ChatModel // TODO: migrate legacy data to new model type
    // Time spent on the response, set on its last assistant message
    durationMs?: number
  }
  providerMetadata?: RequestProviderMetadata
  // First message of the history sent with the request that produced this
  // message, when older messages were left out to fit the context window
  requestStartId?: string
  // Characters of the request that produced this message
  requestChars?: number
  // Client-side summary anchor created by /compact or automatic compaction
  clientCompaction?: ClientCompaction
  // Said by Live voice
  liveVoice?: true
}
export type ChatToolMessage = {
  role: 'tool'
  id: string
  toolCalls: {
    request: ToolCallRequest
    response: ToolCallResponse
  }[]
}

export type ChatMessage =
  | ChatUserMessage
  | ChatAssistantMessage
  | ChatToolMessage

export type AssistantToolMessageGroup = (
  | ChatAssistantMessage
  | ChatToolMessage
)[]

type SerializedChatUserMessage = {
  role: 'user'
  content: SerializedEditorState | null
  promptContent: string | ContentPart[] | null
  id: string
  mentionables: SerializedMentionable[]
  similaritySearchResults?: (Omit<SelectEmbedding, 'embedding'> & {
    similarity: number
  })[]
  currentFile?: CurrentFileCapture
  liveVoice?: true
}
type SerializedChatAssistantMessage = {
  role: 'assistant'
  content: string
  reasoning?: string
  annotations?: Annotation[]
  toolCallRequests?: ToolCallRequest[]
  id: string
  metadata?: {
    usage?: ResponseUsage
    model?: ChatModel // TODO: migrate legacy data to new model type
    // Time spent on the response, set on its last assistant message
    durationMs?: number
  }
  providerMetadata?: RequestProviderMetadata
  // First message of the history sent with the request that produced this
  // message, when older messages were left out to fit the context window
  requestStartId?: string
  // Characters of the request that produced this message
  requestChars?: number
  clientCompaction?: ClientCompaction
  liveVoice?: true
}
export type SerializedChatToolMessage = {
  role: 'tool'
  toolCalls: {
    request: ToolCallRequest
    response: ToolCallResponse
  }[]
  id: string
}
export type SerializedChatMessage =
  | SerializedChatUserMessage
  | SerializedChatAssistantMessage
  | SerializedChatToolMessage

export type ChatConversation = {
  schemaVersion: number
  id: string
  title: string
  createdAt: number
  updatedAt: number
  messages: SerializedChatMessage[]
}
export type ChatConversationMeta = {
  schemaVersion: number
  id: string
  title: string
  createdAt: number
  updatedAt: number
}
