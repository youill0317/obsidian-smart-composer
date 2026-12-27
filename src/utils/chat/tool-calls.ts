import { InvalidToolNameException } from '../../core/mcp/exception'
import { parseToolName } from '../../core/mcp/tool-name-utils'
import { ChatToolMessage } from '../../types/chat'
import { CLI_TOOL_NAME } from '../../types/cli.types'
import { RequestMessage } from '../../types/llm/request'
import {
  ToolCallRequest,
  ToolCallResponse,
  ToolCallResponseStatus,
} from '../../types/tool-call.types'

export const CLI_TOOL_FALLBACK_LABEL = 'CLI command'

export const getToolCallDisplayName = (
  request: Pick<ToolCallRequest, 'name' | 'arguments'>,
): string => {
  if (request.name === CLI_TOOL_NAME) {
    if (!request.arguments) return CLI_TOOL_FALLBACK_LABEL
    try {
      const parsed: unknown = JSON.parse(request.arguments)
      if (parsed && typeof parsed === 'object' && 'description' in parsed) {
        const { description } = parsed as { description?: unknown }
        if (typeof description === 'string') {
          const trimmed = description.trim()
          if (trimmed) return trimmed
        }
      }
    } catch {
      // Fall through to default CLI label
    }
    return CLI_TOOL_FALLBACK_LABEL
  }

  try {
    const { serverName, toolName } = parseToolName(request.name)
    return `${serverName}:${toolName}`
  } catch (error) {
    if (error instanceof InvalidToolNameException) return request.name
    throw error
  }
}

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
