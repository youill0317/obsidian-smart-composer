import { SerializedEditorState, SerializedLexicalNode } from 'lexical'

import { MENTION_NODE_TYPE } from './chat-input/plugins/mention/MentionNode'

export type ReadOnlyTextSegment =
  | { type: 'text'; text: string }
  | { type: 'mention'; text: string }
  | { type: 'linebreak' }

function collectInlineSegments(
  node: SerializedLexicalNode,
  segments: ReadOnlyTextSegment[],
): void {
  if (node.type === 'linebreak') {
    segments.push({ type: 'linebreak' })
    return
  }
  if (
    node.type === MENTION_NODE_TYPE &&
    'text' in node &&
    typeof node.text === 'string'
  ) {
    segments.push({ type: 'mention', text: node.text })
    return
  }
  if ('text' in node && typeof node.text === 'string') {
    segments.push({ type: 'text', text: node.text })
    return
  }
  if ('children' in node && Array.isArray(node.children)) {
    for (const child of node.children as SerializedLexicalNode[]) {
      collectInlineSegments(child, segments)
    }
  }
}

export function extractUserMessageParagraphs(
  editorState: SerializedEditorState | null,
): ReadOnlyTextSegment[][] {
  if (!editorState?.root || !('children' in editorState.root)) {
    return []
  }

  const rootChildren = editorState.root.children
  if (!Array.isArray(rootChildren) || rootChildren.length === 0) {
    return []
  }

  return rootChildren.map((child) => {
    const segments: ReadOnlyTextSegment[] = []
    collectInlineSegments(child, segments)
    return segments
  })
}

export function userMessageToPlainText(
  editorState: SerializedEditorState | null,
): string {
  const paragraphs = extractUserMessageParagraphs(editorState)
  return paragraphs
    .map((segments) =>
      segments
        .map((segment) => (segment.type === 'linebreak' ? '\n' : segment.text))
        .join(''),
    )
    .join('\n')
}
