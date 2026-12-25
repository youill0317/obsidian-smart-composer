import { RequestMessage } from '../../types/llm/request'
import { ClassifiedError } from '../../utils/diagnostics/error-classifier'

export type QuickAskAnchor = {
  from: number
  to: number
  hasSelection: boolean
}

export type QuickAskTurn = {
  role: 'user' | 'assistant'
  content: string
}

export type QuickAskStatus = 'idle' | 'streaming' | 'error'

export type QuickAskModelOption = {
  id: string
  name: string
}

export type QuickAskSessionSnapshot = {
  sessionId: string
  anchor: QuickAskAnchor
  selectedText: string
  modelId: string
  availableModels: QuickAskModelOption[]
  turns: QuickAskTurn[]
  status: QuickAskStatus
  error: ClassifiedError | null
  lastFailedPrompt: string | null
}

export type QuickAskPanelActions = {
  onSubmit: (prompt: string, modelId: string) => void
  onCancelStream: () => void
  onRetry: () => void
  onModelChange: (modelId: string) => void
  onReplaceSelection: () => void
  onInsertAtCursor: () => void
  onCopy: () => Promise<boolean>
  onSendToChat: (draftPrompt: string) => void
  onClose: () => void
  onOpenSettings: () => void
}

export const QUICK_ASK_SYSTEM_PROMPT = `You are a concise writing assistant embedded inside an Obsidian Markdown editor.
When the user provides selected text and asks to rewrite, edit, or transform it, respond with only the updated Markdown text without surrounding commentary or code fences unless requested.
When the user asks a question or asks to draft new text, answer directly in clean Markdown.`

/**
 * Maps an anchored selection or cursor offset across CodeMirror document edits.
 */
export function mapAnchorThroughChanges(
  anchor: QuickAskAnchor,
  mapPos: (pos: number, assoc?: number) => number,
): QuickAskAnchor {
  if (!anchor.hasSelection) {
    const nextPos = mapPos(anchor.to, 1)
    return {
      from: nextPos,
      to: nextPos,
      hasSelection: false,
    }
  }

  const nextFrom = mapPos(anchor.from, 1)
  const nextTo = mapPos(anchor.to, -1)
  return {
    from: nextFrom,
    to: Math.max(nextFrom, nextTo),
    hasSelection: true,
  }
}

/**
 * Builds provider-neutral RequestMessages for an inline Quick Ask session,
 * preserving selected text context on the first turn and supporting follow-ups.
 */
export function buildQuickAskMessages({
  selectedText,
  turns,
  systemPrompt,
}: {
  selectedText: string
  turns: QuickAskTurn[]
  systemPrompt?: string
}): RequestMessage[] {
  const combinedSystemPrompt = systemPrompt?.trim()
    ? `${QUICK_ASK_SYSTEM_PROMPT}\n\n${systemPrompt.trim()}`
    : QUICK_ASK_SYSTEM_PROMPT

  const messages: RequestMessage[] = [
    {
      role: 'system',
      content: combinedSystemPrompt,
    },
  ]

  let attachedSelection = false
  for (const turn of turns) {
    if (turn.role === 'user' && !attachedSelection && selectedText.length > 0) {
      attachedSelection = true
      messages.push({
        role: 'user',
        content: `<selected_text>\n${selectedText}\n</selected_text>\n\n${turn.content}`,
      })
    } else {
      messages.push({
        role: turn.role,
        content: turn.content,
      })
    }
  }

  return messages
}

/**
 * Formats inline Quick Ask prompts and draft text for handoff to sidebar ChatView.
 */
export function formatQuickAskHandoffPrompt(
  turns: QuickAskTurn[],
  draftPrompt: string,
): string {
  const trimmedDraft = draftPrompt.trim()
  if (turns.length === 0) {
    return trimmedDraft
  }

  const parts: string[] = []
  for (const turn of turns) {
    const content = turn.content.trim()
    if (!content) continue
    if (turn.role === 'user') {
      parts.push(`Prompt: ${content}`)
    } else {
      parts.push(`Response:\n${content}`)
    }
  }

  if (trimmedDraft) {
    parts.push(trimmedDraft)
  }

  return parts.join('\n\n')
}

export function getLatestAssistantOutput(turns: QuickAskTurn[]): string {
  for (let i = turns.length - 1; i >= 0; i--) {
    if (turns[i].role === 'assistant' && turns[i].content.length > 0) {
      return turns[i].content
    }
  }
  return ''
}
