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

export function groupAssistantAndToolMessages(
  messages: ChatMessage[],
): (ChatUserMessage | AssistantToolMessageGroup)[] {
  return messages.reduce(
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
}
