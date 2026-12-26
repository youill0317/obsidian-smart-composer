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

function createToolManagerMocks() {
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
    listAvailableTools: jest.fn(() => vaultTools),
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
  it('returns vault tools even when MCP initialization fails or is unavailable', async () => {
    const { manager, getMcp } = createToolManagerMocks()
    getMcp.mockRejectedValueOnce(new Error('MCP disabled on mobile'))

    const tools = await manager.listAvailableTools()
    expect(tools.map((t) => t.name)).toEqual([
      ...VAULT_READ_ONLY_TOOL_NAMES,
      ...VAULT_WRITE_TOOL_NAMES,
    ])
  })

  it('auto-approves read-only vault tools and gates write vault tools on PendingApproval', async () => {
    const { manager, getMcp } = createToolManagerMocks()

    for (const toolName of VAULT_READ_ONLY_TOOL_NAMES) {
      const response = await manager.prepareCall(
        { id: `req-${toolName}`, name: toolName, arguments: '{}' },
        'conv-1',
      )
      expect(response).toEqual({ status: Status.Running })
    }

    for (const toolName of VAULT_WRITE_TOOL_NAMES) {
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
    } = createToolManagerMocks()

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

  it('does not allow vault write tools to be auto-allowed for a conversation', async () => {
    const { manager, getMcp } = createToolManagerMocks()
    await manager.allowToolForConversation('vault_propose_edit', 'conv-1')
    expect(getMcp).not.toHaveBeenCalled()

    const response = await manager.prepareCall(
      { id: 'req-edit', name: 'vault_propose_edit', arguments: '{}' },
      'conv-1',
    )
    expect(response).toEqual({ status: Status.PendingApproval })
  })
})
