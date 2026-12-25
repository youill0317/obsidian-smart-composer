import { ReactNode, useState } from 'react'

import { ChatAssistantMessage, ChatToolMessage } from '../../types/chat'
import { ToolCallResponseStatus } from '../../types/tool-call.types'
import { formatToolDisplayTitle } from '../../utils/chat/tool-display'
import { Disclosure } from '../common/Disclosure'

import AssistantMessageReasoning from './AssistantMessageReasoning'
import { formatDuration } from './StreamStats'
import ToolMessage, { StatusIcon, ToolCallUpdateHandler } from './ToolMessage'

export type WorkEntry =
  | { type: 'reasoning'; message: ChatAssistantMessage }
  | { type: 'tool'; message: ChatToolMessage }

// Status shown for the whole group, by priority
const GROUP_STATUS_ORDER: ToolCallResponseStatus[] = [
  ToolCallResponseStatus.PendingApproval,
  ToolCallResponseStatus.Running,
  ToolCallResponseStatus.Error,
  ToolCallResponseStatus.Rejected,
  ToolCallResponseStatus.Aborted,
  ToolCallResponseStatus.Success,
]

const getToolDisplayName = (
  toolCall: ChatToolMessage['toolCalls'][number],
): string => {
  return formatToolDisplayTitle(toolCall.request.name, {
    args: toolCall.request.arguments,
    execution:
      'execution' in toolCall.response
        ? toolCall.response.execution
        : undefined,
  }).title
}

// Reasoning and tool calls between answer texts, folded into one toggle
export default function AssistantWorkGroup({
  entries,
  conversationId,
  onToolCallUpdate,
  stats,
  isActive,
  durationMs,
}: {
  entries: WorkEntry[]
  conversationId: string
  onToolCallUpdate: ToolCallUpdateHandler
  // Shown while the response is generated
  stats?: ReactNode
  // The agent is still working in this group (no answer text after it yet)
  isActive: boolean
  durationMs?: number
}) {
  const [isOpen, setIsOpen] = useState(false)
  const toolCalls = entries.flatMap((entry) =>
    entry.type === 'tool' ? entry.message.toolCalls : [],
  )
  const statuses = toolCalls.map((toolCall) => toolCall.response.status)
  const status = GROUP_STATUS_ORDER.find((s) => statuses.includes(s))
  const runningCall = [...toolCalls]
    .reverse()
    .find(
      (toolCall) => toolCall.response.status === ToolCallResponseStatus.Running,
    )

  const pendingCount = toolCalls.filter(
    (toolCall) =>
      toolCall.response.status === ToolCallResponseStatus.PendingApproval,
  ).length
  const toolCallCount = `${toolCalls.length} tool call${toolCalls.length === 1 ? '' : 's'}`
  let label = toolCallCount
  if (status === ToolCallResponseStatus.PendingApproval) {
    label =
      pendingCount > 1
        ? `Waiting for approval · ${pendingCount} tool calls pending`
        : 'Waiting for approval'
  } else if (runningCall) {
    label = `Running ${getToolDisplayName(runningCall)}`
  } else if (stats && isActive) {
    label = 'Reasoning…'
  } else if (durationMs) {
    const duration = formatDuration(Math.round(durationMs / 1000))
    label = `Worked for ${duration} · ${toolCallCount}`
  }

  // While collapsed, tool calls waiting for approval are still shown and
  // fold back once the user approves or rejects them. Hidden entries stay
  // mounted so an approved call still receives its result.
  const isVisible = (entry: WorkEntry) =>
    isOpen ||
    (entry.type === 'tool' &&
      entry.message.toolCalls.some(
        (toolCall) =>
          toolCall.response.status === ToolCallResponseStatus.PendingApproval,
      ))

  return (
    <div className="smtcmp-toolcall-container">
      <div className="smtcmp-toolcall">
        <Disclosure
          open={isOpen}
          onOpenChange={setIsOpen}
          triggerClassName="smtcmp-toolcall-header"
          panelClassName="smtcmp-work-group-content"
          keepMounted
          panelHidden={!entries.some(isVisible)}
          chevron="leading"
          chevronClassName="smtcmp-toolcall-header-icon"
          trigger={
            <>
              <span className="smtcmp-toolcall-header-content">{label}</span>
              <span className="smtcmp-toolcall-header-icon smtcmp-toolcall-header-icon--status">
                {stats ?? (status && <StatusIcon status={status} />)}
              </span>
            </>
          }
        >
          {entries.map((entry) => (
            <div key={entry.message.id} hidden={!isVisible(entry)}>
              {entry.type === 'reasoning' ? (
                <AssistantMessageReasoning
                  reasoning={entry.message.reasoning ?? ''}
                />
              ) : (
                <ToolMessage
                  message={entry.message}
                  conversationId={conversationId}
                  onToolCallUpdate={onToolCallUpdate}
                />
              )}
            </div>
          ))}
        </Disclosure>
      </div>
    </div>
  )
}
