import { SerializedEditorState } from 'lexical'

import { editorStateToPlainText } from '../../components/chat-view/chat-input/utils/editor-state-to-plain-text'
import { Mentionable } from '../../types/mentionable'

const EXPLICIT_ATTACHMENT_TYPES: ReadonlySet<Mentionable['type']> = new Set([
  'image',
  'file',
  'folder',
  'block',
  'url',
])

export function hasNonEmptyText(
  content: SerializedEditorState | null | undefined,
): boolean {
  if (!content?.root) return false
  return editorStateToPlainText(content).trim().length > 0
}

export function hasExplicitAttachment(
  mentionables: readonly Mentionable[],
): boolean {
  return mentionables.some((mentionable) =>
    EXPLICIT_ATTACHMENT_TYPES.has(mentionable.type),
  )
}

export function canSubmitChatMessage(
  content: SerializedEditorState | null | undefined,
  mentionables: readonly Mentionable[],
): boolean {
  return hasNonEmptyText(content) || hasExplicitAttachment(mentionables)
}

export function canSubmitVaultChatMessage(
  content: SerializedEditorState | null | undefined,
): boolean {
  return hasNonEmptyText(content)
}
