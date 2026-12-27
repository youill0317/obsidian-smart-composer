import { ChatToolMessage } from '../../types/chat'
import { RequestMessage } from '../../types/llm/request'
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

export const filterValidToolPairs = (
  messages: RequestMessage[],
): RequestMessage[] => {
  const toolResultIds = new Set<string>()
  const assistantToolCallIds = new Set<string>()
  for (const msg of messages) {
    if (msg.role === 'tool') {
      toolResultIds.add(msg.tool_call.id)
    } else if (msg.role === 'assistant' && msg.tool_calls) {
      for (const toolCall of msg.tool_calls) {
        assistantToolCallIds.add(toolCall.id)
      }
    }
  }

  // TODO: Also verify that tool messages appear right after their corresponding assistant tool calls
  const filteredMessages: RequestMessage[] = []
  for (const msg of messages) {
    switch (msg.role) {
      case 'user':
        filteredMessages.push(msg)
        break
      case 'assistant': {
        if (!msg.tool_calls) {
          filteredMessages.push(msg)
          break
        }
        // Filter out tool calls that don't have a corresponding tool message
        const filteredToolCalls = msg.tool_calls.filter((t) =>
          toolResultIds.has(t.id),
        )
        filteredMessages.push({
          ...msg,
          tool_calls:
            filteredToolCalls.length > 0 ? filteredToolCalls : undefined,
        })
        break
      }
      case 'tool': {
        // Filter out tool messages that don't have a corresponding assistant message
        if (assistantToolCallIds.has(msg.tool_call.id)) {
          filteredMessages.push(msg)
        }
        break
      }
      default:
        filteredMessages.push(msg)
        break
    }
  }

  return filteredMessages
}
