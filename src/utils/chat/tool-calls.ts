import { ChatToolMessage } from '../../types/chat'
import {
  ToolCallResponse,
  ToolCallResponseStatus,
} from '../../types/tool-call.types'

export const isToolCallFinished = ({ status }: ToolCallResponse): boolean =>
  status !== ToolCallResponseStatus.PendingApproval &&
  status !== ToolCallResponseStatus.Running

export const getToolMessageState = ({
  toolCalls,
}: ChatToolMessage): 'pending' | 'running' | 'rejected' | 'complete' => {
  const has = (...statuses: ToolCallResponseStatus[]) =>
    toolCalls.some((call) => statuses.includes(call.response.status))
  if (has(ToolCallResponseStatus.PendingApproval)) return 'pending'
  if (has(ToolCallResponseStatus.Running)) return 'running'
  if (has(ToolCallResponseStatus.Rejected, ToolCallResponseStatus.Aborted)) {
    return 'rejected'
  }
  return 'complete'
}

// Providers can give the same tool call id in every response, so a running
// call is known by its message too.
export const getToolCallExecutionId = (
  messageId: string,
  toolCallId: string,
): string => `${messageId}:${toolCallId}`
