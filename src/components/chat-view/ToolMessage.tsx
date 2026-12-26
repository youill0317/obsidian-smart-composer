import clsx from 'clsx'
import { Check, Loader2, X } from 'lucide-react'
import { memo, useCallback, useMemo, useRef, useState } from 'react'

import { useSettings } from '../../contexts/settings-context'
import { useTools } from '../../contexts/tools-context'
import { InvalidToolNameException } from '../../core/mcp/exception'
import { parseToolName } from '../../core/mcp/tool-name-utils'
import { ChatToolMessage } from '../../types/chat'
import { CLI_TOOL_NAME, CliExecution } from '../../types/cli.types'
import {
  ToolCallRequest,
  ToolCallResponse,
  ToolCallResponseStatus,
} from '../../types/tool-call.types'
import { WEB_SEARCH_TOOL_NAME } from '../../types/web-search.types'
import { getToolCallExecutionId } from '../../utils/chat/tool-calls'
import { Disclosure } from '../common/Disclosure'
import { SplitButton } from '../common/SplitButton'

import { ObsidianCodeBlock } from './ObsidianMarkdown'

const STATUS_LABELS: Record<ToolCallResponseStatus, string> = {
  [ToolCallResponseStatus.PendingApproval]: 'Call',
  [ToolCallResponseStatus.Rejected]: 'Rejected',
  [ToolCallResponseStatus.Running]: 'Running',
  [ToolCallResponseStatus.Success]: 'Called',
  [ToolCallResponseStatus.Error]: 'Failed',
  [ToolCallResponseStatus.Aborted]: 'Aborted',
}

export const getToolMessageContent = (message: ChatToolMessage): string => {
  return message.toolCalls
    ?.map((toolCall) => {
      const { serverName, toolName } = (() => {
        try {
          return parseToolName(toolCall.request.name)
        } catch (error) {
          if (error instanceof InvalidToolNameException) {
            return { serverName: null, toolName: toolCall.request.name }
          }
          throw error
        }
      })()
      return [
        `${STATUS_LABELS[toolCall.response.status]} ${serverName ? `${serverName}:${toolName}` : toolName}`,
        ...(toolCall.request.arguments
          ? [`Parameters: ${toolCall.request.arguments}`]
          : []),
      ].join('\n')
    })
    .join('\n')
}

export type ToolCallUpdateHandler = (
  messageId: string,
  toolCallId: string,
  response: ToolCallResponse,
) => void

const ToolMessage = memo(function ToolMessage({
  message,
  conversationId,
  onToolCallUpdate,
}: {
  message: ChatToolMessage
  conversationId: string
  onToolCallUpdate: ToolCallUpdateHandler
}) {
  return (
    <div className="smtcmp-toolcall-container">
      {message.toolCalls.map((toolCall, index) => (
        <div
          key={toolCall.request.id}
          className={clsx(index > 0 && 'smtcmp-toolcall-border-top')}
        >
          <ToolCallItem
            request={toolCall.request}
            response={toolCall.response}
            executionId={getToolCallExecutionId(
              message.id,
              toolCall.request.id,
            )}
            conversationId={conversationId}
            onResponseUpdate={(response) =>
              onToolCallUpdate(message.id, toolCall.request.id, response)
            }
          />
        </div>
      ))}
    </div>
  )
})

function ToolCallItem({
  request,
  response,
  executionId,
  conversationId,
  onResponseUpdate,
}: {
  request: ToolCallRequest
  response: ToolCallResponse
  executionId: string
  conversationId: string
  onResponseUpdate: (response: ToolCallResponse) => void
}) {
  const {
    handleToolCall,
    handleAllowForConversation,
    handleAllowAutoExecution,
    handleReject,
    handleAbort,
  } = useToolCall(
    request,
    executionId,
    conversationId,
    onResponseUpdate,
    'execution' in response ? response.execution : undefined,
  )

  const [isOpen, setIsOpen] = useState(
    // Open by default if the tool call requires approval
    response.status === ToolCallResponseStatus.PendingApproval,
  )

  const { serverName, toolName } = useMemo(() => {
    try {
      return parseToolName(request.name)
    } catch (error) {
      if (error instanceof InvalidToolNameException) {
        return {
          serverName: null,
          toolName: request.name,
        }
      }
      throw error
    }
  }, [request.name])
  // What a CLI or web_search call does, as the model put it
  const description = useMemo(() => {
    if (!request.arguments) return null
    if (request.name === CLI_TOOL_NAME) {
      try {
        const { description } = JSON.parse(request.arguments) as {
          description?: unknown
        }
        return typeof description === 'string' && description.trim()
          ? description
          : null
      } catch {
        return null
      }
    }
    if (request.name === WEB_SEARCH_TOOL_NAME) {
      try {
        const { query } = JSON.parse(request.arguments) as {
          query?: unknown
        }
        return typeof query === 'string' && query.trim()
          ? `web_search: ${query.trim()}`
          : null
      } catch {
        return null
      }
    }
    return null
  }, [request.name, request.arguments])
  const parameters = useMemo(() => {
    if (!request.arguments) {
      return 'No parameters'
    }
    try {
      return JSON.stringify(JSON.parse(request.arguments), null, 2)
    } catch (error) {
      return request.arguments
    }
  }, [request.arguments])

  return (
    <div className="smtcmp-toolcall">
      <Disclosure
        open={isOpen}
        onOpenChange={setIsOpen}
        triggerClassName="smtcmp-toolcall-header"
        panelClassName="smtcmp-toolcall-content"
        chevron="leading"
        chevronClassName="smtcmp-toolcall-header-icon"
        trigger={
          <>
            <span className="smtcmp-toolcall-header-content">
              <span>{STATUS_LABELS[response.status] || 'Unknown'}</span>
              <span>&nbsp;&nbsp;</span>
              {description ? (
                <span>{description}</span>
              ) : (
                <span className="smtcmp-toolcall-header-tool-name">
                  {serverName ? `${serverName}:${toolName}` : toolName}
                </span>
              )}
            </span>
            <span className="smtcmp-toolcall-header-icon smtcmp-toolcall-header-icon--status">
              <StatusIcon status={response.status} decorative />
            </span>
          </>
        }
      >
        <div className="smtcmp-toolcall-content-section">
          <div>Parameters:</div>
          <ObsidianCodeBlock
            language="json"
            content={
              'execution' in response && response.execution
                ? JSON.stringify(
                    response.execution,
                    (key, value: unknown) =>
                      key === 'configuration' || key === 'automatic'
                        ? undefined
                        : value,
                    2,
                  )
                : parameters
            }
          />
        </div>
        {response.status === ToolCallResponseStatus.Success && (
          <div className="smtcmp-toolcall-content-section">
            <div>Result:</div>
            <ObsidianCodeBlock content={response.data.text} />
          </div>
        )}
        {response.status === ToolCallResponseStatus.Error && (
          <div className="smtcmp-toolcall-content-section">
            <div>Error:</div>
            <ObsidianCodeBlock content={response.error} />
          </div>
        )}
      </Disclosure>
      {(response.status === ToolCallResponseStatus.PendingApproval ||
        response.status === ToolCallResponseStatus.Running) && (
        <div className="smtcmp-toolcall-footer">
          {response.status === ToolCallResponseStatus.PendingApproval && (
            <div className="smtcmp-toolcall-footer-actions">
              {request.name === CLI_TOOL_NAME ||
              request.name === WEB_SEARCH_TOOL_NAME ? (
                <button
                  onClick={() => {
                    void handleToolCall()
                    setIsOpen(false)
                  }}
                >
                  Allow
                </button>
              ) : (
                <SplitButton
                  primaryText="Allow"
                  onPrimaryClick={() => {
                    handleToolCall()
                    setIsOpen(false)
                  }}
                  menuOptions={[
                    {
                      label: 'Always allow this tool',
                      onClick: () => {
                        handleToolCall()
                        handleAllowAutoExecution()
                        setIsOpen(false)
                      },
                    },
                    {
                      label: 'Allow for this chat',
                      onClick: () => {
                        handleToolCall()
                        handleAllowForConversation()
                        setIsOpen(false)
                      },
                    },
                  ]}
                />
              )}
              <button
                onClick={() => {
                  handleReject()
                  setIsOpen(false)
                }}
              >
                Reject
              </button>
            </div>
          )}
          {response.status === ToolCallResponseStatus.Running && (
            <div className="smtcmp-toolcall-footer-actions">
              <button onClick={handleAbort}>Abort</button>
            </div>
          )}
        </div>
      )}
    </div>
  )
}

function useToolCall(
  request: ToolCallRequest,
  executionId: string,
  conversationId: string,
  onResponseUpdate: (response: ToolCallResponse) => void,
  approved?: CliExecution,
) {
  const { settings, setSettings } = useSettings()
  const toolManager = useTools()

  const running = useRef(false)
  const handleToolCall = useCallback(async () => {
    if (running.current) return
    running.current = true
    onResponseUpdate({
      status: ToolCallResponseStatus.Running,
      execution: approved,
    })
    try {
      const toolCallResponse = await toolManager.callTool({
        name: request.name,
        args: request.arguments,
        id: executionId,
        approved,
      })
      onResponseUpdate(toolCallResponse)
    } catch (error) {
      onResponseUpdate({
        status: ToolCallResponseStatus.Error,
        error: error instanceof Error ? error.message : String(error),
      })
    } finally {
      running.current = false
    }
  }, [request, executionId, onResponseUpdate, toolManager, approved])

  const handleAllowForConversation = useCallback(async () => {
    toolManager.allowToolForConversation(request.name, conversationId)
  }, [request, conversationId, toolManager])

  const handleAllowAutoExecution = useCallback(async () => {
    const { serverName, toolName } = parseToolName(request.name)
    const server = settings.mcp.servers.find((s) => s.id === serverName)
    if (!server) {
      throw new Error(`Server ${serverName} not found`)
    }
    const toolOptions = { ...server.toolOptions }
    if (!toolOptions[toolName]) {
      // If the tool is not in the toolOptions, add it with default values
      toolOptions[toolName] = {
        allowAutoExecution: false,
        disabled: false,
      }
    }
    toolOptions[toolName] = {
      ...toolOptions[toolName],
      allowAutoExecution: true,
    }

    setSettings((current) => ({
      ...current,
      mcp: {
        ...current.mcp,
        servers: current.mcp.servers.map((s) =>
          s.id === server.id
            ? {
                ...s,
                toolOptions: toolOptions,
              }
            : s,
        ),
      },
    }))
  }, [request, settings, setSettings])

  const handleReject = useCallback(async () => {
    onResponseUpdate({
      status: ToolCallResponseStatus.Rejected,
    })
  }, [onResponseUpdate])

  const handleAbort = useCallback(async () => {
    toolManager.abortToolCall(executionId)
    onResponseUpdate({
      status: ToolCallResponseStatus.Aborted,
    })
  }, [executionId, onResponseUpdate, toolManager])

  return {
    handleToolCall,
    handleAllowForConversation,
    handleAllowAutoExecution,
    handleReject,
    handleAbort,
  }
}

const STATUS_ICON_LABELS: Partial<Record<ToolCallResponseStatus, string>> = {
  [ToolCallResponseStatus.Error]: 'Failed',
  [ToolCallResponseStatus.Rejected]: 'Rejected',
  [ToolCallResponseStatus.Aborted]: 'Aborted',
  [ToolCallResponseStatus.Running]: 'Running',
  [ToolCallResponseStatus.Success]: 'Succeeded',
}

export function StatusIcon({
  status,
  decorative = false,
}: {
  status: ToolCallResponseStatus
  decorative?: boolean
}) {
  const label = STATUS_ICON_LABELS[status]
  const accessibilityProps = decorative
    ? { 'aria-hidden': true as const }
    : { role: 'img' as const, 'aria-label': label }

  switch (status) {
    case ToolCallResponseStatus.PendingApproval:
      return null
    case ToolCallResponseStatus.Rejected:
    case ToolCallResponseStatus.Aborted:
    case ToolCallResponseStatus.Error:
      return (
        <X
          size={16}
          style={{ color: 'var(--text-error)' }}
          {...accessibilityProps}
        />
      )
    case ToolCallResponseStatus.Running:
      return <Loader2 size={16} className="spinner" {...accessibilityProps} />
    case ToolCallResponseStatus.Success:
      return (
        <Check
          size={16}
          style={{ color: 'var(--text-success)' }}
          {...accessibilityProps}
        />
      )
    default:
      return null
  }
}

export default ToolMessage
