import { clsx } from 'clsx'
import { Check, Loader2, Terminal, Wrench, X } from 'lucide-react'
import { Notice } from 'obsidian'
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'

import { useSettings } from '../../contexts/settings-context'
import { useTools } from '../../contexts/tools-context'
import { InvalidToolNameException } from '../../core/mcp/exception'
import { parseToolName } from '../../core/mcp/tool-name-utils'
import { ToolManager } from '../../core/tools/toolManager'
import { ChatToolMessage } from '../../types/chat'
import { CLI_TOOL_NAME, CliExecution } from '../../types/cli.types'
import {
  ToolCallRequest,
  ToolCallResponse,
  ToolCallResponseStatus,
} from '../../types/tool-call.types'
import {
  getToolCallExecutionId,
  isToolCallFinished,
} from '../../utils/chat/tool-calls'
import {
  extractCliId,
  extractToolParameterSummary,
  formatToolDisplayTitle,
} from '../../utils/chat/tool-display'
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

export async function runPendingToolCallsSequentially({
  messageId,
  callsToRun,
  conversationId,
  toolManager,
  onToolCallUpdate,
  runningToolIds,
  shouldSkipCall,
}: {
  messageId: string
  callsToRun: ChatToolMessage['toolCalls']
  conversationId: string
  toolManager: Pick<ToolManager, 'callTool'>
  onToolCallUpdate: ToolCallUpdateHandler
  runningToolIds: Set<string>
  shouldSkipCall?: (toolCallId: string) => boolean
}): Promise<void> {
  if (callsToRun.length === 0) return

  // Mark all pending calls as Running synchronously first so continuation
  // waits until every call in the batch finishes.
  for (const toolCall of callsToRun) {
    runningToolIds.add(toolCall.request.id)
    const approved =
      'execution' in toolCall.response ? toolCall.response.execution : undefined
    onToolCallUpdate(messageId, toolCall.request.id, {
      status: ToolCallResponseStatus.Running,
      execution: approved,
    })
  }

  // Execute bulk-approved calls sequentially in order so calls that depend on
  // earlier calls or touch the same resource do not race.
  for (const toolCall of callsToRun) {
    const approved =
      'execution' in toolCall.response ? toolCall.response.execution : undefined
    const executionId = getToolCallExecutionId(messageId, toolCall.request.id)
    try {
      if (shouldSkipCall?.(toolCall.request.id)) {
        continue
      }
      const response = await toolManager.callTool({
        name: toolCall.request.name,
        args: toolCall.request.arguments,
        id: executionId,
        approved,
        conversationId,
      })
      onToolCallUpdate(messageId, toolCall.request.id, response)
    } catch (error) {
      onToolCallUpdate(messageId, toolCall.request.id, {
        status: ToolCallResponseStatus.Error,
        error: error instanceof Error ? error.message : String(error),
      })
    } finally {
      runningToolIds.delete(toolCall.request.id)
    }
  }
}

const ToolMessage = memo(function ToolMessage({
  message,
  conversationId,
  onToolCallUpdate,
}: {
  message: ChatToolMessage
  conversationId: string
  onToolCallUpdate: ToolCallUpdateHandler
}) {
  const toolManager = useTools()
  const runningToolIdsRef = useRef<Set<string>>(new Set())
  const latestMessageRef = useRef(message)
  latestMessageRef.current = message

  const isMountedRef = useRef(true)
  useEffect(() => {
    isMountedRef.current = true
    return () => {
      isMountedRef.current = false
    }
  }, [])

  const pendingToolCalls = useMemo(
    () =>
      message.toolCalls.filter(
        (toolCall) =>
          toolCall.response.status === ToolCallResponseStatus.PendingApproval,
      ),
    [message.toolCalls],
  )

  const handleAllowAll = useCallback(() => {
    const callsToRun = message.toolCalls.filter(
      (toolCall) =>
        toolCall.response.status === ToolCallResponseStatus.PendingApproval &&
        !runningToolIdsRef.current.has(toolCall.request.id),
    )
    if (callsToRun.length === 0) return

    void runPendingToolCallsSequentially({
      messageId: message.id,
      callsToRun,
      conversationId,
      toolManager,
      onToolCallUpdate,
      runningToolIds: runningToolIdsRef.current,
      shouldSkipCall: (toolCallId) => {
        if (!isMountedRef.current) return true
        const latestCall = latestMessageRef.current.toolCalls.find(
          (tc) => tc.request.id === toolCallId,
        )
        return !latestCall || isToolCallFinished(latestCall.response)
      },
    })
  }, [
    conversationId,
    message.id,
    message.toolCalls,
    onToolCallUpdate,
    toolManager,
  ])

  const handleRejectAll = useCallback(() => {
    for (const toolCall of message.toolCalls) {
      if (
        toolCall.response.status === ToolCallResponseStatus.PendingApproval &&
        !runningToolIdsRef.current.has(toolCall.request.id)
      ) {
        onToolCallUpdate(message.id, toolCall.request.id, {
          status: ToolCallResponseStatus.Rejected,
        })
      }
    }
  }, [message.id, message.toolCalls, onToolCallUpdate])

  return (
    <div className="smtcmp-toolcall-container">
      {pendingToolCalls.length > 1 && (
        <div className="smtcmp-toolcall-batch-bar">
          <div className="smtcmp-toolcall-batch-summary">
            <span className="smtcmp-toolcall-batch-dot" aria-hidden="true" />
            <span className="smtcmp-toolcall-batch-title">
              Waiting for approval
            </span>
            <span className="smtcmp-toolcall-batch-count">
              · {pendingToolCalls.length} tool calls pending
            </span>
          </div>
          <div className="smtcmp-toolcall-batch-actions">
            <button
              type="button"
              className="smtcmp-toolcall-batch-allow"
              onClick={handleAllowAll}
            >
              Allow All
            </button>
            <button
              type="button"
              className="smtcmp-toolcall-batch-reject"
              onClick={handleRejectAll}
            >
              Reject All
            </button>
          </div>
        </div>
      )}
      {message.toolCalls.map((toolCall, index) => (
        <div
          key={toolCall.request.id}
          className={clsx(
            (index > 0 || pendingToolCalls.length > 1) &&
              'smtcmp-toolcall-border-top',
          )}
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
  const execution = 'execution' in response ? response.execution : undefined
  const cliId = useMemo(
    () => extractCliId(request, execution),
    [request, execution],
  )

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
    execution,
    cliId,
  )

  const [isOpen, setIsOpen] = useState(
    // Open by default if the tool call requires approval
    response.status === ToolCallResponseStatus.PendingApproval,
  )
  const [isRawPayloadOpen, setIsRawPayloadOpen] = useState(false)

  const displayTitle = useMemo(
    () =>
      formatToolDisplayTitle(request.name, {
        args: request.arguments,
        execution,
      }),
    [request.name, request.arguments, execution],
  )

  const parameterSummary = useMemo(
    () => extractToolParameterSummary(request, execution),
    [request, execution],
  )

  const isCliTool = request.name === CLI_TOOL_NAME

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
              <span
                className="smtcmp-toolcall-header-type-icon"
                aria-hidden="true"
              >
                {displayTitle.isCli ? (
                  <Terminal size={14} />
                ) : (
                  <Wrench size={14} />
                )}
              </span>
              {response.status !== ToolCallResponseStatus.PendingApproval && (
                <span className="smtcmp-toolcall-header-status-label">
                  {STATUS_LABELS[response.status] || 'Unknown'}
                </span>
              )}
              <span className="smtcmp-toolcall-header-tool-title">
                {displayTitle.title}
              </span>
            </span>
            <span className="smtcmp-toolcall-header-icon smtcmp-toolcall-header-icon--status">
              <StatusIcon status={response.status} decorative />
            </span>
          </>
        }
      >
        <div className="smtcmp-toolcall-content-section">
          {parameterSummary.kind === 'cli' ? (
            <div className="smtcmp-toolcall-cli-preview">
              <code>{parameterSummary.commandPreview}</code>
            </div>
          ) : parameterSummary.rows.length > 0 ? (
            <div className="smtcmp-toolcall-summary-rows">
              {parameterSummary.rows.map((row) => (
                <div key={row.label} className="smtcmp-toolcall-summary-row">
                  <span className="smtcmp-toolcall-summary-key">
                    {row.label}:
                  </span>
                  <span className="smtcmp-toolcall-summary-value">
                    {row.value}
                  </span>
                </div>
              ))}
            </div>
          ) : (
            <div className="smtcmp-toolcall-summary-empty">No parameters</div>
          )}

          {parameterSummary.kind === 'cli' &&
            parameterSummary.rows.length > 0 && (
              <div className="smtcmp-toolcall-summary-rows">
                {parameterSummary.rows.map((row) => (
                  <div key={row.label} className="smtcmp-toolcall-summary-row">
                    <span className="smtcmp-toolcall-summary-key">
                      {row.label}:
                    </span>
                    <span className="smtcmp-toolcall-summary-value">
                      {row.value}
                    </span>
                  </div>
                ))}
              </div>
            )}

          <Disclosure
            open={isRawPayloadOpen}
            onOpenChange={setIsRawPayloadOpen}
            triggerClassName="smtcmp-toolcall-raw-toggle"
            panelClassName="smtcmp-toolcall-raw-panel"
            chevron="leading"
            chevronClassName="smtcmp-toolcall-raw-chevron"
            trigger={<span>Raw payload</span>}
          >
            <ObsidianCodeBlock
              language="json"
              content={parameterSummary.rawPayload}
            />
          </Disclosure>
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
              {isCliTool ? (
                cliId ? (
                  <SplitButton
                    primaryText="Allow"
                    onPrimaryClick={() => {
                      void handleToolCall()
                      setIsOpen(false)
                    }}
                    menuOptions={[
                      {
                        label: 'Allow for this chat',
                        onClick: () => {
                          void handleAllowForConversation()
                          void handleToolCall()
                          setIsOpen(false)
                        },
                      },
                    ]}
                  />
                ) : (
                  <button
                    onClick={() => {
                      void handleToolCall()
                      setIsOpen(false)
                    }}
                  >
                    Allow
                  </button>
                )
              ) : (
                <SplitButton
                  primaryText="Allow"
                  onPrimaryClick={() => {
                    void handleToolCall()
                    setIsOpen(false)
                  }}
                  menuOptions={[
                    {
                      label: 'Always allow this tool',
                      onClick: () => {
                        void handleToolCall()
                        void handleAllowAutoExecution()
                        setIsOpen(false)
                      },
                    },
                    {
                      label: 'Allow for this chat',
                      onClick: () => {
                        void handleToolCall()
                        void handleAllowForConversation()
                        setIsOpen(false)
                      },
                    },
                  ]}
                />
              )}
              <button
                onClick={() => {
                  void handleReject()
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
  cliId?: string,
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
        conversationId,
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
  }, [
    request,
    executionId,
    conversationId,
    onResponseUpdate,
    toolManager,
    approved,
  ])

  const handleAllowForConversation = useCallback(async () => {
    await toolManager.allowToolForConversation(
      request.name,
      conversationId,
      cliId,
    )
  }, [request.name, conversationId, cliId, toolManager])

  const handleAllowAutoExecution = useCallback(async () => {
    try {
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

      await setSettings((current) => ({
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
    } catch (error) {
      console.error('Failed to enable auto-execution for tool', error)
      new Notice(
        error instanceof Error
          ? error.message
          : 'Failed to enable auto-execution for this tool.',
      )
    }
  }, [request.name, settings.mcp.servers, setSettings])

  const handleReject = useCallback(async () => {
    onResponseUpdate({
      status: ToolCallResponseStatus.Rejected,
    })
  }, [onResponseUpdate])

  const handleAbort = useCallback(async () => {
    await toolManager.abortToolCall(executionId)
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
