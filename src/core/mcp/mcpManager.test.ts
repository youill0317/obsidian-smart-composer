import {
  SmartComposerSettings,
  smartComposerSettingsSchema,
} from '../../settings/schema/setting.types'
import { McpServerConfig, McpServerStatus } from '../../types/mcp.types'
import { ToolCallResponseStatus } from '../../types/tool-call.types'

type Deferred<T> = {
  promise: Promise<T>
  resolve: (value: T | PromiseLike<T>) => void
  reject: (reason?: unknown) => void
}

function createVoidDeferred(): {
  promise: Promise<void>
  resolve: () => void
  reject: (reason?: unknown) => void
} {
  let resolve!: () => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<void>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T | PromiseLike<T>) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

type MockClientInstance = {
  name: string
  transportArgs: unknown
  connect: jest.Mock<Promise<void>, [unknown]>
  listTools: jest.Mock<Promise<{ tools: { name: string }[] }>, []>
  callTool: jest.Mock<
    Promise<unknown>,
    [unknown, unknown, { signal?: AbortSignal }]
  >
  close: jest.Mock<Promise<void>, []>
  closed: boolean
}

let createdClients: MockClientInstance[] = []
let onClientCreated: ((client: MockClientInstance) => void) | null = null
let mockGetShellEnv: jest.Mock<
  Promise<Record<string, string>>,
  [{ timeoutMs?: number; signal?: AbortSignal }?]
> = jest.fn(async () => ({
  PATH: '/usr/bin',
}))

jest.mock('./tool-name-utils', () => ({
  validateServerName: (name: string) => {
    if (!/^[a-zA-Z0-9_-]+$/.test(name) || name.includes('__')) {
      throw new Error(`Invalid MCP server name: ${name}`)
    }
  },
  getToolName: (serverName: string, toolName: string) =>
    `${serverName}__${toolName}`,
  parseToolName: (name: string) => {
    const [serverName, toolName] = name.split('__')
    return { serverName, toolName }
  },
}))

jest.mock('./shellEnv', () => ({
  getShellEnv: (options?: { timeoutMs?: number; signal?: AbortSignal }) =>
    mockGetShellEnv(options),
}))

jest.mock('@modelcontextprotocol/sdk/client/stdio.js', () => ({
  StdioClientTransport: jest.fn().mockImplementation((params: unknown) => ({
    params,
  })),
}))

jest.mock('@modelcontextprotocol/sdk/client/index.js', () => ({
  Client: jest.fn().mockImplementation(({ name }: { name: string }) => {
    const instance: MockClientInstance = {
      name,
      transportArgs: undefined,
      closed: false,
      connect: jest
        .fn()
        .mockImplementation(async (transport: { params?: unknown }) => {
          instance.transportArgs = transport?.params
        }),
      listTools: jest.fn().mockResolvedValue({
        tools: [{ name: 'ping' }],
      }),
      callTool: jest.fn().mockResolvedValue({
        content: [{ type: 'text', text: 'ok' }],
        isError: false,
      }),
      close: jest.fn().mockImplementation(async () => {
        instance.closed = true
      }),
    }
    createdClients.push(instance)
    onClientCreated?.(instance)
    return instance
  }),
}))

import { McpManager } from './mcpManager'

function makeServerConfig(
  id: string,
  args: string[] = ['v1'],
  enabled = true,
): McpServerConfig {
  return {
    id,
    parameters: {
      command: 'node',
      args,
    },
    enabled,
    toolOptions: {},
  }
}

function makeSettings(servers: McpServerConfig[]): SmartComposerSettings {
  return smartComposerSettingsSchema.parse({
    mcp: {
      servers,
    },
  })
}

async function flushMicrotasks(count = 10): Promise<void> {
  for (let i = 0; i < count; i += 1) {
    await Promise.resolve()
  }
}

function getUnclosedClients(): MockClientInstance[] {
  return createdClients.filter((client) => !client.closed)
}

describe('McpManager process leak and lifecycle guards', () => {
  beforeEach(() => {
    createdClients = []
    onClientCreated = null
    mockGetShellEnv = jest.fn(async () => ({ PATH: '/usr/bin' }))
  })

  it('closes late clients and leaves getServers() empty when cleanup() runs during initialize()', async () => {
    const connectA = createVoidDeferred()
    const connectB = createVoidDeferred()
    onClientCreated = (client) => {
      if (client.name === 'serverA') {
        client.connect.mockImplementation(() => connectA.promise)
      } else if (client.name === 'serverB') {
        client.connect.mockImplementation(() => connectB.promise)
      }
    }

    const unsubscribe = jest.fn()
    const manager = new McpManager({
      settings: makeSettings([
        makeServerConfig('serverA'),
        makeServerConfig('serverB'),
      ]),
      registerSettingsListener: () => unsubscribe,
    })

    const subscriber = jest.fn()
    manager.subscribeServersChange(subscriber)

    const initPromise = manager.initialize()
    await flushMicrotasks()

    expect(createdClients).toHaveLength(2)

    // Server A finishes before cleanup while Server B is still connecting
    connectA.resolve()
    await flushMicrotasks()

    // Unload / cleanup while initialize() is still awaiting Server B
    manager.cleanup()
    expect(unsubscribe).toHaveBeenCalledTimes(1)
    expect(manager.getServers()).toEqual([])

    // Now Server B finishes after cleanup
    connectB.resolve()
    await initPromise

    expect(manager.getServers()).toEqual([])
    expect(subscriber).not.toHaveBeenCalled()
    expect(getUnclosedClients()).toEqual([])
    expect(createdClients[0].close).toHaveBeenCalledTimes(1)
    expect(createdClients[1].close).toHaveBeenCalledTimes(1)
  })

  it('aborts getShellEnv() and stops initialize() if cleanup() runs during async env loading', async () => {
    const manager = new McpManager({
      settings: makeSettings([makeServerConfig('serverA')]),
      registerSettingsListener: () => jest.fn(),
    })

    const envDeferred = createDeferred<Record<string, string>>()
    let capturedSignal: AbortSignal | undefined
    mockGetShellEnv.mockImplementation((options) => {
      capturedSignal = options?.signal
      return envDeferred.promise
    })

    const subscriber = jest.fn()
    manager.subscribeServersChange(subscriber)

    const initPromise = manager.initialize()
    await flushMicrotasks()

    expect(mockGetShellEnv).toHaveBeenCalledTimes(1)
    expect(capturedSignal?.aborted).toBe(false)

    manager.cleanup()
    expect(capturedSignal?.aborted).toBe(true)

    envDeferred.resolve({ PATH: '/usr/bin' })
    await initPromise

    expect(createdClients).toHaveLength(0)
    expect(manager.getServers()).toEqual([])
    expect(subscriber).not.toHaveBeenCalled()
  })

  it('closes late client, aborts active tool calls, and clears cache when cleanup() runs during handleSettingsUpdate()', async () => {
    const manager = new McpManager({
      settings: makeSettings([makeServerConfig('existing')]),
      registerSettingsListener: () => jest.fn(),
    })
    await manager.initialize()
    expect(manager.getServers()).toHaveLength(1)

    // Populate availableToolsCache
    const tools = await manager.listAvailableTools()
    expect(tools).toHaveLength(1)

    // Start an in-flight tool call
    const existingClient = createdClients[0]
    let capturedSignal: AbortSignal | undefined
    const toolDeferred = createDeferred<unknown>()
    existingClient.callTool.mockImplementation((_req, _schema, opts) => {
      capturedSignal = opts?.signal
      return toolDeferred.promise
    })
    const toolCallPromise = manager.callTool({
      id: 'call-1',
      name: 'existing__ping',
      args: {},
    })
    await flushMicrotasks()
    expect(capturedSignal?.aborted).toBe(false)

    // Start a settings update adding a slow connecting server
    const pendingConnect = createVoidDeferred()
    onClientCreated = (client) => {
      if (client.name === 'lateServer') {
        client.connect.mockImplementation(() => pendingConnect.promise)
      }
    }
    const updatePromise = manager.handleSettingsUpdate(
      makeSettings([
        makeServerConfig('existing'),
        makeServerConfig('lateServer'),
      ]),
    )
    await flushMicrotasks()

    // Cleanup while lateServer is still connecting and call-1 is active
    manager.cleanup()
    expect(capturedSignal?.aborted).toBe(true)
    expect(manager.getServers()).toEqual([])

    toolDeferred.reject(new Error('aborted'))
    const toolResult = await toolCallPromise
    expect(toolResult).toEqual({ status: ToolCallResponseStatus.Aborted })

    // Late server resolves after cleanup
    pendingConnect.resolve()
    await updatePromise

    expect(manager.getServers()).toEqual([])
    expect(await manager.listAvailableTools()).toEqual([])
    expect(getUnclosedClients()).toEqual([])
  })

  it('keeps newest configuration active and closes superseded client on overlapping handleSettingsUpdate() calls', async () => {
    const manager = new McpManager({
      settings: makeSettings([]),
      registerSettingsListener: () => jest.fn(),
    })
    await manager.initialize()

    const connectV1 = createVoidDeferred()
    const connectV2 = createVoidDeferred()
    let callIndex = 0
    onClientCreated = (client) => {
      callIndex += 1
      if (callIndex === 1) {
        client.connect.mockImplementation(() => connectV1.promise)
      } else if (callIndex === 2) {
        client.connect.mockImplementation(() => connectV2.promise)
      }
    }

    const update1 = manager.handleSettingsUpdate(
      makeSettings([makeServerConfig('srv', ['--v1'])]),
    )
    await flushMicrotasks()

    const update2 = manager.handleSettingsUpdate(
      makeSettings([makeServerConfig('srv', ['--v2'])]),
    )
    await flushMicrotasks()

    expect(createdClients).toHaveLength(2)

    // Newer v2 finishes first
    connectV2.resolve()
    await update2

    const serversAfterV2 = manager.getServers()
    expect(serversAfterV2).toHaveLength(1)
    expect(serversAfterV2[0].status).toBe(McpServerStatus.Connected)
    expect(serversAfterV2[0].config.parameters.args).toEqual(['--v2'])

    // Older v1 finishes later and must NOT overwrite v2
    connectV1.resolve()
    await update1

    const serversAfterV1 = manager.getServers()
    expect(serversAfterV1).toHaveLength(1)
    expect(serversAfterV1[0].status).toBe(McpServerStatus.Connected)
    expect(serversAfterV1[0].config.parameters.args).toEqual(['--v2'])
    if (serversAfterV1[0].status === McpServerStatus.Connected) {
      expect(serversAfterV1[0].client).toBe(createdClients[1])
    }

    // Superseded v1 client must be closed; only active v2 client remains open
    expect(createdClients[0].close).toHaveBeenCalledTimes(1)
    expect(createdClients[0].closed).toBe(true)
    expect(createdClients[1].closed).toBe(false)

    manager.cleanup()
    expect(getUnclosedClients()).toEqual([])
  })

  it('closes client and omits server when removed while in McpServerStatus.Connecting', async () => {
    const manager = new McpManager({
      settings: makeSettings([]),
      registerSettingsListener: () => jest.fn(),
    })
    await manager.initialize()

    const pendingConnect = createVoidDeferred()
    onClientCreated = (client) => {
      client.connect.mockImplementation(() => pendingConnect.promise)
    }

    const addPromise = manager.handleSettingsUpdate(
      makeSettings([makeServerConfig('ephemeral')]),
    )
    await flushMicrotasks()

    expect(manager.getServers()).toHaveLength(1)
    expect(manager.getServers()[0].status).toBe(McpServerStatus.Connecting)

    // Remove server while still Connecting
    await manager.handleSettingsUpdate(makeSettings([]))
    expect(manager.getServers()).toEqual([])

    // Original connection now resolves
    pendingConnect.resolve()
    await addPromise

    expect(manager.getServers()).toEqual([])
    expect(getUnclosedClients()).toEqual([])
    expect(createdClients).toHaveLength(1)
    expect(createdClients[0].close).toHaveBeenCalledTimes(1)
  })

  it('closes client once and returns McpServerStatus.Error when client.listTools() rejects', async () => {
    onClientCreated = (client) => {
      client.listTools.mockRejectedValue(new Error('listTools timeout'))
    }

    const manager = new McpManager({
      settings: makeSettings([makeServerConfig('broken')]),
      registerSettingsListener: () => jest.fn(),
    })

    await manager.initialize()

    const servers = manager.getServers()
    expect(servers).toHaveLength(1)
    expect(servers[0].status).toBe(McpServerStatus.Error)
    if (servers[0].status === McpServerStatus.Error) {
      expect(servers[0].error.message).toContain('listTools timeout')
    }
    expect(createdClients).toHaveLength(1)
    expect(createdClients[0].close).toHaveBeenCalledTimes(1)
    expect(getUnclosedClients()).toEqual([])
  })

  it('closes client on partial client.connect() failure and ignores secondary close() errors', async () => {
    onClientCreated = (client) => {
      client.connect.mockRejectedValue(new Error('handshake failed'))
      client.close.mockImplementation(async () => {
        client.closed = true
        throw new Error('secondary close error')
      })
    }

    const manager = new McpManager({
      settings: makeSettings([makeServerConfig('partialFail')]),
      registerSettingsListener: () => jest.fn(),
    })

    await manager.initialize()

    const servers = manager.getServers()
    expect(servers).toHaveLength(1)
    expect(servers[0].status).toBe(McpServerStatus.Error)
    if (servers[0].status === McpServerStatus.Error) {
      expect(servers[0].error.message).toContain('handshake failed')
      expect(servers[0].error.message).not.toContain('secondary close error')
    }
    expect(createdClients).toHaveLength(1)
    expect(createdClients[0].close).toHaveBeenCalledTimes(1)
    expect(getUnclosedClients()).toEqual([])
  })

  it('does not double-connect an already Connecting server when another server is added', async () => {
    const manager = new McpManager({
      settings: makeSettings([]),
      registerSettingsListener: () => jest.fn(),
    })
    await manager.initialize()

    const connectA = createVoidDeferred()
    onClientCreated = (client) => {
      if (client.name === 'serverA') {
        client.connect.mockImplementation(() => connectA.promise)
      }
    }

    const update1 = manager.handleSettingsUpdate(
      makeSettings([makeServerConfig('serverA')]),
    )
    await flushMicrotasks()

    const update2 = manager.handleSettingsUpdate(
      makeSettings([makeServerConfig('serverA'), makeServerConfig('serverB')]),
    )
    await update2

    // serverA should only have been created once, serverB once
    expect(createdClients.filter((c) => c.name === 'serverA')).toHaveLength(1)
    expect(createdClients.filter((c) => c.name === 'serverB')).toHaveLength(1)

    connectA.resolve()
    await update1

    expect(manager.getServers()).toHaveLength(2)
    expect(
      manager.getServers().every((s) => s.status === McpServerStatus.Connected),
    ).toBe(true)

    manager.cleanup()
    expect(getUnclosedClients()).toEqual([])
  })
})
