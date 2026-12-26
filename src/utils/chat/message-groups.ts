import { v4 as uuidv4 } from 'uuid'

import {
  AssistantToolMessageGroup,
  ChatAssistantMessage,
  ChatMessage,
  ChatToolMessage,
  ChatUserMessage,
} from '../../types/chat'

const isLiveVoiceAnswer = (
  message: ChatAssistantMessage | ChatToolMessage,
): boolean => message.role === 'assistant' && message.liveVoice === true

export function areMessageGroupsEqual(
  a: AssistantToolMessageGroup,
  b: AssistantToolMessageGroup,
): boolean {
  if (a === b) return true
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false
  }
  return true
}

export function groupAssistantAndToolMessages(
  messages: ChatMessage[],
  previousGroups?: (ChatUserMessage | AssistantToolMessageGroup)[],
): (ChatUserMessage | AssistantToolMessageGroup)[] {
  const nextGroups = messages.reduce(
    (
      acc: (ChatUserMessage | AssistantToolMessageGroup)[],
      message,
    ): (ChatUserMessage | AssistantToolMessageGroup)[] => {
      if (message.role === 'user') {
        // Always push user messages directly
        acc.push(message)
      } else {
        // For assistant or tool messages, check if we can add to an existing group
        const lastItem = acc[acc.length - 1]

        // If last item is an array (a group), and current message is an assistant or tool message, add to group
        // Live voice answers and the chat model's responses are not grouped together.
        if (
          Array.isArray(lastItem) &&
          (message.role === 'assistant' || message.role === 'tool') &&
          isLiveVoiceAnswer(lastItem[lastItem.length - 1]) ===
            isLiveVoiceAnswer(message)
        ) {
          lastItem.push(message)
        } else {
          // Otherwise, create a new group
          acc.push([message])
        }
      }
      return acc
    },
    [],
  )

  if (!previousGroups || previousGroups.length === 0) {
    return nextGroups
  }

  return nextGroups.map((item, index) => {
    if (!Array.isArray(item)) return item
    const prevItem = previousGroups[index]
    if (Array.isArray(prevItem) && areMessageGroupsEqual(prevItem, item)) {
      return prevItem
    }
    return item
  })
}

export function getContextMessagesForMessage(
  messages: ChatMessage[],
  messageId: string,
): ChatMessage[] {
  const grouped = groupAssistantAndToolMessages(messages)
  const groupIndex = grouped.findIndex(
    (item) =>
      Array.isArray(item) && item.some((message) => message.id === messageId),
  )
  if (groupIndex === -1) return messages
  return grouped
    .slice(0, groupIndex + 1)
    .flatMap((item): ChatMessage[] => (Array.isArray(item) ? item : [item]))
}

export function removeUserMessage(
  messages: ChatMessage[],
  messageId: string,
): ChatMessage[] {
  const userIndex = messages.findIndex(
    (message) => message.role === 'user' && message.id === messageId,
  )
  if (userIndex === -1) {
    return messages
  }

  let endIndex = userIndex + 1
  while (endIndex < messages.length && messages[endIndex].role !== 'user') {
    endIndex++
  }

  return [...messages.slice(0, userIndex), ...messages.slice(endIndex)]
}

export function removeAssistantMessageGroup(
  messages: ChatMessage[],
  group: AssistantToolMessageGroup,
): ChatMessage[] {
  if (group.length === 0) return messages
  const idsToRemove = new Set(group.map((message) => message.id))
  if (!messages.some((message) => idsToRemove.has(message.id))) {
    return messages
  }
  return messages.filter((message) => !idsToRemove.has(message.id))
}

export function cloneMessagesWithFreshIds(
  messages: ChatMessage[],
  createId: () => string = uuidv4,
): ChatMessage[] {
  const idMap = new Map<string, string>()
  for (const message of messages) {
    idMap.set(message.id, createId())
  }

  return messages.map((message): ChatMessage => {
    const id = idMap.get(message.id) ?? createId()
    switch (message.role) {
      case 'user':
        return {
          ...message,
          id,
          mentionables: [...message.mentionables],
          ...(message.similaritySearchResults
            ? { similaritySearchResults: [...message.similaritySearchResults] }
            : {}),
        }
      case 'assistant': {
        const { requestStartId, ...rest } = message
        const remappedRequestStartId = requestStartId
          ? idMap.get(requestStartId)
          : undefined
        return {
          ...rest,
          id,
          ...(remappedRequestStartId
            ? { requestStartId: remappedRequestStartId }
            : {}),
          ...(message.annotations
            ? { annotations: [...message.annotations] }
            : {}),
          ...(message.toolCallRequests
            ? { toolCallRequests: [...message.toolCallRequests] }
            : {}),
        }
      }
      case 'tool':
        return {
          ...message,
          id,
          toolCalls: message.toolCalls.map((toolCall) => ({ ...toolCall })),
        }
    }
  })
}

export function cloneConversationPrefixForMessage(
  messages: ChatMessage[],
  messageId: string,
  createId: () => string = uuidv4,
): ChatMessage[] {
  if (!messages.some((message) => message.id === messageId)) {
    return []
  }
  const prefix = getContextMessagesForMessage(messages, messageId)
  return cloneMessagesWithFreshIds(prefix, createId)
}
