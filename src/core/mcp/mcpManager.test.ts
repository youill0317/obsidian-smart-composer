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
let mockShellEnvSync: jest.Mock<Record<string, string>, []> = jest.fn(() => ({
  PATH: '/usr/bin',
}))
let onShellEnvImport: (() => void) | null = null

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

jest.mock('shell-env', () => ({
  get shellEnvSync() {
    onShellEnvImport?.()
    return mockShellEnvSync
  },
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
    onShellEnvImport = null
    mockShellEnvSync = jest.fn(() => ({ PATH: '/usr/bin' }))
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

  it('stops initialize() after shellEnvSync() if cleanup() ran during shell-env loading', async () => {
    const manager = new McpManager({
      settings: makeSettings([makeServerConfig('serverA')]),
      registerSettingsListener: () => jest.fn(),
    })

    mockShellEnvSync.mockImplementation(() => {
      manager.cleanup()
      return { PATH: '/usr/bin' }
    })

    const subscriber = jest.fn()
    manager.subscribeServersChange(subscriber)

    await manager.initialize()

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

describe('McpManager.callTool result normalization', () => {
  beforeEach(() => {
    createdClients = []
    onClientCreated = null
    onShellEnvImport = null
    mockShellEnvSync = jest.fn(() => ({ PATH: '/usr/bin' }))
  })

  async function setupConnectedManager() {
    const manager = new McpManager({
      settings: makeSettings([makeServerConfig('srv')]),
      registerSettingsListener: () => jest.fn(),
    })
    await manager.initialize()
    const client = createdClients[0]
    return { manager, client }
  }

  it('returns single text block unchanged', async () => {
    const { manager, client } = await setupConnectedManager()
    const rawText = '  exact single block output\nwith newline  '
    client.callTool.mockResolvedValue({
      content: [{ type: 'text', text: rawText }],
      isError: false,
    })

    const response = await manager.callTool({ name: 'srv__ping', args: {} })

    expect(response).toEqual({
      status: ToolCallResponseStatus.Success,
      data: {
        type: 'text',
        text: rawText,
      },
    })
    manager.cleanup()
  })

  it('joins multiple text blocks in original order', async () => {
    const { manager, client } = await setupConnectedManager()
    client.callTool.mockResolvedValue({
      content: [
        { type: 'text', text: 'First block' },
        { type: 'text', text: 'Second block' },
        { type: 'text', text: 'Third block' },
      ],
      isError: false,
    })

    const response = await manager.callTool({ name: 'srv__ping', args: {} })

    expect(response).toEqual({
      status: ToolCallResponseStatus.Success,
      data: {
        type: 'text',
        text: 'First block\n\nSecond block\n\nThird block',
      },
    })
    manager.cleanup()
  })

  it('formats embedded text resource blocks even when first', async () => {
    const { manager, client } = await setupConnectedManager()
    client.callTool.mockResolvedValue({
      content: [
        {
          type: 'resource',
          resource: {
            uri: 'file:///notes/summary.md',
            mimeType: 'text/markdown',
            text: '# Summary\nAll items complete.',
          },
        },
        {
          type: 'resource',
          resource: {
            uri: 'file:///notes/plain.txt',
            text: 'Plain note body',
          },
        },
        {
          type: 'text',
          text: 'Trailing summary',
        },
      ],
      isError: false,
    })

    const response = await manager.callTool({ name: 'srv__ping', args: {} })

    expect(response).toEqual({
      status: ToolCallResponseStatus.Success,
      data: {
        type: 'text',
        text: [
          '[Resource: file:///notes/summary.md (text/markdown)]\n# Summary\nAll items complete.',
          '[Resource: file:///notes/plain.txt]\nPlain note body',
          'Trailing summary',
        ].join('\n\n'),
      },
    })
    manager.cleanup()
  })

  it('returns error with omitted-binary notices when only embedded blob resources are returned', async () => {
    const { manager, client } = await setupConnectedManager()
    const secretBase64 = 'JVBERi0xLjQKMSAwIG9iaiA8PC9UeXBlL0NhdGFsb2c+Pg=='
    client.callTool.mockResolvedValue({
      content: [
        {
          type: 'resource',
          resource: {
            uri: 'file:///docs/report.pdf',
            mimeType: 'application/pdf',
            blob: secretBase64,
          },
        },
        {
          type: 'resource',
          resource: {
            uri: 'file:///docs/raw.bin',
            blob: 'AAAA',
          },
        },
      ],
      isError: false,
    })

    const response = await manager.callTool({ name: 'srv__ping', args: {} })

    expect(response).toEqual({
      status: ToolCallResponseStatus.Error,
      error: [
        'Tool call returned no readable content:',
        '[Omitted binary resource: file:///docs/report.pdf (application/pdf)]\n\n[Omitted binary resource: file:///docs/raw.bin]',
      ].join('\n'),
    })
    if (response.status === ToolCallResponseStatus.Error) {
      expect(response.error).not.toContain(secretBase64)
    }
    manager.cleanup()
  })

  it('formats resource_link blocks as block zero with title or name, URI, MIME type, and description', async () => {
    const { manager, client } = await setupConnectedManager()
    client.callTool.mockResolvedValue({
      content: [
        {
          type: 'resource_link',
          name: 'quarterly_report',
          title: 'Quarterly Report',
          uri: 'https://example.com/reports/q4',
          mimeType: 'text/html',
          description: 'Q4 revenue and retention metrics',
        },
        {
          type: 'resource_link',
          name: 'raw_index',
          uri: 'file:///vault/index.md',
        },
      ],
      isError: false,
    })

    const response = await manager.callTool({ name: 'srv__ping', args: {} })

    expect(response).toEqual({
      status: ToolCallResponseStatus.Success,
      data: {
        type: 'text',
        text: [
          '[Resource link: Quarterly Report - https://example.com/reports/q4 (text/html)]\nQ4 revenue and retention metrics',
          '[Resource link: raw_index - file:///vault/index.md]',
        ].join('\n\n'),
      },
    })
    manager.cleanup()
  })

  it('returns error with omitted-media notices when only image and audio blocks are returned', async () => {
    const { manager, client } = await setupConnectedManager()
    const imageBase64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB'
    const audioBase64 = 'UklGRiQAAABXQVZFZm10IBAAAAABAAEA'
    client.callTool.mockResolvedValue({
      content: [
        {
          type: 'image',
          mimeType: 'image/png',
          data: imageBase64,
        },
        {
          type: 'audio',
          mimeType: 'audio/wav',
          data: audioBase64,
        },
      ],
      isError: false,
    })

    const response = await manager.callTool({ name: 'srv__ping', args: {} })

    expect(response).toEqual({
      status: ToolCallResponseStatus.Error,
      error: [
        'Tool call returned no readable content:',
        '[Omitted image content (image/png)]\n\n[Omitted audio content (audio/wav)]',
      ].join('\n'),
    })
    if (response.status === ToolCallResponseStatus.Error) {
      expect(response.error).not.toContain(imageBase64)
      expect(response.error).not.toContain(audioBase64)
    }
    manager.cleanup()
  })

  it('returns success when image or binary blocks are accompanied by readable text', async () => {
    const { manager, client } = await setupConnectedManager()
    const imageBase64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB'
    client.callTool.mockResolvedValue({
      content: [
        { type: 'text', text: 'Generated preview chart' },
        {
          type: 'image',
          mimeType: 'image/png',
          data: imageBase64,
        },
      ],
      isError: false,
    })

    const response = await manager.callTool({ name: 'srv__ping', args: {} })

    expect(response).toEqual({
      status: ToolCallResponseStatus.Success,
      data: {
        type: 'text',
        text: 'Generated preview chart\n\n[Omitted image content (image/png)]',
      },
    })
    if (response.status === ToolCallResponseStatus.Success) {
      expect(response.data.text).not.toContain(imageBase64)
    }
    manager.cleanup()
  })

  it('emits unsupported-type notice alongside readable text and succeeds', async () => {
    const { manager, client } = await setupConnectedManager()
    client.callTool.mockResolvedValue({
      content: [
        { type: 'custom_widget', payload: { id: 1 } },
        { type: 'text', text: 'Fallback text' },
      ],
      isError: false,
    })

    const response = await manager.callTool({ name: 'srv__ping', args: {} })

    expect(response).toEqual({
      status: ToolCallResponseStatus.Success,
      data: {
        type: 'text',
        text: '[Unsupported MCP content block type: custom_widget]\n\nFallback text',
      },
    })
    manager.cleanup()
  })

  it('returns error when only unrecognized content blocks are returned', async () => {
    const { manager, client } = await setupConnectedManager()
    client.callTool.mockResolvedValue({
      content: [{ type: 'custom_widget', payload: { id: 1 } }],
      isError: false,
    })

    const response = await manager.callTool({ name: 'srv__ping', args: {} })

    expect(response).toEqual({
      status: ToolCallResponseStatus.Error,
      error:
        'Tool call returned no readable content:\n[Unsupported MCP content block type: custom_widget]',
    })
    manager.cleanup()
  })

  it('serializes structuredContent as formatted JSON when content is empty', async () => {
    const { manager, client } = await setupConnectedManager()
    const structuredContent = {
      matches: [{ path: 'notes/a.md', score: 0.92 }],
      total: 1,
    }
    client.callTool.mockResolvedValue({
      content: [],
      structuredContent,
      isError: false,
    })

    const response = await manager.callTool({ name: 'srv__ping', args: {} })

    expect(response).toEqual({
      status: ToolCallResponseStatus.Success,
      data: {
        type: 'text',
        text: JSON.stringify(structuredContent, null, 2),
      },
    })
    manager.cleanup()
  })

  it('preserves structuredContent alongside non-empty image-only content and succeeds', async () => {
    const { manager, client } = await setupConnectedManager()
    const structuredContent = {
      width: 640,
      height: 480,
      format: 'png',
    }
    client.callTool.mockResolvedValue({
      content: [
        {
          type: 'image',
          mimeType: 'image/png',
          data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB',
        },
      ],
      structuredContent,
      isError: false,
    })

    const response = await manager.callTool({ name: 'srv__ping', args: {} })

    expect(response).toEqual({
      status: ToolCallResponseStatus.Success,
      data: {
        type: 'text',
        text: [
          '[Omitted image content (image/png)]',
          `[Structured content]\n${JSON.stringify(structuredContent, null, 2)}`,
        ].join('\n\n'),
      },
    })
    manager.cleanup()
  })

  it('preserves structuredContent alongside non-empty summary text blocks', async () => {
    const { manager, client } = await setupConnectedManager()
    const structuredContent = {
      total: 2,
      items: ['a', 'b'],
    }
    client.callTool.mockResolvedValue({
      content: [{ type: 'text', text: 'Found 2 matching notes' }],
      structuredContent,
      isError: false,
    })

    const response = await manager.callTool({ name: 'srv__ping', args: {} })

    expect(response).toEqual({
      status: ToolCallResponseStatus.Success,
      data: {
        type: 'text',
        text: [
          'Found 2 matching notes',
          `[Structured content]\n${JSON.stringify(structuredContent, null, 2)}`,
        ].join('\n\n'),
      },
    })
    manager.cleanup()
  })

  it('avoids duplicating structuredContent when an equivalent JSON text block is already present', async () => {
    const { manager, client } = await setupConnectedManager()
    const structuredContent = {
      total: 1,
      matches: [{ path: 'notes/a.md' }],
    }
    const rawJsonText = JSON.stringify({
      matches: [{ path: 'notes/a.md' }],
      total: 1,
    })
    client.callTool.mockResolvedValue({
      content: [{ type: 'text', text: rawJsonText }],
      structuredContent,
      isError: false,
    })

    const response = await manager.callTool({ name: 'srv__ping', args: {} })

    expect(response).toEqual({
      status: ToolCallResponseStatus.Success,
      data: {
        type: 'text',
        text: rawJsonText,
      },
    })
    manager.cleanup()
  })

  it('returns error when both content and structuredContent are empty', async () => {
    const { manager, client } = await setupConnectedManager()
    client.callTool.mockResolvedValue({
      content: [],
      isError: false,
    })

    const response = await manager.callTool({ name: 'srv__ping', args: {} })

    expect(response).toEqual({
      status: ToolCallResponseStatus.Error,
      error: 'Tool call returned no content',
    })
    manager.cleanup()
  })

  it('joins all formatted blocks into error message when isError is true', async () => {
    const { manager, client } = await setupConnectedManager()
    client.callTool.mockResolvedValue({
      content: [
        { type: 'text', text: 'Validation failed' },
        {
          type: 'resource',
          resource: {
            uri: 'file:///logs/error.txt',
            mimeType: 'text/plain',
            text: 'Line 42: missing field "query"',
          },
        },
        { type: 'text', text: 'Retry with a non-empty query.' },
      ],
      isError: true,
    })

    const response = await manager.callTool({ name: 'srv__ping', args: {} })

    expect(response).toEqual({
      status: ToolCallResponseStatus.Error,
      error: [
        'Validation failed',
        '[Resource: file:///logs/error.txt (text/plain)]\nLine 42: missing field "query"',
        'Retry with a non-empty query.',
      ].join('\n\n'),
    })
    manager.cleanup()
  })
})
