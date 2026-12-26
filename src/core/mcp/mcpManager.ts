import isEqual from 'lodash.isequal'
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

import { InvalidToolNameException, McpNotAvailableException } from './exception'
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
  private defaultEnv: Readonly<Record<string, string>> | null = null
  private defaultEnvPromise: Promise<Readonly<Record<string, string>>> | null =
    null
  private lifecycleController: AbortController = new AbortController()

  private servers: McpServerState[] = [] // IMPORTANT: Always use this.updateServers() to update this array
  private activeToolCalls: Map<string, AbortController> = new Map()
  private allowedToolsByConversation: Map<string, Set<string>> = new Map()
  private subscribers = new Set<(servers: McpServerState[]) => void>()

  private availableToolsCache: McpTool[] | null = null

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
      this.handleSettingsUpdate(newSettings)
    })
  }

  public async initialize(signal?: AbortSignal) {
    if (this.disabled) {
      return
    }

    if (signal?.aborted) {
      this.cleanup()
      return
    }

    if (this.lifecycleController.signal.aborted) {
      this.lifecycleController = new AbortController()
    }

    const lifecycleSignal = this.lifecycleController.signal
    const onExternalAbort = () => {
      this.cleanup()
    }
    signal?.addEventListener('abort', onExternalAbort, { once: true })

    try {
      // Create MCP servers
      const servers = await Promise.all(
        this.settings.mcp.servers.map((serverConfig) =>
          this.connectServer(serverConfig, lifecycleSignal),
        ),
      )

      if (lifecycleSignal.aborted || signal?.aborted) {
        void Promise.all(
          servers
            .filter((s) => s.status === McpServerStatus.Connected)
            .map((s) => s.client.close().catch(() => {})),
        )
        return
      }

      this.updateServers(servers)
    } finally {
      signal?.removeEventListener('abort', onExternalAbort)
    }
  }

  public cleanup() {
    if (!this.lifecycleController.signal.aborted) {
      this.lifecycleController.abort()
    }

    // Disconnect all clients
    void Promise.all(
      this.servers
        .filter((s) => s.status === McpServerStatus.Connected)
        .map((s) => s.client.close().catch(() => {})),
    )

    if (this.unsubscribeFromSettings) {
      this.unsubscribeFromSettings()
      this.unsubscribeFromSettings = null
    }

    for (const controller of this.activeToolCalls.values()) {
      controller.abort()
    }

    this.servers = []
    this.subscribers.clear()
    this.activeToolCalls.clear()
    this.availableToolsCache = null
    this.defaultEnv = null
    this.defaultEnvPromise = null
  }

  private async getDefaultEnv(
    signal?: AbortSignal,
  ): Promise<Readonly<Record<string, string>>> {
    if (this.defaultEnv) {
      return this.defaultEnv
    }

    if (!this.defaultEnvPromise) {
      let envPromise: Promise<Readonly<Record<string, string>>> | null = null
      envPromise = (async () => {
        try {
          const { shellEnv } = await import('shell-env')
          const env = await shellEnv()
          if (this.defaultEnvPromise === envPromise && !signal?.aborted) {
            this.defaultEnv = env
          }
          return env
        } catch (error) {
          if (this.defaultEnvPromise === envPromise) {
            this.defaultEnvPromise = null
          }
          throw error
        }
      })()
      this.defaultEnvPromise = envPromise
    }

    if (!signal) {
      return this.defaultEnvPromise
    }

    if (signal.aborted) {
      throw new Error('MCP initialization aborted')
    }

    const pendingEnvPromise = this.defaultEnvPromise
    return new Promise<Readonly<Record<string, string>>>((resolve, reject) => {
      const onAbort = () => {
        reject(new Error('MCP initialization aborted'))
      }
      signal.addEventListener('abort', onAbort, { once: true })
      pendingEnvPromise.then(
        (env) => {
          signal.removeEventListener('abort', onAbort)
          resolve(env)
        },
        (error) => {
          signal.removeEventListener('abort', onAbort)
          reject(error)
        },
      )
    })
  }

  public getServers() {
    return this.servers
  }

  public subscribeServersChange(callback: (servers: McpServerState[]) => void) {
    this.subscribers.add(callback)
    return () => this.subscribers.delete(callback)
  }

  public async handleSettingsUpdate(settings: SmartComposerSettings) {
    const lifecycleSignal = this.lifecycleController.signal
    if (lifecycleSignal.aborted) {
      return
    }

    this.settings = settings
    const updatedServers = settings.mcp.servers.map(
      (serverConfig: McpServerConfig): McpServerState => {
        const existingServer = this.servers.find(
          (s) => s.name === serverConfig.id,
        )
        if (
          existingServer &&
          isEqual(existingServer.config.parameters, serverConfig.parameters) &&
          existingServer.config.enabled === serverConfig.enabled
        ) {
          // Server is already up to date
          return {
            ...existingServer,
            config: serverConfig,
          }
        }
        return {
          name: serverConfig.id,
          config: serverConfig,
          status: McpServerStatus.Connecting,
        }
      },
    )

    this.updateServers(updatedServers)

    await Promise.all(
      updatedServers
        .filter((s) => s.status === McpServerStatus.Connecting)
        .map(async (s) => {
          const server = await this.connectServer(s.config, lifecycleSignal)
          if (lifecycleSignal.aborted) {
            if (server.status === McpServerStatus.Connected) {
              void server.client.close().catch(() => {})
            }
            return
          }
          let attached = false
          this.updateServers((prevServers) =>
            prevServers.map((prevServer) => {
              if (prevServer.name === server.name) {
                attached = true
                return server
              }
              return prevServer
            }),
          )
          if (!attached && server.status === McpServerStatus.Connected) {
            void server.client.close().catch(() => {})
          }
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
      void Promise.all(clientsToDisconnect.map((client) => client.close()))
    }

    this.servers = nextServers
    this.availableToolsCache = null // Invalidate available tools cache
    this.notifySubscribers() // Should call after invalidating the cache
  }

  private async connectServer(
    serverConfig: McpServerConfig,
    signal: AbortSignal = this.lifecycleController.signal,
  ): Promise<McpServerState> {
    if (this.disabled) {
      throw new McpNotAvailableException()
    }

    const { id: name, parameters: serverParams, enabled } = serverConfig

    if (!enabled || signal.aborted) {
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
    if (signal.aborted) {
      return {
        name,
        config: serverConfig,
        status: McpServerStatus.Disconnected,
      }
    }

    const client = new Client({ name, version: '1.0.0' })
    let clientClosed = false
    const closeClient = () => {
      if (!clientClosed) {
        clientClosed = true
        void client.close().catch(() => {})
      }
    }

    try {
      const defaultEnv = await this.getDefaultEnv(signal)
      if (signal.aborted) {
        return {
          name,
          config: serverConfig,
          status: McpServerStatus.Disconnected,
        }
      }

      const onAbort = () => {
        closeClient()
      }
      signal.addEventListener('abort', onAbort, { once: true })

      try {
        try {
          await client.connect(
            new StdioClientTransport({
              ...serverParams,
              env: {
                ...defaultEnv,
                ...(serverParams.env ?? {}),
              },
            }),
          )
        } catch (error) {
          if (signal.aborted) {
            closeClient()
            return {
              name,
              config: serverConfig,
              status: McpServerStatus.Disconnected,
            }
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

        if (signal.aborted) {
          closeClient()
          return {
            name,
            config: serverConfig,
            status: McpServerStatus.Disconnected,
          }
        }

        try {
          const toolList = await client.listTools()
          if (signal.aborted) {
            closeClient()
            return {
              name,
              config: serverConfig,
              status: McpServerStatus.Disconnected,
            }
          }
          return {
            name,
            config: serverConfig,
            status: McpServerStatus.Connected,
            client,
            tools: toolList.tools,
          }
        } catch (error) {
          closeClient()
          if (signal.aborted) {
            return {
              name,
              config: serverConfig,
              status: McpServerStatus.Disconnected,
            }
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
      } finally {
        signal.removeEventListener('abort', onAbort)
      }
    } catch (error) {
      if (signal.aborted) {
        return {
          name,
          config: serverConfig,
          status: McpServerStatus.Disconnected,
        }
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
  }

  public async listAvailableTools(): Promise<McpTool[]> {
    if (this.disabled) {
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

    this.availableToolsCache = [...availableTools]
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
