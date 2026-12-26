import { SmartComposerSettings } from '../../settings/schema/setting.types'
import { McpServerConfig, McpServerStatus } from '../../types/mcp.types'

import { McpManager } from './mcpManager'

const mockShellEnv = jest.fn<Promise<Record<string, string>>, []>()
const mockShellEnvSync = jest.fn<Record<string, string>, []>()

jest.mock('shell-env', () => ({
  shellEnv: () => mockShellEnv(),
  shellEnvSync: () => mockShellEnvSync(),
}))

const mockConnect = jest.fn()
const mockListTools = jest.fn()
const mockClose = jest.fn()

jest.mock('@modelcontextprotocol/sdk/client/index.js', () => ({
  Client: jest.fn().mockImplementation(() => ({
    connect: mockConnect,
    listTools: mockListTools,
    close: mockClose,
  })),
}))

const mockStdioClientTransport = jest.fn()

jest.mock('@modelcontextprotocol/sdk/client/stdio.js', () => ({
  StdioClientTransport: jest.fn().mockImplementation((params: unknown) => {
    mockStdioClientTransport(params)
    return { params }
  }),
}))

jest.mock('lodash.isequal', () => ({
  __esModule: true,
  default: (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b),
}))

function createSettings(servers: McpServerConfig[]): SmartComposerSettings {
  return {
    mcp: {
      servers,
    },
  } as SmartComposerSettings
}

function createServerConfig(
  id: string,
  overrides: Partial<McpServerConfig> = {},
): McpServerConfig {
  return {
    id,
    enabled: true,
    parameters: {
      command: 'npx',
      args: ['-y', `@example/${id}`],
    },
    toolOptions: {},
    ...overrides,
  }
}

describe('McpManager', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    mockConnect.mockResolvedValue(undefined)
    mockListTools.mockResolvedValue({ tools: [] })
    mockClose.mockResolvedValue(undefined)
  })

  it('does not invoke shellEnv or shellEnvSync when settings.mcp.servers is empty', async () => {
    const manager = new McpManager({
      settings: createSettings([]),
      registerSettingsListener: () => () => {},
    })

    await manager.initialize()

    expect(mockShellEnv).not.toHaveBeenCalled()
    expect(mockShellEnvSync).not.toHaveBeenCalled()
    expect(manager.getServers()).toEqual([])
    manager.cleanup()
  })

  it('does not invoke shellEnv or shellEnvSync when all configured servers are disabled', async () => {
    const manager = new McpManager({
      settings: createSettings([
        createServerConfig('disabled-a', { enabled: false }),
        createServerConfig('disabled-b', { enabled: false }),
      ]),
      registerSettingsListener: () => () => {},
    })

    await manager.initialize()

    expect(mockShellEnv).not.toHaveBeenCalled()
    expect(mockShellEnvSync).not.toHaveBeenCalled()
    expect(manager.getServers()).toHaveLength(2)
    expect(
      manager
        .getServers()
        .every((s) => s.status === McpServerStatus.Disconnected),
    ).toBe(true)
    manager.cleanup()
  })

  it('invokes async shellEnv once for concurrent enabled servers and merges env with serverParams.env taking precedence', async () => {
    let resolveEnv!: (env: Record<string, string>) => void
    mockShellEnv.mockImplementation(
      () =>
        new Promise<Record<string, string>>((resolve) => {
          resolveEnv = resolve
        }),
    )

    const manager = new McpManager({
      settings: createSettings([
        createServerConfig('server-one', {
          parameters: {
            command: 'node',
            args: ['one.js'],
            env: { SHARED: 'from-server-one', SERVER_ONLY: '1' },
          },
        }),
        createServerConfig('server-two', {
          parameters: {
            command: 'node',
            args: ['two.js'],
          },
        }),
      ]),
      registerSettingsListener: () => () => {},
    })

    const initPromise = manager.initialize()

    // Wait a tick for both connectServer() calls to reach getDefaultEnv()
    await new Promise((resolve) => setImmediate(resolve))
    expect(mockShellEnv).toHaveBeenCalledTimes(1)
    expect(mockShellEnvSync).not.toHaveBeenCalled()

    resolveEnv({
      PATH: '/usr/local/bin:/usr/bin',
      SHARED: 'from-shell',
    })

    await initPromise

    expect(mockShellEnv).toHaveBeenCalledTimes(1)
    expect(mockStdioClientTransport).toHaveBeenCalledTimes(2)
    expect(mockStdioClientTransport).toHaveBeenCalledWith({
      command: 'node',
      args: ['one.js'],
      env: {
        PATH: '/usr/local/bin:/usr/bin',
        SHARED: 'from-server-one',
        SERVER_ONLY: '1',
      },
    })
    expect(mockStdioClientTransport).toHaveBeenCalledWith({
      command: 'node',
      args: ['two.js'],
      env: {
        PATH: '/usr/local/bin:/usr/bin',
        SHARED: 'from-shell',
      },
    })
    expect(
      manager.getServers().every((s) => s.status === McpServerStatus.Connected),
    ).toBe(true)
    manager.cleanup()
  })

  it('lazily resolves shellEnv when enabling a server via handleSettingsUpdate and reuses cached env on reconnect', async () => {
    mockShellEnv.mockResolvedValue({
      PATH: '/opt/homebrew/bin:/usr/bin',
      CUSTOM_VAR: 'shell-value',
    })

    const manager = new McpManager({
      settings: createSettings([]),
      registerSettingsListener: () => () => {},
    })

    await manager.initialize()
    expect(mockShellEnv).not.toHaveBeenCalled()

    // Enable a server later
    await manager.handleSettingsUpdate(
      createSettings([createServerConfig('late-server')]),
    )

    expect(mockShellEnv).toHaveBeenCalledTimes(1)
    expect(mockShellEnvSync).not.toHaveBeenCalled()
    expect(mockStdioClientTransport).toHaveBeenCalledWith(
      expect.objectContaining({
        env: {
          PATH: '/opt/homebrew/bin:/usr/bin',
          CUSTOM_VAR: 'shell-value',
        },
      }),
    )
    expect(manager.getServers()[0].status).toBe(McpServerStatus.Connected)

    // Update parameters to trigger reconnect; cached env should be reused
    await manager.handleSettingsUpdate(
      createSettings([
        createServerConfig('late-server', {
          parameters: {
            command: 'npx',
            args: ['-y', '@example/late-server@2'],
          },
        }),
      ]),
    )

    expect(mockShellEnv).toHaveBeenCalledTimes(1)
    expect(mockStdioClientTransport).toHaveBeenCalledTimes(2)
    manager.cleanup()
  })

  it('clears pending shellEnv promise on rejection so later attempts can retry', async () => {
    mockShellEnv
      .mockRejectedValueOnce(new Error('shell startup failed'))
      .mockResolvedValueOnce({ PATH: '/usr/bin' })

    const manager = new McpManager({
      settings: createSettings([createServerConfig('flaky-server')]),
      registerSettingsListener: () => () => {},
    })

    await manager.initialize()

    expect(mockShellEnv).toHaveBeenCalledTimes(1)
    expect(manager.getServers()[0].status).toBe(McpServerStatus.Error)

    // Retry via settings update (changing args triggers reconnect)
    await manager.handleSettingsUpdate(
      createSettings([
        createServerConfig('flaky-server', {
          parameters: {
            command: 'npx',
            args: ['-y', '@example/flaky-server', '--retry'],
          },
        }),
      ]),
    )

    expect(mockShellEnv).toHaveBeenCalledTimes(2)
    expect(manager.getServers()[0].status).toBe(McpServerStatus.Connected)
    manager.cleanup()
  })

  it('clears cached shell environment on cleanup', async () => {
    mockShellEnv
      .mockResolvedValueOnce({ PATH: '/first' })
      .mockResolvedValueOnce({ PATH: '/second' })

    const manager = new McpManager({
      settings: createSettings([createServerConfig('clean-server')]),
      registerSettingsListener: () => () => {},
    })

    await manager.initialize()
    expect(mockShellEnv).toHaveBeenCalledTimes(1)

    manager.cleanup()

    await manager.initialize()
    expect(mockShellEnv).toHaveBeenCalledTimes(2)
    expect(mockStdioClientTransport).toHaveBeenLastCalledWith(
      expect.objectContaining({
        env: { PATH: '/second' },
      }),
    )
    manager.cleanup()
  })

  it('cancels in-flight initialize() during shellEnv() when external signal aborts without connecting any server', async () => {
    let resolveEnv!: (env: Record<string, string>) => void
    mockShellEnv.mockImplementation(
      () =>
        new Promise<Record<string, string>>((resolve) => {
          resolveEnv = resolve
        }),
    )
    const unsubscribe = jest.fn()

    const manager = new McpManager({
      settings: createSettings([createServerConfig('slow-env-server')]),
      registerSettingsListener: () => unsubscribe,
    })

    const abortController = new AbortController()
    const initPromise = manager.initialize(abortController.signal)

    await new Promise((resolve) => setImmediate(resolve))
    expect(mockShellEnv).toHaveBeenCalledTimes(1)

    abortController.abort()
    await initPromise

    // Resolving shellEnv() after abort must not connect or populate servers
    resolveEnv({ PATH: '/usr/bin' })
    await new Promise((resolve) => setImmediate(resolve))

    expect(unsubscribe).toHaveBeenCalledTimes(1)
    expect(mockStdioClientTransport).not.toHaveBeenCalled()
    expect(mockConnect).not.toHaveBeenCalled()
    expect(manager.getServers()).toEqual([])
  })

  it('closes client and leaves no active connection if aborted while client.connect() is in flight', async () => {
    mockShellEnv.mockResolvedValue({ PATH: '/usr/bin' })
    let resolveConnect!: () => void
    mockConnect.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          resolveConnect = resolve
        }),
    )

    const manager = new McpManager({
      settings: createSettings([createServerConfig('slow-connect-server')]),
      registerSettingsListener: () => () => {},
    })

    const abortController = new AbortController()
    const initPromise = manager.initialize(abortController.signal)

    await new Promise((resolve) => setImmediate(resolve))
    expect(mockConnect).toHaveBeenCalledTimes(1)

    abortController.abort()
    expect(mockClose).toHaveBeenCalledTimes(1)

    resolveConnect()
    await initPromise

    expect(mockListTools).not.toHaveBeenCalled()
    expect(manager.getServers()).toEqual([])
  })

  it('closes client and leaves no active connection if cleanup() runs while client.listTools() is in flight', async () => {
    mockShellEnv.mockResolvedValue({ PATH: '/usr/bin' })
    let resolveListTools!: (result: { tools: never[] }) => void
    mockListTools.mockImplementation(
      () =>
        new Promise<{ tools: never[] }>((resolve) => {
          resolveListTools = resolve
        }),
    )

    const manager = new McpManager({
      settings: createSettings([createServerConfig('slow-tools-server')]),
      registerSettingsListener: () => () => {},
    })

    const initPromise = manager.initialize()

    await new Promise((resolve) => setImmediate(resolve))
    expect(mockListTools).toHaveBeenCalledTimes(1)

    manager.cleanup()
    expect(mockClose).toHaveBeenCalledTimes(1)

    resolveListTools({ tools: [] })
    await initPromise

    expect(manager.getServers()).toEqual([])
  })

  it('closes client and leaves no active connection if cleanup() runs during handleSettingsUpdate()', async () => {
    mockShellEnv.mockResolvedValue({ PATH: '/usr/bin' })
    let resolveConnect!: () => void
    mockConnect.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          resolveConnect = resolve
        }),
    )

    const manager = new McpManager({
      settings: createSettings([]),
      registerSettingsListener: () => () => {},
    })

    await manager.initialize()

    const updatePromise = manager.handleSettingsUpdate(
      createSettings([createServerConfig('late-connect-server')]),
    )

    await new Promise((resolve) => setImmediate(resolve))
    expect(mockConnect).toHaveBeenCalledTimes(1)

    manager.cleanup()
    expect(mockClose).toHaveBeenCalledTimes(1)

    resolveConnect()
    await updatePromise

    expect(mockListTools).not.toHaveBeenCalled()
    expect(manager.getServers()).toEqual([])
  })
})
