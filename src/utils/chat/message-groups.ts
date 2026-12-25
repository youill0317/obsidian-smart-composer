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
