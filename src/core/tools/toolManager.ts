import { CLI_TOOL_NAME, CliExecution } from '../../types/cli.types'
import { McpTool } from '../../types/mcp.types'
import {
  ToolCallResponseStatus as Status,
  ToolCallRequest,
  ToolCallResponse,
} from '../../types/tool-call.types'
import { WEB_SEARCH_TOOL_NAME } from '../../types/web-search.types'
import { CliManager } from '../cli/cliManager'
import { McpManager } from '../mcp/mcpManager'

import { WebSearchTool } from './webSearchTool'

export type ListAvailableToolsOptions = {
  includeGeneralTools?: boolean
  includeWebSearch?: boolean
}

export type PrepareToolCallOptions = {
  enableWebSearch?: boolean
}

export class ToolManager {
  constructor(
    readonly cli: CliManager,
    private getMcp: () => Promise<McpManager>,
    readonly webSearch?: WebSearchTool,
  ) {}

  async listAvailableTools(
    options?: ListAvailableToolsOptions,
  ): Promise<McpTool[]> {
    const includeGeneralTools = options?.includeGeneralTools ?? true
    const includeWebSearch = options?.includeWebSearch ?? false
    const webSearchTools =
      includeWebSearch && this.webSearch
        ? this.webSearch.listAvailableTools()
        : []

    if (!includeGeneralTools) {
      return webSearchTools
    }

    const cliTools = this.cli.listAvailableTools()
    try {
      const mcp = await this.getMcp()
      const mcpTools = await mcp.listAvailableTools()
      return [...mcpTools, ...cliTools, ...webSearchTools]
    } catch (error) {
      const fallbackTools = [...cliTools, ...webSearchTools]
      if (!fallbackTools.length) throw error
      return fallbackTools
    }
  }

  async prepareCall(
    request: ToolCallRequest,
    conversationId: string,
    options?: PrepareToolCallOptions,
  ): Promise<ToolCallResponse> {
    if (request.name === WEB_SEARCH_TOOL_NAME) {
      if (!this.webSearch || !this.webSearch.isConfigured()) {
        return {
          status: Status.Error,
          error:
            'Web search API key is not configured. Add an API key in Chat settings.',
        }
      }
      return {
        status: options?.enableWebSearch
          ? Status.Running
          : Status.PendingApproval,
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
    if (params.name === WEB_SEARCH_TOOL_NAME) {
      if (!this.webSearch) {
        return {
          status: Status.Error,
          error: 'Web search tool is not available.',
        }
      }
      if (params.signal?.aborted) return { status: Status.Aborted }
      return this.webSearch.execute({
        id: params.id,
        args: params.args,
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
    if (this.webSearch?.abortToolCall(id)) {
      return
    }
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
    if (name !== CLI_TOOL_NAME && name !== WEB_SEARCH_TOOL_NAME) {
      const mcp = await this.getMcp()
      mcp.allowToolForConversation(name, conversationId)
    }
  }
}
