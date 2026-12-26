import { McpTool } from '../../types/mcp.types'
import { ToolCallResponseStatus as Status } from '../../types/tool-call.types'
import {
  VAULT_READ_ONLY_TOOL_NAMES,
  VAULT_WRITE_TOOL_NAMES,
} from '../../types/vault-tools.types'
import { CliManager } from '../cli/cliManager'
import { McpManager } from '../mcp/mcpManager'

import { ToolManager } from './toolManager'
import { VaultToolManager } from './vaultToolManager'

function createToolManagerMocks(options?: { vaultEnabled?: boolean }) {
  const vaultEnabled = options?.vaultEnabled ?? true
  const vaultTools: McpTool[] = [
    ...VAULT_READ_ONLY_TOOL_NAMES,
    ...VAULT_WRITE_TOOL_NAMES,
  ].map((name) => ({
    name,
    description: name,
    inputSchema: { type: 'object', properties: {} },
  }))

  const cliExecute = jest.fn()
  const cliAbortToolCall = jest.fn(() => false)
  const cli = {
    listAvailableTools: jest.fn(() => []),
    prepare: jest.fn(),
    execute: cliExecute,
    abortToolCall: cliAbortToolCall,
  } as unknown as CliManager

  const mcp = {
    listAvailableTools: jest.fn().mockResolvedValue([]),
    isToolExecutionAllowed: jest.fn(() => false),
    callTool: jest.fn(),
    abortToolCall: jest.fn(),
    allowToolForConversation: jest.fn(),
  } as unknown as McpManager

  const vaultCallTool = jest.fn().mockResolvedValue({
    status: Status.Success,
    data: { type: 'text', text: '{}' },
  })
  const vaultAbortToolCall = jest.fn(() => false)
  const vault = {
    isEnabled: jest.fn(() => vaultEnabled),
    listAvailableTools: jest.fn(() => (vaultEnabled ? vaultTools : [])),
    callTool: vaultCallTool,
    abortToolCall: vaultAbortToolCall,
  } as unknown as VaultToolManager

  const getMcp = jest.fn().mockResolvedValue(mcp)
  const manager = new ToolManager(cli, getMcp, vault)

  return {
    manager,
    cli,
    cliExecute,
    cliAbortToolCall,
    mcp,
    vault,
    vaultCallTool,
    vaultAbortToolCall,
    getMcp,
  }
}

describe('ToolManager built-in vault tool routing', () => {
  it('does not advertise vault tools and rejects vault prepareCall when disabled', async () => {
    const { manager, getMcp } = createToolManagerMocks({ vaultEnabled: false })

    const tools = await manager.listAvailableTools()
    expect(tools).toEqual([])

    const response = await manager.prepareCall(
      { id: 'req-read', name: 'vault_read_note', arguments: '{}' },
      'conv-1',
    )
    expect(response.status).toBe(Status.Error)
    if (response.status === Status.Error) {
      expect(response.error).toContain('disabled')
    }
    expect(getMcp).toHaveBeenCalledTimes(1)
  })

  it('returns vault tools when enabled even when MCP initialization fails or is unavailable', async () => {
    const { manager, getMcp } = createToolManagerMocks({ vaultEnabled: true })
    getMcp.mockRejectedValueOnce(new Error('MCP disabled on mobile'))

    const tools = await manager.listAvailableTools()
    expect(tools.map((t) => t.name)).toEqual([
      ...VAULT_READ_ONLY_TOOL_NAMES,
      ...VAULT_WRITE_TOOL_NAMES,
    ])
  })

  it('requires PendingApproval for both read-only and write vault tools', async () => {
    const { manager, getMcp } = createToolManagerMocks({ vaultEnabled: true })

    for (const toolName of [
      ...VAULT_READ_ONLY_TOOL_NAMES,
      ...VAULT_WRITE_TOOL_NAMES,
    ]) {
      const response = await manager.prepareCall(
        { id: `req-${toolName}`, name: toolName, arguments: '{}' },
        'conv-1',
      )
      expect(response).toEqual({ status: Status.PendingApproval })
    }

    expect(getMcp).not.toHaveBeenCalled()
  })

  it('routes vault tool execution and abort to VaultToolManager without calling MCP or CLI', async () => {
    const {
      manager,
      vaultCallTool,
      vaultAbortToolCall,
      cliExecute,
      cliAbortToolCall,
      getMcp,
    } = createToolManagerMocks({ vaultEnabled: true })

    const result = await manager.callTool({
      name: 'vault_read_note',
      args: JSON.stringify({ path: 'Notes/Test.md' }),
      id: 'exec-1',
    })
    expect(result.status).toBe(Status.Success)
    expect(vaultCallTool).toHaveBeenCalledWith({
      name: 'vault_read_note',
      args: JSON.stringify({ path: 'Notes/Test.md' }),
      id: 'exec-1',
      signal: undefined,
    })
    expect(cliExecute).not.toHaveBeenCalled()
    expect(getMcp).not.toHaveBeenCalled()

    vaultAbortToolCall.mockReturnValueOnce(true)
    await manager.abortToolCall('exec-1')
    expect(vaultAbortToolCall).toHaveBeenCalledWith('exec-1')
    expect(cliAbortToolCall).not.toHaveBeenCalled()
  })

  it('does not allow vault read or write tools to be auto-allowed for a conversation', async () => {
    const { manager, getMcp } = createToolManagerMocks({ vaultEnabled: true })
    await manager.allowToolForConversation('vault_read_note', 'conv-1')
    await manager.allowToolForConversation('vault_propose_edit', 'conv-1')
    expect(getMcp).not.toHaveBeenCalled()

    for (const toolName of ['vault_read_note', 'vault_propose_edit']) {
      const response = await manager.prepareCall(
        { id: `req-${toolName}`, name: toolName, arguments: '{}' },
        'conv-1',
      )
      expect(response).toEqual({ status: Status.PendingApproval })
    }
  })
})
