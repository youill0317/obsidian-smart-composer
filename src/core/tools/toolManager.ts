import { CLI_TOOL_NAME, CliExecution } from '../../types/cli.types'
import {
  ToolCallResponseStatus as Status,
  ToolCallRequest,
  ToolCallResponse,
} from '../../types/tool-call.types'
import { isVaultToolName } from '../../types/vault-tools.types'
import { CliManager } from '../cli/cliManager'
import { McpManager } from '../mcp/mcpManager'

import { VaultToolManager } from './vaultToolManager'

export class ToolManager {
  constructor(
    readonly cli: CliManager,
    private getMcp: () => Promise<McpManager>,
    readonly vault: VaultToolManager,
  ) {}

  async listAvailableTools() {
    const vaultTools = this.vault.listAvailableTools()
    const cliTools = this.cli.listAvailableTools()
    const builtinTools = [...vaultTools, ...cliTools]
    try {
      const mcp = await this.getMcp()
      const mcpTools = await mcp.listAvailableTools()
      return [...vaultTools, ...mcpTools, ...cliTools]
    } catch (error) {
      if (!builtinTools.length) throw error
      return builtinTools
    }
  }

  async prepareCall(
    request: ToolCallRequest,
    conversationId: string,
  ): Promise<ToolCallResponse> {
    if (isVaultToolName(request.name)) {
      if (!this.vault.isEnabled()) {
        return {
          status: Status.Error,
          error:
            'Built-in vault tools are disabled. Enable them in Chat settings to allow vault tool access.',
        }
      }
      return {
        status: Status.PendingApproval,
      }
    }
    if (request.name === CLI_TOOL_NAME) {
      try {
        const execution = await this.cli.prepare(request.arguments)
        return {
          status: execution.automatic ? Status.Running : Status.PendingApproval,
          execution,
        }
      } catch (error) {
        return {
          status: Status.Error,
          error: error instanceof Error ? error.message : String(error),
        }
      }
    }
    const allowed = (await this.getMcp()).isToolExecutionAllowed({
      requestToolName: request.name,
      conversationId,
    })
    return { status: allowed ? Status.Running : Status.PendingApproval }
  }

  async callTool(params: {
    name: string
    args?: string
    id: string
    signal?: AbortSignal
    approved?: CliExecution
  }): Promise<ToolCallResponse> {
    if (isVaultToolName(params.name)) {
      return this.vault.callTool({
        name: params.name,
        args: params.args,
        id: params.id,
        signal: params.signal,
      })
    }
    if (params.name === CLI_TOOL_NAME) {
      return this.cli.execute(
        params.id,
        params.args,
        params.approved,
        params.signal,
      )
    }
    const mcp = await this.getMcp()
    if (params.signal?.aborted) return { status: Status.Aborted }
    return mcp.callTool(params)
  }

  async abortToolCall(id: string) {
    if (this.vault.abortToolCall(id)) return
    if (!this.cli.abortToolCall(id)) {
      try {
        const mcp = await this.getMcp()
        mcp.abortToolCall(id)
      } catch {
        /* MCP may be unavailable. */
      }
    }
  }

  async allowToolForConversation(name: string, conversationId: string) {
    if (name !== CLI_TOOL_NAME && !isVaultToolName(name)) {
      const mcp = await this.getMcp()
      mcp.allowToolForConversation(name, conversationId)
    }
  }
}
