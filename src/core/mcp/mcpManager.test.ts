import { smartComposerSettingsSchema } from '../../settings/schema/setting.types'
import { McpServerStatus } from '../../types/mcp.types'

import { McpManager } from './mcpManager'

const mockConnect = jest.fn()
const mockListTools = jest.fn()
const mockClose = jest.fn()

jest.mock('obsidian', () => ({
  Platform: { isDesktop: true },
}))

jest.mock('./tool-name-utils', () => ({
  validateServerName: jest.fn(),
  getToolName: (serverName: string, toolName: string) =>
    `${serverName}__${toolName}`,
  parseToolName: (name: string) => {
    const [serverName, toolName] = name.split('__')
    return { serverName, toolName }
  },
}))

jest.mock('shell-env', () => ({
  shellEnvSync: () => ({}),
}))

jest.mock('@modelcontextprotocol/sdk/client/index.js', () => ({
  Client: jest.fn().mockImplementation(() => ({
    connect: mockConnect,
    listTools: mockListTools,
    close: mockClose,
  })),
}))

jest.mock('@modelcontextprotocol/sdk/client/stdio.js', () => ({
  StdioClientTransport: jest
    .fn()
    .mockImplementation((params: unknown) => params),
}))

describe('McpManager.retryServer', () => {
  beforeEach(() => {
    mockConnect.mockReset()
    mockListTools.mockReset()
    mockClose.mockReset()
  })

  it('transitions an errored server to Connecting and reconnects even when config is unchanged', async () => {
    const settings = smartComposerSettingsSchema.parse({
      mcp: {
        servers: [
          {
            id: 'github',
            parameters: { command: 'npx', args: ['-y', 'server-github'] },
            enabled: true,
            toolOptions: {},
          },
        ],
      },
    })

    mockConnect.mockRejectedValueOnce(new Error('npx ENOENT'))
    const manager = new McpManager({
      settings,
      registerSettingsListener: () => () => {},
    })

    await manager.initialize()
    expect(manager.getServers()[0]?.status).toBe(McpServerStatus.Error)

    const observedStatuses: McpServerStatus[] = []
    manager.subscribeServersChange((servers) => {
      if (servers[0]) observedStatuses.push(servers[0].status)
    })

    mockConnect.mockResolvedValueOnce(undefined)
    mockListTools.mockResolvedValueOnce({
      tools: [{ name: 'search_issues', inputSchema: { type: 'object' } }],
    })

    await manager.retryServer('github')

    expect(observedStatuses).toEqual([
      McpServerStatus.Connecting,
      McpServerStatus.Connected,
    ])
    expect(manager.getServers()[0]?.status).toBe(McpServerStatus.Connected)
  })
})
