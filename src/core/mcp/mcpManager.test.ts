import { Platform } from 'obsidian'

import {
  SmartComposerSettings,
  smartComposerSettingsSchema,
} from '../../settings/schema/setting.types'
import {
  McpServerConfig,
  McpServerStatus,
  McpTool,
} from '../../types/mcp.types'

import { McpManager } from './mcpManager'

jest.mock('lodash.isequal', () => ({
  __esModule: true,
  default: jest.requireActual('lodash.isequal'),
}))

jest.mock('shell-env', () => ({
  shellEnvSync: jest.fn(() => ({ PATH: '/usr/bin' })),
}))

const mockToolListChangedSchema = {
  method: 'notifications/tools/list_changed',
}

jest.mock('@modelcontextprotocol/sdk/types.js', () => ({
  ToolListChangedNotificationSchema: mockToolListChangedSchema,
}))

jest.mock('@modelcontextprotocol/sdk/client/stdio.js', () => ({
  StdioClientTransport: jest.fn().mockImplementation((params) => ({ params })),
}))

type NotificationHandler = (notification: unknown) => void | Promise<void>

type MockClientRecord = {
  name: string
  client: MockClient
}

const createdClients: MockClientRecord[] = []
const toolsByServer = new Map<string, McpTool[]>()
const listToolsImplByServer = new Map<
  string,
  (client: MockClient) => Promise<{ tools: McpTool[] }>
>()

class MockClient {
  public readonly name: string
  public readonly connect = jest.fn().mockResolvedValue(undefined)
  public readonly close = jest.fn().mockResolvedValue(undefined)
  public readonly listTools = jest.fn(async () => {
    const customImpl = listToolsImplByServer.get(this.name)
    if (customImpl) {
      return customImpl(this)
    }
    return { tools: toolsByServer.get(this.name) ?? [] }
  })
  public readonly notificationHandlers = new Map<unknown, NotificationHandler>()
  public readonly setNotificationHandler = jest.fn(
    (schema: unknown, handler: NotificationHandler) => {
      this.notificationHandlers.set(schema, handler)
    },
  )

  constructor({ name }: { name: string; version: string }) {
    this.name = name
    createdClients.push({ name, client: this })
  }

  public emitToolsListChanged(): void {
    const handler = this.notificationHandlers.get(mockToolListChangedSchema)
    if (!handler) {
      throw new Error(
        `No ToolListChangedNotificationSchema handler registered for ${this.name}`,
      )
    }
    void handler({ method: 'notifications/tools/list_changed' })
  }
}

jest.mock('@modelcontextprotocol/sdk/client/index.js', () => ({
  Client: MockClient,
}))

function createTool(name: string, description = `Tool ${name}`): McpTool {
  return {
    name,
    description,
    inputSchema: {
      type: 'object',
      properties: {},
    },
  }
}

function createServerConfig(
  id: string,
  overrides: Partial<McpServerConfig> = {},
): McpServerConfig {
  return {
    id,
    parameters: {
      command: 'node',
      args: [`${id}.js`],
    },
    enabled: true,
    toolOptions: {},
    ...overrides,
  }
}

function createSettings(servers: McpServerConfig[]): SmartComposerSettings {
  const base = smartComposerSettingsSchema.parse({})
  return {
    ...base,
    mcp: {
      ...base.mcp,
      servers,
    },
  }
}

function flushMicrotasks(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve))
}

function getClientForServer(name: string, index = 0): MockClient {
  const matches = createdClients
    .filter((entry) => entry.name === name)
    .map((entry) => entry.client)
  const match = matches[index]
  if (!match) {
    throw new Error(`Expected MockClient for ${name} at index ${index}`)
  }
  return match
}

describe('McpManager', () => {
  beforeEach(() => {
    createdClients.length = 0
    toolsByServer.clear()
    listToolsImplByServer.clear()
    ;(Platform as { isDesktop: boolean }).isDesktop = true
  })

  afterEach(() => {
    jest.restoreAllMocks()
    ;(Platform as { isDesktop: boolean }).isDesktop = true
  })

  it('sends exactly 1 tools/list IPC per enabled server across initialize and listAvailableTools', async () => {
    toolsByServer.set('alpha', [createTool('read'), createTool('write')])
    toolsByServer.set('beta', [createTool('search')])

    const settings = createSettings([
      createServerConfig('alpha', {
        toolOptions: { write: { disabled: true } },
      }),
      createServerConfig('beta'),
      createServerConfig('disabled-server', { enabled: false }),
    ])

    const manager = new McpManager({
      settings,
      registerSettingsListener: () => () => {},
    })

    await manager.initialize()

    // First and concurrent listAvailableTools calls should reuse cached server.tools
    const [first, second] = await Promise.all([
      manager.listAvailableTools(),
      manager.listAvailableTools(),
    ])

    expect(first.map((t) => t.name)).toEqual(['alpha__read', 'beta__search'])
    expect(second.map((t) => t.name)).toEqual(['alpha__read', 'beta__search'])

    expect(getClientForServer('alpha').listTools).toHaveBeenCalledTimes(1)
    expect(getClientForServer('beta').listTools).toHaveBeenCalledTimes(1)
    expect(createdClients).toHaveLength(2)

    manager.cleanup()
  })

  it('skips updateServers, cache invalidation, and subscriber notifications on unrelated settings updates', async () => {
    toolsByServer.set('alpha', [createTool('read')])
    const initialSettings = createSettings([createServerConfig('alpha')])

    let settingsListener: ((s: SmartComposerSettings) => void) | undefined
    const manager = new McpManager({
      settings: initialSettings,
      registerSettingsListener: (listener) => {
        settingsListener = listener
        return () => {}
      },
    })

    await manager.initialize()
    await manager.listAvailableTools()

    const onServersChange = jest.fn()
    manager.subscribeServersChange(onServersChange)

    const updatedModelSettings: SmartComposerSettings = {
      ...initialSettings,
      chatModelId: 'gpt-4.1',
      mcp: {
        servers: [createServerConfig('alpha')],
      },
    }
    await manager.handleSettingsUpdate(updatedModelSettings)

    const toggledToolsSettings: SmartComposerSettings = {
      ...updatedModelSettings,
      chatOptions: {
        ...updatedModelSettings.chatOptions,
        enableTools: !updatedModelSettings.chatOptions.enableTools,
      },
      mcp: {
        servers: [createServerConfig('alpha')],
      },
    }
    settingsListener?.(toggledToolsSettings)
    await flushMicrotasks()

    const tools = await manager.listAvailableTools()
    expect(tools.map((t) => t.name)).toEqual(['alpha__read'])
    expect(onServersChange).not.toHaveBeenCalled()
    expect(getClientForServer('alpha').listTools).toHaveBeenCalledTimes(1)

    manager.cleanup()
  })

  it('updates available tools and notifies subscribers when toolOptions changes without reconnecting or calling listTools', async () => {
    toolsByServer.set('alpha', [createTool('read'), createTool('write')])
    const initialSettings = createSettings([createServerConfig('alpha')])

    const manager = new McpManager({
      settings: initialSettings,
      registerSettingsListener: () => () => {},
    })

    await manager.initialize()
    expect((await manager.listAvailableTools()).map((t) => t.name)).toEqual([
      'alpha__read',
      'alpha__write',
    ])

    const onServersChange = jest.fn()
    manager.subscribeServersChange(onServersChange)

    const alphaClient = getClientForServer('alpha')

    // Update toolOptions to disable 'write'
    const updatedSettings = createSettings([
      createServerConfig('alpha', {
        toolOptions: { write: { disabled: true } },
      }),
    ])
    await manager.handleSettingsUpdate(updatedSettings)

    expect(onServersChange).toHaveBeenCalledTimes(1)
    expect(alphaClient.close).not.toHaveBeenCalled()
    expect(createdClients).toHaveLength(1)
    expect(alphaClient.listTools).toHaveBeenCalledTimes(1)
    expect((await manager.listAvailableTools()).map((t) => t.name)).toEqual([
      'alpha__read',
    ])

    // Even if a caller mutates server.config.toolOptions in place before handleSettingsUpdate
    const currentServer = manager.getServers()[0]
    currentServer.config.toolOptions.read = { disabled: true }
    await manager.handleSettingsUpdate({
      ...updatedSettings,
      mcp: {
        servers: [currentServer.config],
      },
    })

    expect(onServersChange).toHaveBeenCalledTimes(2)
    expect(alphaClient.listTools).toHaveBeenCalledTimes(1)
    expect(await manager.listAvailableTools()).toEqual([])

    manager.cleanup()
  })

  it('refreshes only the notified server on notifications/tools/list_changed and notifies subscribers', async () => {
    toolsByServer.set('alpha', [createTool('read')])
    toolsByServer.set('beta', [createTool('search')])

    const settings = createSettings([
      createServerConfig('alpha'),
      createServerConfig('beta'),
    ])

    const manager = new McpManager({
      settings,
      registerSettingsListener: () => () => {},
    })

    await manager.initialize()
    expect((await manager.listAvailableTools()).map((t) => t.name)).toEqual([
      'alpha__read',
      'beta__search',
    ])

    const onServersChange = jest.fn()
    manager.subscribeServersChange(onServersChange)

    const alphaClient = getClientForServer('alpha')
    const betaClient = getClientForServer('beta')

    // Server alpha registers a new tool dynamically
    toolsByServer.set('alpha', [createTool('read'), createTool('create')])
    alphaClient.emitToolsListChanged()
    await flushMicrotasks()

    expect(alphaClient.listTools).toHaveBeenCalledTimes(2)
    expect(betaClient.listTools).toHaveBeenCalledTimes(1)
    expect(onServersChange).toHaveBeenCalledTimes(1)
    expect((await manager.listAvailableTools()).map((t) => t.name)).toEqual([
      'alpha__read',
      'alpha__create',
      'beta__search',
    ])

    manager.cleanup()
  })

  it('coalesces notifications/tools/list_changed arriving during an in-flight refresh into a single follow-up refresh', async () => {
    const refreshResolvers: ((value: { tools: McpTool[] }) => void)[] = []
    let callCount = 0

    listToolsImplByServer.set('alpha', () => {
      callCount += 1
      if (callCount === 1) {
        return Promise.resolve({ tools: [createTool('initial')] })
      }
      return new Promise((resolve) => {
        refreshResolvers.push(resolve)
      })
    })

    const manager = new McpManager({
      settings: createSettings([createServerConfig('alpha')]),
      registerSettingsListener: () => () => {},
    })

    await manager.initialize()
    const alphaClient = getClientForServer('alpha')

    const onServersChange = jest.fn()
    manager.subscribeServersChange(onServersChange)

    // Fire multiple rapid notifications while the first refresh is in flight
    alphaClient.emitToolsListChanged()
    alphaClient.emitToolsListChanged()
    alphaClient.emitToolsListChanged()

    // Only one refresh should be in flight at a time
    expect(alphaClient.listTools).toHaveBeenCalledTimes(2)
    expect(refreshResolvers).toHaveLength(1)

    // Resolve the first refresh; the queued notifications should trigger one follow-up refresh
    refreshResolvers[0]({ tools: [createTool('initial'), createTool('added')] })
    await flushMicrotasks()

    expect(alphaClient.listTools).toHaveBeenCalledTimes(3)
    expect(refreshResolvers).toHaveLength(2)
    expect(onServersChange).toHaveBeenCalledTimes(1)
    expect((await manager.listAvailableTools()).map((t) => t.name)).toEqual([
      'alpha__initial',
      'alpha__added',
    ])

    // Resolve the follow-up refresh; no further refresh should be scheduled
    refreshResolvers[1]({
      tools: [
        createTool('initial'),
        createTool('added'),
        createTool('added-while-refreshing'),
      ],
    })
    await flushMicrotasks()

    expect(alphaClient.listTools).toHaveBeenCalledTimes(3)
    expect(onServersChange).toHaveBeenCalledTimes(2)
    expect((await manager.listAvailableTools()).map((t) => t.name)).toEqual([
      'alpha__initial',
      'alpha__added',
      'alpha__added-while-refreshing',
    ])

    manager.cleanup()
  })

  it('does not run a queued follow-up refresh after the server disconnects or replaces its Client', async () => {
    let resolveStaleRefresh: ((value: { tools: McpTool[] }) => void) | undefined

    listToolsImplByServer.set('alpha', (client) => {
      if (client === getClientForServer('alpha', 0)) {
        if (client.listTools.mock.calls.length === 1) {
          return Promise.resolve({ tools: [createTool('old-tool')] })
        }
        return new Promise((resolve) => {
          resolveStaleRefresh = resolve
        })
      }
      return Promise.resolve({ tools: [createTool('new-client-tool')] })
    })

    const manager = new McpManager({
      settings: createSettings([createServerConfig('alpha')]),
      registerSettingsListener: () => () => {},
    })

    await manager.initialize()
    const oldClient = getClientForServer('alpha', 0)

    // Start a refresh and queue a follow-up refresh on the old client
    oldClient.emitToolsListChanged()
    oldClient.emitToolsListChanged()
    expect(oldClient.listTools).toHaveBeenCalledTimes(2)

    // Reconnect server alpha with new parameters (replaces Client instance)
    await manager.handleSettingsUpdate(
      createSettings([
        createServerConfig('alpha', {
          parameters: { command: 'node', args: ['alpha-v2.js'] },
        }),
      ]),
    )

    const onServersChange = jest.fn()
    manager.subscribeServersChange(onServersChange)

    // Resolve the stale refresh from oldClient; it must not apply or run a follow-up refresh
    resolveStaleRefresh?.({ tools: [createTool('stale-tool')] })
    await flushMicrotasks()

    expect(oldClient.listTools).toHaveBeenCalledTimes(2)
    expect(onServersChange).not.toHaveBeenCalled()
    expect((await manager.listAvailableTools()).map((t) => t.name)).toEqual([
      'alpha__new-client-tool',
    ])

    manager.cleanup()
  })

  it('discards refresh results if the server disconnected or replaced its Client before listTools resolved', async () => {
    let resolveStaleRefresh: ((value: { tools: McpTool[] }) => void) | undefined

    listToolsImplByServer.set('alpha', (client) => {
      if (client === getClientForServer('alpha', 0)) {
        if (client.listTools.mock.calls.length === 1) {
          return Promise.resolve({ tools: [createTool('old-tool')] })
        }
        return new Promise((resolve) => {
          resolveStaleRefresh = resolve
        })
      }
      return Promise.resolve({ tools: [createTool('new-client-tool')] })
    })

    const manager = new McpManager({
      settings: createSettings([createServerConfig('alpha')]),
      registerSettingsListener: () => () => {},
    })

    await manager.initialize()
    const oldClient = getClientForServer('alpha', 0)

    // Start a refresh on the old client
    oldClient.emitToolsListChanged()
    expect(oldClient.listTools).toHaveBeenCalledTimes(2)

    // Reconnect server alpha with new parameters (replaces Client instance)
    await manager.handleSettingsUpdate(
      createSettings([
        createServerConfig('alpha', {
          parameters: { command: 'node', args: ['alpha-v2.js'] },
        }),
      ]),
    )

    const onServersChange = jest.fn()
    manager.subscribeServersChange(onServersChange)

    // Now resolve the stale refresh from oldClient
    resolveStaleRefresh?.({ tools: [createTool('stale-tool')] })
    await flushMicrotasks()

    expect(onServersChange).not.toHaveBeenCalled()
    expect((await manager.listAvailableTools()).map((t) => t.name)).toEqual([
      'alpha__new-client-tool',
    ])

    manager.cleanup()
  })

  it('logs an error and keeps server state consistent when tools/list_changed refresh fails', async () => {
    const consoleErrorSpy = jest
      .spyOn(console, 'error')
      .mockImplementation(() => {})

    let attempt = 0
    listToolsImplByServer.set('alpha', () => {
      attempt += 1
      if (attempt === 1) {
        return Promise.resolve({ tools: [createTool('stable')] })
      }
      if (attempt === 2) {
        return Promise.reject(new Error('transport failed'))
      }
      return Promise.resolve({
        tools: [createTool('stable'), createTool('recovered')],
      })
    })

    const manager = new McpManager({
      settings: createSettings([createServerConfig('alpha')]),
      registerSettingsListener: () => () => {},
    })

    await manager.initialize()
    const onServersChange = jest.fn()
    manager.subscribeServersChange(onServersChange)

    const alphaClient = getClientForServer('alpha')
    alphaClient.emitToolsListChanged()
    await flushMicrotasks()

    expect(consoleErrorSpy).toHaveBeenCalledWith(
      expect.stringContaining('Failed to refresh tools for MCP server alpha'),
    )
    expect(onServersChange).not.toHaveBeenCalled()
    expect(manager.getServers()[0].status).toBe(McpServerStatus.Connected)
    expect((await manager.listAvailableTools()).map((t) => t.name)).toEqual([
      'alpha__stable',
    ])

    // Subsequent notification should succeed (in-flight map entry was cleaned up)
    alphaClient.emitToolsListChanged()
    await flushMicrotasks()

    expect(onServersChange).toHaveBeenCalledTimes(1)
    expect((await manager.listAvailableTools()).map((t) => t.name)).toEqual([
      'alpha__stable',
      'alpha__recovered',
    ])

    manager.cleanup()
  })

  it('clears availableToolsCache and in-flight refreshes on cleanup', async () => {
    let resolveRefresh: ((value: { tools: McpTool[] }) => void) | undefined
    let attempt = 0
    listToolsImplByServer.set('alpha', () => {
      attempt += 1
      if (attempt === 1) {
        return Promise.resolve({ tools: [createTool('read')] })
      }
      return new Promise((resolve) => {
        resolveRefresh = resolve
      })
    })

    const manager = new McpManager({
      settings: createSettings([createServerConfig('alpha')]),
      registerSettingsListener: () => () => {},
    })

    await manager.initialize()
    expect((await manager.listAvailableTools()).map((t) => t.name)).toEqual([
      'alpha__read',
    ])

    const alphaClient = getClientForServer('alpha')
    alphaClient.emitToolsListChanged()

    manager.cleanup()
    expect(await manager.listAvailableTools()).toEqual([])

    resolveRefresh?.({ tools: [createTool('late')] })
    await flushMicrotasks()
    expect(manager.getServers()).toEqual([])
    expect(await manager.listAvailableTools()).toEqual([])
  })

  it('preserves mobile disabled behavior', async () => {
    ;(Platform as { isDesktop: boolean }).isDesktop = false
    toolsByServer.set('alpha', [createTool('read')])

    const manager = new McpManager({
      settings: createSettings([createServerConfig('alpha')]),
      registerSettingsListener: () => () => {},
    })

    expect(manager.disabled).toBe(true)
    await manager.initialize()
    expect(createdClients).toHaveLength(0)
    expect(await manager.listAvailableTools()).toEqual([])

    manager.cleanup()
  })

  it('matches commit 187e5f1 benchmark scenario: 5 connected servers, 6 unrelated updates, concurrent callers emit 5 total tools/list IPCs', async () => {
    const serverConfigs = Array.from({ length: 5 }, (_, i) => {
      const id = `server-${i + 1}`
      toolsByServer.set(id, [createTool(`tool_${i + 1}`)])
      return createServerConfig(id)
    })

    let currentSettings = createSettings(serverConfigs)
    const manager = new McpManager({
      settings: currentSettings,
      registerSettingsListener: () => () => {},
    })

    await manager.initialize()

    const onServersChange = jest.fn()
    manager.subscribeServersChange(onServersChange)

    // Initial concurrent caller race
    const [toolsA, toolsB] = await Promise.all([
      manager.listAvailableTools(),
      manager.listAvailableTools(),
    ])
    expect(toolsA).toHaveLength(5)
    expect(toolsB).toHaveLength(5)

    // 6 unrelated settings updates (e.g., changing chatModelId / toggling enableTools)
    for (let i = 0; i < 6; i++) {
      currentSettings = {
        ...currentSettings,
        chatModelId: `model-${i}`,
        chatOptions: {
          ...currentSettings.chatOptions,
          enableTools: i % 2 === 0,
        },
        mcp: {
          servers: serverConfigs.map((c) => ({
            ...c,
            parameters: {
              ...c.parameters,
              args: [...(c.parameters.args ?? [])],
            },
            toolOptions: { ...c.toolOptions },
          })),
        },
      }
      await manager.handleSettingsUpdate(currentSettings)
      const available = await manager.listAvailableTools()
      expect(available).toHaveLength(5)
    }

    const totalListToolsCalls = createdClients.reduce(
      (sum, entry) => sum + entry.client.listTools.mock.calls.length,
      0,
    )
    expect(totalListToolsCalls).toBe(5)
    expect(onServersChange).not.toHaveBeenCalled()

    manager.cleanup()
  })
})
