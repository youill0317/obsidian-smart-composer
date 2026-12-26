import { ChatUserMessage } from '../../types/chat'
import { generateUuid } from '../../utils/common/uuid'

import { editorStateToPlainText } from './chat-input/utils/editor-state-to-plain-text'

export function hasDraftContent(message: ChatUserMessage): boolean {
  const hasText =
    message.content !== null &&
    editorStateToPlainText(message.content).trim().length > 0
  if (hasText) {
    return true
  }
  return message.mentionables.some(
    (mentionable) => mentionable.type !== 'current-file',
  )
}

export function saveConversationDraft(
  drafts: Map<string, ChatUserMessage>,
  conversationId: string,
  message: ChatUserMessage,
): void {
  if (hasDraftContent(message)) {
    drafts.set(conversationId, {
      ...message,
      mentionables: [...message.mentionables],
    })
  } else {
    drafts.delete(conversationId)
  }
}

export function restoreConversationDraft(
  drafts: Map<string, ChatUserMessage>,
  conversationId: string,
  createEmptyMessage: () => ChatUserMessage,
  nextId: () => string = generateUuid,
): ChatUserMessage {
  const savedDraft = drafts.get(conversationId)
  if (!savedDraft) {
    return createEmptyMessage()
  }
  return {
    ...savedDraft,
    id: nextId(),
    mentionables: [...savedDraft.mentionables],
  }
}

export function clearConversationDraft(
  drafts: Map<string, ChatUserMessage>,
  conversationId: string,
): void {
  drafts.delete(conversationId)
}
