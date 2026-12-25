import {
  AssistantToolMessageGroup,
  ChatAssistantMessage,
  ChatMessage,
} from '../../types/chat'

import AssistantMessageAnnotations from './AssistantMessageAnnotations'
import AssistantMessageContent, {
  ApplyBlockRequest,
} from './AssistantMessageContent'
import AssistantMessageReasoning from './AssistantMessageReasoning'
import AssistantToolMessageGroupActions from './AssistantToolMessageGroupActions'
import AssistantWorkGroup, { WorkEntry } from './AssistantWorkGroup'
import StreamStats from './StreamStats'
import ToolMessage, { ToolCallUpdateHandler } from './ToolMessage'

export type AssistantToolMessageGroupItemProps = {
  messages: AssistantToolMessageGroup
  contextMessages: ChatMessage[]
  conversationId: string
  applyingBlockId: string | null
  applyCharsReceived?: number
  onApply: (request: ApplyBlockRequest) => void
  onCancelApply: () => void
  onToolCallUpdate: ToolCallUpdateHandler
  onRegenerate?: () => void
  isRegenerateDisabled?: boolean
  // Set while this group is being generated
  streamStartedAt?: number
}

type Item =
  | { type: 'text'; message: ChatAssistantMessage }
  | { type: 'work'; entries: WorkEntry[] }

export default function AssistantToolMessageGroupItem({
  messages,
  contextMessages,
  conversationId,
  applyingBlockId,
  applyCharsReceived,
  onApply,
  onCancelApply,
  onToolCallUpdate,
  onRegenerate,
  isRegenerateDisabled,
  streamStartedAt,
}: AssistantToolMessageGroupItemProps) {
  // Reasoning and tool calls are gathered into work items; answer text
  // (with its annotations) stays outside and splits them.
  const items: Item[] = []
  for (const message of messages) {
    const entry: WorkEntry | null =
      message.role === 'tool'
        ? { type: 'tool', message }
        : message.reasoning
          ? { type: 'reasoning', message }
          : null
    if (entry) {
      const last = items.at(-1)
      if (last?.type === 'work') {
        last.entries.push(entry)
      } else {
        items.push({ type: 'work', entries: [entry] })
      }
    }
    if (
      message.role === 'assistant' &&
      (message.content || message.annotations)
    ) {
      items.push({ type: 'text', message })
    }
  }

  const lastWorkIndex = items.map((item) => item.type).lastIndexOf('work')
  const stats =
    streamStartedAt !== undefined ? (
      <StreamStats
        startedAt={streamStartedAt}
        text={messages
          .map((m) =>
            m.role === 'assistant' ? (m.reasoning ?? '') + m.content : '',
          )
          .join('')}
      />
    ) : undefined
  const durationMs = messages.reduce(
    (sum, m) =>
      sum + (m.role === 'assistant' ? (m.metadata?.durationMs ?? 0) : 0),
    0,
  )

  return (
    <div className="smtcmp-assistant-tool-message-group">
      {items.map((item, index) => {
        if (item.type === 'text') {
          const { message } = item
          return (
            <div
              key={`text-${message.id}`}
              className="smtcmp-chat-messages-assistant"
            >
              {message.annotations && (
                <AssistantMessageAnnotations
                  annotations={message.annotations}
                />
              )}
              <AssistantMessageContent
                messageId={message.id}
                content={message.content}
                contextMessages={contextMessages}
                handleApply={onApply}
                onCancelApply={onCancelApply}
                applyingBlockId={applyingBlockId}
                applyCharsReceived={
                  applyingBlockId?.startsWith(`${message.id}:`)
                    ? applyCharsReceived
                    : undefined
                }
              />
            </div>
          )
        }

        const { entries } = item
        const key = `work-${entries[0].message.id}`
        const isLastWork = index === lastWorkIndex
        const toolCallCount = entries.reduce(
          (count, entry) =>
            count +
            (entry.type === 'tool' ? entry.message.toolCalls.length : 0),
          0,
        )

        if (toolCallCount === 0) {
          return (
            <div key={key} className="smtcmp-chat-messages-assistant">
              {entries.map((entry, entryIndex) => (
                <AssistantMessageReasoning
                  key={entry.message.id}
                  reasoning={
                    entry.type === 'reasoning'
                      ? (entry.message.reasoning ?? '')
                      : ''
                  }
                  stats={
                    isLastWork && entryIndex === entries.length - 1
                      ? stats
                      : undefined
                  }
                />
              ))}
            </div>
          )
        }

        if (
          entries.length === 1 &&
          entries[0].type === 'tool' &&
          toolCallCount === 1
        ) {
          return (
            <div key={key}>
              <ToolMessage
                message={entries[0].message}
                conversationId={conversationId}
                onToolCallUpdate={onToolCallUpdate}
              />
            </div>
          )
        }

        return (
          <AssistantWorkGroup
            key={key}
            entries={entries}
            conversationId={conversationId}
            onToolCallUpdate={onToolCallUpdate}
            stats={isLastWork ? stats : undefined}
            isActive={index === items.length - 1}
            durationMs={
              isLastWork && !stats && durationMs > 0 ? durationMs : undefined
            }
          />
        )
      })}
      {messages.length > 0 && (
        <AssistantToolMessageGroupActions
          messages={messages}
          onRegenerate={onRegenerate}
          isRegenerateDisabled={isRegenerateDisabled}
        />
      )}
    </div>
  )
}
