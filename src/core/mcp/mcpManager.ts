import { Platform } from 'obsidian'

import { SmartComposerSettings } from '../../settings/schema/setting.types'
import {
  McpServerConfig,
  McpServerState,
  McpServerStatus,
  McpTool,
  McpToolCallResult,
} from '../../types/mcp.types'
import {
  ToolCallResponse,
  ToolCallResponseStatus,
} from '../../types/tool-call.types'
import { deepEqual } from '../../utils/common/deep-equal'

import { InvalidToolNameException, McpNotAvailableException } from './exception'
import { getShellEnv } from './shellEnv'
import {
  getToolName,
  parseToolName,
  validateServerName,
} from './tool-name-utils'

export class McpManager {
  static readonly TOOL_NAME_DELIMITER = '__' // Delimiter for tool name construction (serverName__toolName)

  public readonly disabled = !Platform.isDesktop // MCP should be disabled on mobile since it doesn't support node.js

  private settings: SmartComposerSettings
  private unsubscribeFromSettings: (() => void) | null
  private defaultEnv: Record<string, string> = {}
  private initAbortController: AbortController | null = null

  private servers: McpServerState[] = [] // IMPORTANT: Always use this.updateServers() to update this array
  private activeToolCalls: Map<string, AbortController> = new Map()
  private allowedToolsByConversation: Map<string, Set<string>> = new Map()
  private subscribers = new Set<(servers: McpServerState[]) => void>()

  private availableToolsCache: McpTool[] | null = null
  private isDisposed = false
  private serverGenerations: Map<string, number> = new Map()
  private settingsUpdateCount = 0

  constructor({
    settings,
    registerSettingsListener,
  }: {
    settings: SmartComposerSettings
    registerSettingsListener: (
      listener: (settings: SmartComposerSettings) => void,
    ) => () => void
  }) {
    this.settings = settings
    this.unsubscribeFromSettings = registerSettingsListener((newSettings) => {
      void this.handleSettingsUpdate(newSettings)
    })
  }

  private nextServerGeneration(serverId: string): number {
    const next = (this.serverGenerations.get(serverId) ?? 0) + 1
    this.serverGenerations.set(serverId, next)
    return next
  }

  private isServerGenerationCurrent(
    serverId: string,
    generation: number,
  ): boolean {
    return (
      !this.isDisposed && this.serverGenerations.get(serverId) === generation
    )
  }

  private async closeClientSafely(client: {
    close: () => Promise<void>
  }): Promise<void> {
    try {
      await client.close()
    } catch {
      // Ignore secondary errors during cleanup or error recovery
    }
  }

  public async initialize() {
    if (this.disabled || this.isDisposed) {
      return
    }

    // Get default environment variables asynchronously
    const initAbortController = new AbortController()
    this.initAbortController = initAbortController
    try {
      this.defaultEnv = await getShellEnv({
        signal: initAbortController.signal,
      })
    } finally {
      if (this.initAbortController === initAbortController) {
        this.initAbortController = null
      }
    }
    if (this.isDisposed) {
      return
    }

    const initSettingsVersion = this.settingsUpdateCount
    const attempts = this.settings.mcp.servers.map((serverConfig) => ({
      serverConfig,
      generation: this.nextServerGeneration(serverConfig.id),
    }))

    // Create MCP servers
    const results = await Promise.all(
      attempts.map(async ({ serverConfig, generation }) => ({
        generation,
        server: await this.connectServer(serverConfig, generation),
      })),
    )

    if (this.isDisposed || this.settingsUpdateCount !== initSettingsVersion) {
      await Promise.all(
        results.map(({ server }) =>
          server?.status === McpServerStatus.Connected
            ? this.closeClientSafely(server.client)
            : Promise.resolve(),
        ),
      )
      return
    }

    const nextServers: McpServerState[] = []
    const staleClients: { close: () => Promise<void> }[] = []

    for (const { generation, server } of results) {
      if (!server) {
        continue
      }
      if (!this.isServerGenerationCurrent(server.name, generation)) {
        if (server.status === McpServerStatus.Connected) {
          staleClients.push(server.client)
        }
        continue
      }
      nextServers.push(server)
    }

    if (staleClients.length > 0) {
      await Promise.all(
        staleClients.map((client) => this.closeClientSafely(client)),
      )
    }

    if (this.isDisposed || this.settingsUpdateCount !== initSettingsVersion) {
      await Promise.all(
        nextServers.map((server) =>
          server.status === McpServerStatus.Connected
            ? this.closeClientSafely(server.client)
            : Promise.resolve(),
        ),
      )
      return
    }

    this.updateServers(nextServers)
  }

  public cleanup() {
    this.isDisposed = true

    if (this.initAbortController) {
      this.initAbortController.abort()
      this.initAbortController = null
    }

    // Advance generation tokens for all tracked and active servers
    const allServerIds = new Set<string>(this.serverGenerations.keys())
    for (const server of this.servers) {
      allServerIds.add(server.name)
    }
    for (const serverId of allServerIds) {
      this.nextServerGeneration(serverId)
    }

    // Disconnect all connected clients
    void Promise.all(
      this.servers
        .filter((s) => s.status === McpServerStatus.Connected)
        .map((s) => this.closeClientSafely(s.client)),
    )

    // Abort all active tool calls
    for (const controller of this.activeToolCalls.values()) {
      controller.abort()
    }
    this.activeToolCalls.clear()

    if (this.unsubscribeFromSettings) {
      this.unsubscribeFromSettings()
      this.unsubscribeFromSettings = null
    }

    this.servers = []
    this.availableToolsCache = null
    this.subscribers.clear()
  }

  public getServers() {
    return this.servers
  }

  public subscribeServersChange(callback: (servers: McpServerState[]) => void) {
    this.subscribers.add(callback)
    return () => this.subscribers.delete(callback)
  }

  public async handleSettingsUpdate(settings: SmartComposerSettings) {
    if (this.isDisposed) {
      return
    }

    this.settings = settings
    this.settingsUpdateCount += 1

    const nextServerIds = new Set(settings.mcp.servers.map((s) => s.id))
    const removedServerIds = new Set<string>()
    for (const serverId of this.serverGenerations.keys()) {
      if (!nextServerIds.has(serverId)) {
        removedServerIds.add(serverId)
      }
    }
    for (const server of this.servers) {
      if (!nextServerIds.has(server.name)) {
        removedServerIds.add(server.name)
      }
    }
    for (const serverId of removedServerIds) {
      this.nextServerGeneration(serverId)
    }

    const serversToConnect: {
      config: McpServerConfig
      generation: number
    }[] = []

    const updatedServers = settings.mcp.servers.map(
      (serverConfig: McpServerConfig): McpServerState => {
        const existingServer = this.servers.find(
          (s) => s.name === serverConfig.id,
        )
        if (
          existingServer &&
          deepEqual(
            existingServer.config.parameters,
            serverConfig.parameters,
          ) &&
          existingServer.config.enabled === serverConfig.enabled
        ) {
          // Server is already up to date
          return {
            ...existingServer,
            config: serverConfig,
          }
        }
        const generation = this.nextServerGeneration(serverConfig.id)
        serversToConnect.push({ config: serverConfig, generation })
        return {
          name: serverConfig.id,
          config: serverConfig,
          status: McpServerStatus.Connecting,
        }
      },
    )

    this.updateServers(updatedServers)

    await Promise.all(
      serversToConnect.map(async ({ config, generation }) => {
        const server = await this.connectServer(config, generation)
        if (!server || !this.isServerGenerationCurrent(config.id, generation)) {
          if (server?.status === McpServerStatus.Connected) {
            await this.closeClientSafely(server.client)
          }
          return
        }
        this.updateServers((prevServers) =>
          prevServers.map((prevServer) =>
            prevServer.name === server.name
              ? { ...server, config: prevServer.config }
              : prevServer,
          ),
        )
      }),
    )
  }

  private notifySubscribers() {
    for (const cb of this.subscribers) cb(this.servers)
  }

  private updateServers(
    newServersOrUpdater?:
      | McpServerState[]
      | ((prevServers: McpServerState[]) => McpServerState[]),
  ) {
    if (this.isDisposed) {
      return
    }

    const currentServers = this.servers
    const nextServers =
      typeof newServersOrUpdater === 'function'
        ? newServersOrUpdater(currentServers)
        : (newServersOrUpdater ?? currentServers)

    // Find clients that need to be disconnected
    const clientsToDisconnect = currentServers
      .filter((server) => server.status === McpServerStatus.Connected)
      .map((server) => server.client)
      .filter(
        (client) =>
          !nextServers.some(
            (server) =>
              server.status === McpServerStatus.Connected &&
              server.client === client,
          ),
      )

    // Disconnect clients in the background
    if (clientsToDisconnect.length > 0) {
      void Promise.all(
        clientsToDisconnect.map((client) => this.closeClientSafely(client)),
      )
    }

    this.servers = nextServers
    this.availableToolsCache = null // Invalidate available tools cache
    this.notifySubscribers() // Should call after invalidating the cache
  }

  private async connectServer(
    serverConfig: McpServerConfig,
    generation: number,
  ): Promise<McpServerState | null> {
    if (this.disabled) {
      throw new McpNotAvailableException()
    }

    const { id: name, parameters: serverParams, enabled } = serverConfig

    if (!this.isServerGenerationCurrent(name, generation)) {
      return null
    }

    if (!enabled) {
      return {
        name,
        config: serverConfig,
        status: McpServerStatus.Disconnected,
      }
    }

    try {
      validateServerName(name)
    } catch (error) {
      return {
        name,
        config: serverConfig,
        status: McpServerStatus.Error,
        error: error as Error,
      }
    }

    const { Client } = await import('@modelcontextprotocol/sdk/client/index.js')
    const { StdioClientTransport } = await import(
      '@modelcontextprotocol/sdk/client/stdio.js'
    )

    if (!this.isServerGenerationCurrent(name, generation)) {
      return null
    }

    const client = new Client({ name, version: '1.0.0' })

    try {
      await client.connect(
        new StdioClientTransport({
          ...serverParams,
          env: {
            ...this.defaultEnv,
            ...(serverParams.env ?? {}),
          },
        }),
      )
    } catch (error) {
      await this.closeClientSafely(client)
      if (!this.isServerGenerationCurrent(name, generation)) {
        return null
      }
      return {
        name,
        config: serverConfig,
        status: McpServerStatus.Error,
        error: new Error(
          `Failed to connect to MCP server ${name}: ${error instanceof Error ? error.message : String(error)}`,
        ),
      }
    }

    if (!this.isServerGenerationCurrent(name, generation)) {
      await this.closeClientSafely(client)
      return null
    }

    try {
      const toolList = await client.listTools()
      if (!this.isServerGenerationCurrent(name, generation)) {
        await this.closeClientSafely(client)
        return null
      }
      return {
        name,
        config: serverConfig,
        status: McpServerStatus.Connected,
        client,
        tools: toolList.tools,
      }
    } catch (error) {
      await this.closeClientSafely(client)
      if (!this.isServerGenerationCurrent(name, generation)) {
        return null
      }
      return {
        name,
        config: serverConfig,
        status: McpServerStatus.Error,
        error: new Error(
          `Failed to list tools for MCP server ${name}: ${error instanceof Error ? error.message : String(error)}`,
        ),
      }
    }
  }

  public async listAvailableTools(): Promise<McpTool[]> {
    if (this.disabled || this.isDisposed) {
      return []
    }

    if (this.availableToolsCache) {
      return this.availableToolsCache
    }

    const availableTools = (
      await Promise.all(
        this.servers.map(async (server): Promise<McpTool[]> => {
          if (server.status !== McpServerStatus.Connected) {
            return []
          }
          try {
            const toolList = await server.client.listTools()
            return toolList.tools
              .filter((tool) => !server.config.toolOptions[tool.name]?.disabled)
              .map((tool) => ({
                ...tool,
                name: getToolName(server.name, tool.name),
              }))
          } catch (error) {
            console.error(
              `Failed to list tools for MCP server ${server.name}: ${error instanceof Error ? error.message : String(error)}`,
            )
            return []
          }
        }),
      )
    ).flat()

    if (!this.isDisposed) {
      this.availableToolsCache = [...availableTools]
    }
    return availableTools
  }

  public allowToolForConversation(
    requestToolName: string,
    conversationId: string,
  ): void {
    let allowedTools = this.allowedToolsByConversation.get(conversationId)
    if (!allowedTools) {
      allowedTools = new Set<string>()
      this.allowedToolsByConversation.set(conversationId, allowedTools)
    }
    allowedTools.add(requestToolName)
  }

  public isToolExecutionAllowed({
    requestToolName,
    conversationId,
  }: {
    requestToolName: string
    conversationId?: string
  }): boolean {
    try {
      const { serverName, toolName } = parseToolName(requestToolName)
      const server = this.servers.find((server) => server.name === serverName)
      if (!server) {
        return false
      }
      const toolOption = server.config.toolOptions[toolName]
      // A disabled tool must not run, even with an earlier grant.
      if (toolOption?.disabled) {
        return false
      }
      // Check if the tool is allowed for the conversation
      if (
        conversationId &&
        this.allowedToolsByConversation
          .get(conversationId)
          ?.has(requestToolName)
      ) {
        return true
      }
      return toolOption?.allowAutoExecution ?? false
    } catch (error) {
      if (error instanceof InvalidToolNameException) {
        return false
      }
      throw error
    }
  }

  public async callTool({
    name,
    args,
    id,
    signal,
  }: {
    name: string
    args?: Record<string, unknown> | string | undefined
    id?: string
    signal?: AbortSignal
  }): Promise<
    Extract<
      ToolCallResponse,
      {
        status:
          | ToolCallResponseStatus.Success
          | ToolCallResponseStatus.Error
          | ToolCallResponseStatus.Aborted
      }
    >
  > {
    if (this.disabled) {
      throw new McpNotAvailableException()
    }

    if (signal?.aborted) return { status: ToolCallResponseStatus.Aborted }

    const toolAbortController = new AbortController()
    if (id !== undefined) {
      const existingAbortController = this.activeToolCalls.get(id)
      if (existingAbortController) {
        existingAbortController.abort()
      }
      this.activeToolCalls.set(id, toolAbortController)
    }
    const abort = () => toolAbortController.abort()
    const compositeSignal = toolAbortController.signal
    if (signal) {
      signal.addEventListener('abort', abort, { once: true })
    }

    try {
      const { serverName, toolName } = parseToolName(name)
      const server = this.servers.find((server) => server.name === serverName)
      if (!server) {
        throw new Error(`MCP server ${serverName} not found`)
      }
      if (server.status !== McpServerStatus.Connected) {
        throw new Error(`MCP server ${serverName} is not connected`)
      }
      const { client } = server

      const parsedArgs: Record<string, unknown> | undefined =
        typeof args === 'string' ? (args === '' ? {} : JSON.parse(args)) : args

      const result = (await client.callTool(
        {
          name: toolName,
          arguments: parsedArgs,
        },
        undefined,
        {
          signal: compositeSignal,
        },
      )) as McpToolCallResult

      if (result.content.length === 0) {
        throw new Error('Tool call returned no content')
      }
      if (result.content[0].type !== 'text') {
        throw new Error(
          `Tool result with content type ${result.content[0].type} is not currently supported.`,
        )
      }
      if (result.isError) {
        return {
          status: ToolCallResponseStatus.Error,
          error: result.content[0].text,
        }
      }
      return {
        status: ToolCallResponseStatus.Success,
        data: {
          type: 'text',
          text: result.content[0].text,
        },
      }
    } catch (error) {
      // The SDK rejects with the same McpError for a cancel and a timeout.
      if (compositeSignal.aborted) {
        return {
          status: ToolCallResponseStatus.Aborted,
        }
      }

      // Handle other errors
      return {
        status: ToolCallResponseStatus.Error,
        error: error.message || 'Unknown error occurred',
      }
    } finally {
      signal?.removeEventListener('abort', abort)
      if (id !== undefined) {
        this.activeToolCalls.delete(id)
      }
    }
  }

  public abortToolCall(id: string): boolean {
    if (this.disabled) {
      return false
    }
    const toolAbortController = this.activeToolCalls.get(id)
    if (toolAbortController) {
      toolAbortController.abort()
      this.activeToolCalls.delete(id)
      return true
    }
    return false
  }
}
