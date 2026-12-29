import { ChatMessage } from '../../types/chat'
import { ToolCallResponseStatus } from '../../types/tool-call.types'

import { getToolMessageState, isToolCallFinished } from './tool-calls'

// Prompt compilation can finish after the user edits a message or a tool
// finishes. The request keeps the submitted text and attachments, while the
// editor keeps the latest ones. Both use the latest tool results.
export const mergeCompiledMessages = (
  messages: ChatMessage[],
  compiledMessages: ChatMessage[],
) => {
  const request = new Map(
    compiledMessages.map((message) => [message.id, message]),
  )
  const chatMessages = messages.map((message) => {
    const compiled = request.get(message.id)
    if (!compiled || compiled === message) return message

    if (message.role === 'tool') {
      request.set(message.id, message)
      return message
    }
    if (message.role !== 'user' || compiled.role !== 'user') return message

    return {
      ...message,
      promptContent: compiled.promptContent,
      similaritySearchResults: compiled.similaritySearchResults,
      similaritySearchEmptyReason: compiled.similaritySearchEmptyReason,
      similaritySearchExcludedCount: compiled.similaritySearchExcludedCount,
      currentFile: compiled.currentFile,
    }
  })

  return { chatMessages, requestMessages: [...request.values()] }
}

// Live voice turns are part of the conversation, but the voice answers them,
// not the chat model.
export const getLastRequestMessage = (
  messages: ChatMessage[],
): ChatMessage | undefined => {
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i]
    if (message.role === 'tool' || !message.liveVoice) return message
  }
  return undefined
}

/**
 * Returns the messages to go on with once all tool calls of a tool message
 * completed, or null when the request does not end with that message.
 */
export const getContinuation = (
  messages: ChatMessage[],
  toolMessageId: string,
): ChatMessage[] | null => {
  const message = getLastRequestMessage(messages)
  if (
    message?.id !== toolMessageId ||
    message.role !== 'tool' ||
    getToolMessageState(message) !== 'complete'
  ) {
    return null
  }
  return messages.slice(0, messages.indexOf(message) + 1)
}

// The user answers an approval or stops a call in the chat, which the response
// does not know.
const keepChatToolCalls = (
  message: ChatMessage,
  update: ChatMessage,
): ChatMessage => {
  if (message.role !== 'tool' || update.role !== 'tool') return update
  return {
    ...update,
    toolCalls: update.toolCalls.map((call) => {
      const current = message.toolCalls.find(
        (c) => c.request.id === call.request.id,
      )
      return current &&
        (isToolCallFinished(current.response) ||
          call.response.status === ToolCallResponseStatus.PendingApproval)
        ? current
        : call
    }),
  }
}

// Updates the messages of a response in place and adds the new ones right
// after them, before the Live voice turns said meanwhile. Returns null when the
// message being answered is gone.
export const mergeResponseMessages = (
  messages: ChatMessage[],
  requestId: string,
  responseMessages: ChatMessage[],
): ChatMessage[] | null => {
  if (!messages.some((message) => message.id === requestId)) return null
  const updates = new Map(
    responseMessages.map((message) => [message.id, message]),
  )
  let end = -1
  const merged = messages.map((message, index) => {
    const update = updates.get(message.id)
    if (message.id === requestId || update) end = index
    if (!update) return message
    updates.delete(message.id)
    return keepChatToolCalls(message, update)
  })
  merged.splice(end + 1, 0, ...updates.values())
  return merged
}
