import { RequestUrlResponse } from 'obsidian'

import { smartComposerSettingsSchema } from '../../settings/schema/setting.types'
import { McpTool } from '../../types/mcp.types'
import { ToolCallResponseStatus } from '../../types/tool-call.types'
import { WEB_SEARCH_TOOL_NAME } from '../../types/web-search.types'
import { CliManager } from '../cli/cliManager'
import { McpManager } from '../mcp/mcpManager'

import { ToolManager } from './toolManager'
import { WebSearchTool } from './webSearchTool'

function makeMcpTool(name: string): McpTool {
  return {
    name,
    description: `Tool ${name}`,
    inputSchema: { type: 'object', properties: {} },
  }
}

describe('ToolManager web_search routing', () => {
  const createSettings = (apiKey = 'tvly-test-key-12345') => {
    const base = smartComposerSettingsSchema.parse({})
    return {
      ...base,
      webSearch: {
        ...base.webSearch,
        provider: 'tavily' as const,
        apiKey,
      },
    }
  }

  it('offers web_search on mobile even when CLI and MCP are disabled or unavailable', async () => {
    const cli = {
      listAvailableTools: jest.fn(() => []),
      abortToolCall: jest.fn(() => false),
    } as unknown as CliManager
    const getMcp = jest
      .fn<Promise<McpManager>, []>()
      .mockRejectedValue(new Error('MCP disabled on mobile'))

    const webSearch = new WebSearchTool(() => createSettings())
    const manager = new ToolManager(cli, getMcp, webSearch)

    const tools = await manager.listAvailableTools({
      includeGeneralTools: true,
      includeWebSearch: true,
    })

    expect(tools.map((t) => t.name)).toEqual([WEB_SEARCH_TOOL_NAME])
  })

  it('offers only web_search without touching MCP/CLI when includeGeneralTools is false', async () => {
    const cliListAvailableTools = jest.fn(() => [makeMcpTool('cli')])
    const cli = {
      listAvailableTools: cliListAvailableTools,
      abortToolCall: jest.fn(() => false),
    } as unknown as CliManager
    const getMcp = jest.fn<Promise<McpManager>, []>()

    const webSearch = new WebSearchTool(() => createSettings())
    const manager = new ToolManager(cli, getMcp, webSearch)

    const tools = await manager.listAvailableTools({
      includeGeneralTools: false,
      includeWebSearch: true,
    })

    expect(tools.map((t) => t.name)).toEqual([WEB_SEARCH_TOOL_NAME])
    expect(cliListAvailableTools).not.toHaveBeenCalled()
    expect(getMcp).not.toHaveBeenCalled()
  })

  it('omits web_search when includeWebSearch is false', async () => {
    const cli = {
      listAvailableTools: jest.fn(() => []),
    } as unknown as CliManager
    const mcp = {
      listAvailableTools: jest
        .fn()
        .mockResolvedValue([makeMcpTool('srv__read')]),
    } as unknown as McpManager
    const webSearch = new WebSearchTool(() => createSettings())
    const manager = new ToolManager(cli, async () => mcp, webSearch)

    const tools = await manager.listAvailableTools({
      includeGeneralTools: true,
      includeWebSearch: false,
    })

    expect(tools.map((t) => t.name)).toEqual(['srv__read'])
  })

  it('auto-approves web_search in prepareCall when enableWebSearch is true and errors when unconfigured', async () => {
    const cli = {} as CliManager
    const getMcp = jest.fn<Promise<McpManager>, []>()

    const configuredManager = new ToolManager(
      cli,
      getMcp,
      new WebSearchTool(() => createSettings('tvly-key-1234')),
    )
    await expect(
      configuredManager.prepareCall(
        { id: '1', name: WEB_SEARCH_TOOL_NAME, arguments: '{"query":"hi"}' },
        'conv-1',
        { enableWebSearch: true },
      ),
    ).resolves.toEqual({ status: ToolCallResponseStatus.Running })

    await expect(
      configuredManager.prepareCall(
        { id: '2', name: WEB_SEARCH_TOOL_NAME, arguments: '{"query":"hi"}' },
        'conv-1',
        { enableWebSearch: false },
      ),
    ).resolves.toEqual({ status: ToolCallResponseStatus.PendingApproval })

    const unconfiguredManager = new ToolManager(
      cli,
      getMcp,
      new WebSearchTool(() => createSettings('')),
    )
    const res = await unconfiguredManager.prepareCall(
      { id: '3', name: WEB_SEARCH_TOOL_NAME, arguments: '{"query":"hi"}' },
      'conv-1',
      { enableWebSearch: true },
    )
    expect(res.status).toBe(ToolCallResponseStatus.Error)
    expect(getMcp).not.toHaveBeenCalled()
  })

  it('routes callTool and abortToolCall to WebSearchTool and respects AbortSignal', async () => {
    const cli = {
      abortToolCall: jest.fn(() => false),
    } as unknown as CliManager
    const getMcp = jest.fn<Promise<McpManager>, []>()

    const httpClient = jest.fn(async () => {
      const text = JSON.stringify({
        results: [
          { title: 'Result', url: 'https://example.com', content: 'Hi' },
        ],
      })
      return {
        status: 200,
        headers: {},
        arrayBuffer: new ArrayBuffer(0),
        text,
        get json() {
          return JSON.parse(text) as unknown
        },
      } satisfies RequestUrlResponse
    })

    const webSearch = new WebSearchTool(() => createSettings(), { httpClient })
    const manager = new ToolManager(cli, getMcp, webSearch)

    const abortedController = new AbortController()
    abortedController.abort()
    await expect(
      manager.callTool({
        id: 'aborted-1',
        name: WEB_SEARCH_TOOL_NAME,
        args: JSON.stringify({ query: 'hello' }),
        signal: abortedController.signal,
      }),
    ).resolves.toEqual({ status: ToolCallResponseStatus.Aborted })
    expect(httpClient).not.toHaveBeenCalled()

    const success = await manager.callTool({
      id: 'ok-1',
      name: WEB_SEARCH_TOOL_NAME,
      args: JSON.stringify({ query: 'hello' }),
    })
    expect(success.status).toBe(ToolCallResponseStatus.Success)
    expect(httpClient).toHaveBeenCalledTimes(1)
    expect(getMcp).not.toHaveBeenCalled()
  })
})
