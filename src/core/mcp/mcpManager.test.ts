import { Platform } from 'obsidian'

import { smartComposerSettingsSchema } from '../../settings/schema/setting.types'
import { McpServerConfig, McpServerStatus } from '../../types/mcp.types'
import { ToolCallResponseStatus } from '../../types/tool-call.types'

import { McpManager } from './mcpManager'

const mockShellEnvSync = jest.fn(() => ({ PATH: '/usr/local/bin' }))
const mockStdioTransport = jest.fn()
const mockStreamableHttpTransport = jest.fn()
const mockSseTransport = jest.fn()
const mockClientConnect = jest.fn<Promise<void>, unknown[]>()
const mockClientListTools = jest.fn<Promise<{ tools: unknown[] }>, unknown[]>()
const mockClientCallTool = jest.fn<Promise<unknown>, unknown[]>()
const mockClientClose = jest.fn<Promise<void>, unknown[]>()

jest.mock('shell-env', () => ({
  shellEnvSync: () => mockShellEnvSync(),
}))

jest.mock('@modelcontextprotocol/sdk/client/index.js', () => ({
  Client: jest.fn().mockImplementation(() => ({
    connect: (...args: unknown[]) => mockClientConnect(...args),
    listTools: (...args: unknown[]) => mockClientListTools(...args),
    callTool: (...args: unknown[]) => mockClientCallTool(...args),
    close: (...args: unknown[]) => mockClientClose(...args),
  })),
}))

jest.mock('@modelcontextprotocol/sdk/client/stdio.js', () => ({
  StdioClientTransport: jest.fn().mockImplementation((params: unknown) => {
    mockStdioTransport(params)
    return { kind: 'stdio', params }
  }),
}))

jest.mock('@modelcontextprotocol/sdk/client/streamableHttp.js', () => ({
  StreamableHTTPClientTransport: jest
    .fn()
    .mockImplementation((url: URL, opts?: unknown) => {
      mockStreamableHttpTransport(url, opts)
      return { kind: 'streamable-http', url, opts }
    }),
}))

jest.mock('@modelcontextprotocol/sdk/client/sse.js', () => ({
  SSEClientTransport: jest
    .fn()
    .mockImplementation((url: URL, opts?: unknown) => {
      mockSseTransport(url, opts)
      return { kind: 'sse', url, opts }
    }),
}))

function createSettings(servers: McpServerConfig[]) {
  const base = smartComposerSettingsSchema.parse({})
  return {
    ...base,
    mcp: {
      servers,
    },
  }
}

describe('McpManager', () => {
  const originalIsDesktop = Platform.isDesktop
  const originalIsMobile = Platform.isMobile

  beforeEach(() => {
    jest.clearAllMocks()
    Platform.isDesktop = true
    Platform.isMobile = false
    mockClientConnect.mockResolvedValue(undefined)
    mockClientListTools.mockResolvedValue({
      tools: [
        {
          name: 'search',
          description: 'Search items',
          inputSchema: { type: 'object', properties: {} },
        },
      ],
    })
    mockClientCallTool.mockResolvedValue({
      content: [{ type: 'text', text: 'ok' }],
      isError: false,
    })
    mockClientClose.mockResolvedValue(undefined)
  })

  afterAll(() => {
    Platform.isDesktop = originalIsDesktop
    Platform.isMobile = originalIsMobile
  })

  it('connects stdio, streamable-http, and sse servers on desktop', async () => {
    const settings = createSettings([
      {
        id: 'local-stdio',
        enabled: true,
        parameters: {
          command: 'npx',
          args: ['-y', '@example/mcp'],
          env: { API_TOKEN: 'local-token' },
        },
        toolOptions: {},
      },
      {
        id: 'remote-http',
        enabled: true,
        parameters: {
          transport: 'streamable-http',
          url: 'https://mcp.example.com/mcp',
          headers: { Authorization: 'Bearer http-token' },
        },
        toolOptions: {},
      },
      {
        id: 'remote-sse',
        enabled: true,
        parameters: {
          transport: 'sse',
          url: 'https://mcp.example.com/sse',
          headers: { 'X-API-Key': 'sse-token' },
        },
        toolOptions: {},
      },
    ])

    const manager = new McpManager({
      settings,
      registerSettingsListener: () => () => {},
    })

    await manager.initialize()

    expect(mockShellEnvSync).toHaveBeenCalledTimes(1)
    expect(mockStdioTransport).toHaveBeenCalledWith({
      command: 'npx',
      args: ['-y', '@example/mcp'],
      env: {
        PATH: '/usr/local/bin',
        API_TOKEN: 'local-token',
      },
    })
    expect(mockStreamableHttpTransport).toHaveBeenCalledWith(
      new URL('https://mcp.example.com/mcp'),
      {
        requestInit: {
          headers: { Authorization: 'Bearer http-token' },
        },
      },
    )
    expect(mockSseTransport).toHaveBeenCalledWith(
      new URL('https://mcp.example.com/sse'),
      {
        requestInit: {
          headers: { 'X-API-Key': 'sse-token' },
        },
      },
    )

    const servers = manager.getServers()
    expect(servers).toHaveLength(3)
    expect(servers.every((s) => s.status === McpServerStatus.Connected)).toBe(
      true,
    )

    const tools = await manager.listAvailableTools()
    expect(tools.map((t) => t.name)).toEqual([
      'local-stdio__search',
      'remote-http__search',
      'remote-sse__search',
    ])

    manager.cleanup()
  })

  it('connects remote servers on mobile while marking enabled stdio servers as desktop-only errors', async () => {
    Platform.isDesktop = false
    Platform.isMobile = true

    const settings = createSettings([
      {
        id: 'local-enabled',
        enabled: true,
        parameters: {
          command: 'npx',
          args: ['-y', '@example/mcp'],
        },
        toolOptions: {},
      },
      {
        id: 'local-disabled',
        enabled: false,
        parameters: {
          command: 'npx',
        },
        toolOptions: {},
      },
      {
        id: 'zapier-remote',
        enabled: true,
        parameters: {
          transport: 'streamable-http',
          url: 'https://mcp.zapier.com/api/mcp/s/abc/mcp',
          headers: { Authorization: 'Bearer mobile-token' },
        },
        toolOptions: {},
      },
      {
        id: 'nas-sse',
        enabled: true,
        parameters: {
          transport: 'sse',
          url: 'https://nas.example.com/sse',
        },
        toolOptions: {},
      },
    ])

    const manager = new McpManager({
      settings,
      registerSettingsListener: () => () => {},
    })

    await manager.initialize()

    expect(mockShellEnvSync).not.toHaveBeenCalled()
    expect(mockStdioTransport).not.toHaveBeenCalled()
    expect(mockStreamableHttpTransport).toHaveBeenCalledWith(
      new URL('https://mcp.zapier.com/api/mcp/s/abc/mcp'),
      {
        requestInit: {
          headers: { Authorization: 'Bearer mobile-token' },
        },
      },
    )
    expect(mockSseTransport).toHaveBeenCalledWith(
      new URL('https://nas.example.com/sse'),
      undefined,
    )

    const servers = manager.getServers()
    const localEnabled = servers.find((s) => s.name === 'local-enabled')
    const localDisabled = servers.find((s) => s.name === 'local-disabled')
    const zapier = servers.find((s) => s.name === 'zapier-remote')
    const nas = servers.find((s) => s.name === 'nas-sse')

    expect(localEnabled?.status).toBe(McpServerStatus.Error)
    if (localEnabled?.status === McpServerStatus.Error) {
      expect(localEnabled.error.message).toMatch(/desktop/i)
    }
    expect(localDisabled?.status).toBe(McpServerStatus.Disconnected)
    expect(zapier?.status).toBe(McpServerStatus.Connected)
    expect(nas?.status).toBe(McpServerStatus.Connected)

    const tools = await manager.listAvailableTools()
    expect(tools.map((t) => t.name)).toEqual([
      'zapier-remote__search',
      'nas-sse__search',
    ])

    const callResult = await manager.callTool({
      name: 'zapier-remote__search',
      args: '{"q":"notes"}',
    })
    expect(callResult).toEqual({
      status: ToolCallResponseStatus.Success,
      data: { type: 'text', text: 'ok' },
    })

    manager.cleanup()
  })

  it('reports an error instead of connecting unauthenticated when remote headers fail to load from Keychain', async () => {
    Platform.isDesktop = false
    Platform.isMobile = true

    const settings = createSettings([
      {
        id: 'unresolved-remote',
        enabled: true,
        credentialsSecretId: 'smart-composer-mcp-unresolved-remote',
        parameters: {
          transport: 'streamable-http',
          url: 'https://mcp.example.com/mcp',
        },
        toolOptions: {},
      },
    ])

    const manager = new McpManager({
      settings,
      registerSettingsListener: () => () => {},
    })

    await manager.initialize()

    expect(mockStreamableHttpTransport).not.toHaveBeenCalled()
    const [server] = manager.getServers()
    expect(server?.status).toBe(McpServerStatus.Error)
    if (server?.status === McpServerStatus.Error) {
      expect(server.error.message).toMatch(/Keychain/i)
    }

    manager.cleanup()
  })
})
