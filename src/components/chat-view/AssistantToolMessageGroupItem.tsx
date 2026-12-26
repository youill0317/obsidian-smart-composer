import { memo, useMemo } from 'react'

import {
  AssistantToolMessageGroup,
  ChatAssistantMessage,
} from '../../types/chat'
import { areMessageGroupsEqual } from '../../utils/chat/message-groups'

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
  conversationId: string
  applyingBlockId: string | null
  applyCharsReceived?: number
  onApply: (request: ApplyBlockRequest) => void
  onCancelApply: () => void
  onToolCallUpdate: ToolCallUpdateHandler
  onRegenerate?: (group: AssistantToolMessageGroup) => void
  isRegenerateDisabled?: boolean
  onBranch?: (group: AssistantToolMessageGroup) => void
  onDelete?: (group: AssistantToolMessageGroup) => void
  isActionsDisabled?: boolean
  // Set while this group is being generated
  streamStartedAt?: number
}

type Item =
  | { type: 'text'; message: ChatAssistantMessage }
  | { type: 'work'; entries: WorkEntry[] }

function areAssistantToolMessageGroupItemPropsEqual(
  prev: AssistantToolMessageGroupItemProps,
  next: AssistantToolMessageGroupItemProps,
): boolean {
  return (
    areMessageGroupsEqual(prev.messages, next.messages) &&
    prev.conversationId === next.conversationId &&
    prev.applyingBlockId === next.applyingBlockId &&
    prev.applyCharsReceived === next.applyCharsReceived &&
    prev.onApply === next.onApply &&
    prev.onCancelApply === next.onCancelApply &&
    prev.onToolCallUpdate === next.onToolCallUpdate &&
    prev.onRegenerate === next.onRegenerate &&
    prev.isRegenerateDisabled === next.isRegenerateDisabled &&
    prev.onBranch === next.onBranch &&
    prev.onDelete === next.onDelete &&
    prev.isActionsDisabled === next.isActionsDisabled &&
    prev.streamStartedAt === next.streamStartedAt
  )
}

const AssistantToolMessageGroupItem = memo(
  function AssistantToolMessageGroupItem({
    messages,
    conversationId,
    applyingBlockId,
    applyCharsReceived,
    onApply,
    onCancelApply,
    onToolCallUpdate,
    onRegenerate,
    isRegenerateDisabled,
    onBranch,
    onDelete,
    isActionsDisabled,
    streamStartedAt,
  }: AssistantToolMessageGroupItemProps) {
    const handleRegenerate = useMemo(
      () => (onRegenerate ? () => onRegenerate(messages) : undefined),
      [onRegenerate, messages],
    )
    const handleBranch = useMemo(
      () => (onBranch ? () => onBranch(messages) : undefined),
      [onBranch, messages],
    )
    const handleDelete = useMemo(
      () => (onDelete ? () => onDelete(messages) : undefined),
      [onDelete, messages],
    )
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
            onRegenerate={handleRegenerate}
            isRegenerateDisabled={isRegenerateDisabled}
            onBranch={handleBranch}
            onDelete={handleDelete}
            isActionsDisabled={isActionsDisabled}
          />
        )}
      </div>
    )
  },
  areAssistantToolMessageGroupItemPropsEqual,
)

export default AssistantToolMessageGroupItem
