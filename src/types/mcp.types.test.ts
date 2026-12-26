import {
  getMcpTransportType,
  isRemoteMcpServerParameters,
  mcpServerConfigSchema,
  mcpServerParametersSchema,
  strictMcpServerParametersSchema,
} from './mcp.types'

describe('mcpServerParametersSchema', () => {
  it('accepts legacy stdio parameters without a transport field', () => {
    const parsed = mcpServerParametersSchema.parse({
      command: 'npx',
      args: ['-y', '@modelcontextprotocol/server-github'],
      env: { GITHUB_TOKEN: 'secret' },
    })

    expect(parsed).toEqual({
      command: 'npx',
      args: ['-y', '@modelcontextprotocol/server-github'],
      env: { GITHUB_TOKEN: 'secret' },
    })
    expect(isRemoteMcpServerParameters(parsed)).toBe(false)
    expect(getMcpTransportType(parsed)).toBe('stdio')
  })

  it('accepts explicit stdio parameters', () => {
    const parsed = strictMcpServerParametersSchema.parse({
      transport: 'stdio',
      command: 'node',
      args: ['server.js'],
    })

    expect(isRemoteMcpServerParameters(parsed)).toBe(false)
    expect(getMcpTransportType(parsed)).toBe('stdio')
  })

  it('accepts streamable-http parameters with http/https URLs and headers', () => {
    const parsed = strictMcpServerParametersSchema.parse({
      transport: 'streamable-http',
      url: 'https://mcp.example.com/mcp',
      headers: {
        Authorization: 'Bearer token-123',
        'X-Custom-Header': 'value',
      },
    })

    expect(parsed).toEqual({
      transport: 'streamable-http',
      url: 'https://mcp.example.com/mcp',
      headers: {
        Authorization: 'Bearer token-123',
        'X-Custom-Header': 'value',
      },
    })
    expect(isRemoteMcpServerParameters(parsed)).toBe(true)
    expect(getMcpTransportType(parsed)).toBe('streamable-http')
  })

  it('accepts sse parameters without optional headers', () => {
    const parsed = strictMcpServerParametersSchema.parse({
      transport: 'sse',
      url: 'http://localhost:3001/sse',
    })

    expect(parsed).toEqual({
      transport: 'sse',
      url: 'http://localhost:3001/sse',
    })
    expect(isRemoteMcpServerParameters(parsed)).toBe(true)
    expect(getMcpTransportType(parsed)).toBe('sse')
  })

  it.each([
    'ftp://example.com/mcp',
    'file:///etc/passwd',
    'javascript:alert(1)',
    'ws://example.com/mcp',
    'not-a-url',
    'https://',
  ])('rejects invalid or non-http(s) remote URL: %s', (badUrl) => {
    const result = mcpServerParametersSchema.safeParse({
      transport: 'streamable-http',
      url: badUrl,
    })

    expect(result.success).toBe(false)
  })

  it('rejects unknown fields in strict mode', () => {
    expect(
      strictMcpServerParametersSchema.safeParse({
        command: 'npx',
        url: 'https://example.com/mcp',
      }).success,
    ).toBe(false)

    expect(
      strictMcpServerParametersSchema.safeParse({
        transport: 'streamable-http',
        url: 'https://example.com/mcp',
        command: 'npx',
      }).success,
    ).toBe(false)
  })

  it('parses optional credentialsSecretId on mcpServerConfigSchema', () => {
    const parsed = mcpServerConfigSchema.parse({
      id: 'remote',
      parameters: {
        transport: 'streamable-http',
        url: 'https://example.com/mcp',
      },
      credentialsSecretId: 'smart-composer-mcp-remote',
      enabled: true,
      toolOptions: {},
    })

    expect(parsed.credentialsSecretId).toBe('smart-composer-mcp-remote')
  })
})
