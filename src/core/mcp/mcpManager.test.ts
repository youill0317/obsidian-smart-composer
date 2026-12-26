import { execFileSync } from 'child_process'
import * as fs from 'fs'
import * as path from 'path'

import type { Transport } from '@modelcontextprotocol/sdk/shared/transport'
import type { JSONRPCMessage } from '@modelcontextprotocol/sdk/types'
import { CfWorkerJsonSchemaValidator } from '@modelcontextprotocol/sdk/validation/cfworker-provider.js'

import { smartComposerSettingsSchema } from '../../settings/schema/setting.types'
import { McpServerStatus } from '../../types/mcp.types'

import { McpManager, mcpJsonSchemaValidator } from './mcpManager'

jest.mock('./tool-name-utils', () => ({
  getToolName: jest.fn(
    (serverName: string, toolName: string) => `${serverName}__${toolName}`,
  ),
  parseToolName: jest.fn((name: string) => {
    const [serverName, toolName] = name.split('__')
    return { serverName, toolName }
  }),
  validateServerName: jest.fn(),
}))

const mockClientConstructor = jest.fn()
const mockClientConnect = jest.fn()
const mockClientListTools = jest.fn()
const mockClientClose = jest.fn()

jest.mock('@modelcontextprotocol/sdk/client/index.js', () => {
  const actual = jest.requireActual<
    typeof import('@modelcontextprotocol/sdk/client/index.js')
  >('@modelcontextprotocol/sdk/client/index.js')

  class MockClient {
    constructor(...args: ConstructorParameters<typeof actual.Client>) {
      mockClientConstructor(...args)
    }

    connect = mockClientConnect
    listTools = mockClientListTools
    close = mockClientClose
  }

  return {
    ...actual,
    Client: MockClient,
  }
})

jest.mock('@modelcontextprotocol/sdk/client/stdio.js', () => ({
  StdioClientTransport: jest.fn().mockImplementation((params) => ({ params })),
}))

jest.mock('shell-env', () => ({
  shellEnvSync: jest.fn(() => ({ PATH: '/usr/bin' })),
}))

type MockRpcRequest = {
  jsonrpc: '2.0'
  id?: string | number
  method: string
  params?: Record<string, unknown>
}

function createInMemoryTransport(
  handler: (request: MockRpcRequest) => Record<string, unknown>,
): Transport {
  const transport: Transport = {
    start: async () => {},
    close: async () => {
      transport.onclose?.()
    },
    send: async (message: JSONRPCMessage) => {
      if ('id' in message && 'method' in message) {
        const result = handler(message as MockRpcRequest)
        queueMicrotask(() => {
          transport.onmessage?.({
            jsonrpc: '2.0',
            id: message.id,
            result,
          })
        })
      }
    },
  }
  return transport
}

describe('mcpJsonSchemaValidator', () => {
  it('validates conforming payloads and rejects schema violations', () => {
    expect(mcpJsonSchemaValidator).toBeInstanceOf(CfWorkerJsonSchemaValidator)

    const validator = mcpJsonSchemaValidator.getValidator<{
      count: number
    }>({
      type: 'object',
      properties: { count: { type: 'number' } },
      required: ['count'],
      additionalProperties: false,
    })

    const validPayload = { count: 42 }
    expect(validator(validPayload)).toEqual({
      valid: true,
      data: validPayload,
      errorMessage: undefined,
    })

    const wrongTypeResult = validator({ count: 'not-a-number' })
    expect(wrongTypeResult.valid).toBe(false)
    expect(wrongTypeResult.data).toBeUndefined()
    expect(wrongTypeResult.errorMessage).toBeTruthy()

    const missingRequiredResult = validator({})
    expect(missingRequiredResult.valid).toBe(false)
    expect(missingRequiredResult.data).toBeUndefined()
    expect(missingRequiredResult.errorMessage).toBeTruthy()
  })

  it('enforces outputSchema validation in MCP Client while allowing valid plain and structured tool calls', async () => {
    const { Client } = jest.requireActual<
      typeof import('@modelcontextprotocol/sdk/client/index.js')
    >('@modelcontextprotocol/sdk/client/index.js')

    const client = new Client(
      { name: 'test-client', version: '1.0.0' },
      { jsonSchemaValidator: mcpJsonSchemaValidator },
    )

    const transport = createInMemoryTransport((request) => {
      if (request.method === 'initialize') {
        return {
          protocolVersion: '2025-03-26',
          capabilities: { tools: {} },
          serverInfo: { name: 'test-server', version: '1.0.0' },
        }
      }
      if (request.method === 'tools/list') {
        return {
          tools: [
            {
              name: 'plain_tool',
              description: 'Tool without outputSchema',
              inputSchema: { type: 'object', properties: {} },
            },
            {
              name: 'structured_tool',
              description: 'Tool with outputSchema',
              inputSchema: { type: 'object', properties: {} },
              outputSchema: {
                type: 'object',
                properties: {
                  answer: { type: 'string' },
                },
                required: ['answer'],
              },
            },
          ],
        }
      }
      if (request.method === 'tools/call') {
        const toolName = request.params?.name
        if (toolName === 'plain_tool') {
          return {
            content: [{ type: 'text', text: 'plain output' }],
          }
        }
        if (toolName === 'structured_tool') {
          const mode = (request.params?.arguments as { mode?: string })?.mode
          if (mode === 'omit') {
            return {
              content: [{ type: 'text', text: 'missing structured output' }],
            }
          }
          if (mode === 'invalid-type') {
            return {
              content: [{ type: 'text', text: 'invalid structured output' }],
              structuredContent: { answer: 123 },
            }
          }
          if (mode === 'missing-required') {
            return {
              content: [{ type: 'text', text: 'incomplete structured output' }],
              structuredContent: {},
            }
          }
          return {
            content: [{ type: 'text', text: 'structured output' }],
            structuredContent: { answer: 'ok' },
          }
        }
      }
      throw new Error(`Unexpected method: ${request.method}`)
    })

    await client.connect(transport)

    const listed = await client.listTools()
    expect(listed.tools.map((t) => t.name)).toEqual([
      'plain_tool',
      'structured_tool',
    ])

    const plainResult = await client.callTool({
      name: 'plain_tool',
      arguments: {},
    })
    expect(plainResult.content).toEqual([
      { type: 'text', text: 'plain output' },
    ])

    const structuredResult = await client.callTool({
      name: 'structured_tool',
      arguments: {},
    })
    expect(structuredResult.content).toEqual([
      { type: 'text', text: 'structured output' },
    ])
    expect(structuredResult.structuredContent).toEqual({ answer: 'ok' })

    // Invalid structuredContent must be rejected by the outputSchema validator
    await expect(
      client.callTool({
        name: 'structured_tool',
        arguments: { mode: 'invalid-type' },
      }),
    ).rejects.toThrow(
      /Structured content does not match the tool's output schema/,
    )

    await expect(
      client.callTool({
        name: 'structured_tool',
        arguments: { mode: 'missing-required' },
      }),
    ).rejects.toThrow(
      /Structured content does not match the tool's output schema/,
    )

    // SDK still enforces structuredContent presence when outputSchema is declared
    await expect(
      client.callTool({
        name: 'structured_tool',
        arguments: { mode: 'omit' },
      }),
    ).rejects.toThrow(/did not return structured content/)

    await client.close()
  })
})

describe('McpManager', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    mockClientConnect.mockResolvedValue(undefined)
    mockClientListTools.mockResolvedValue({ tools: [] })
    mockClientClose.mockResolvedValue(undefined)
  })

  it('passes mcpJsonSchemaValidator to MCP Client', async () => {
    const baseSettings = smartComposerSettingsSchema.parse({})
    const manager = new McpManager({
      settings: {
        ...baseSettings,
        mcp: {
          servers: [
            {
              id: 'test-server',
              parameters: {
                command: 'node',
                args: ['server.js'],
              },
              enabled: true,
              toolOptions: {},
            },
          ],
        },
      },
      registerSettingsListener: () => () => {},
    })

    await manager.initialize()

    expect(mockClientConstructor).toHaveBeenCalledWith(
      { name: 'test-server', version: '1.0.0' },
      { jsonSchemaValidator: mcpJsonSchemaValidator },
    )
    expect(manager.getServers()).toHaveLength(1)
    expect(manager.getServers()[0].status).toBe(McpServerStatus.Connected)

    manager.cleanup()
  })
})

describe('production bundle validator replacement', () => {
  it('excludes ajv packages and bundles cfworker-provider in production meta.json', () => {
    const repoRoot = path.resolve(__dirname, '../../..')
    execFileSync(process.execPath, ['esbuild.config.mjs', 'production'], {
      cwd: repoRoot,
      stdio: 'pipe',
    })

    const metaPath = path.join(repoRoot, 'meta.json')
    const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8')) as {
      inputs: Record<string, unknown>
    }
    const inputPaths = Object.keys(meta.inputs)

    const forbiddenPattern =
      /node_modules[/\\](ajv|ajv-formats|fast-uri|json-schema-traverse|fast-deep-equal)[/\\]/
    const matchingForbidden = inputPaths.filter((inputPath) =>
      forbiddenPattern.test(inputPath),
    )
    expect(matchingForbidden).toEqual([])

    const cfworkerProviderPattern =
      /@modelcontextprotocol[/\\]sdk[/\\]dist[/\\](esm|cjs)[/\\]validation[/\\]cfworker-provider\.js$/
    expect(
      inputPaths.some((inputPath) => cfworkerProviderPattern.test(inputPath)),
    ).toBe(true)
  }, 30000)
})
