import { validateMcpServerParameters } from './McpServerFormModal'

jest.mock('../../common/ReactModal', () => ({
  ReactModal: class ReactModal {},
}))

describe('validateMcpServerParameters', () => {
  it('returns null for valid MCP server parameters', () => {
    const error = validateMcpServerParameters(
      JSON.stringify({
        command: 'npx',
        args: ['-y', '@modelcontextprotocol/server-github'],
        env: { GITHUB_PERSONAL_ACCESS_TOKEN: 'token' },
      }),
    )

    expect(error).toBeNull()
  })

  it('returns required message when parameters string is empty', () => {
    expect(validateMcpServerParameters('')).toBe('Parameters are required')
  })

  it('returns invalid JSON message when JSON parsing fails', () => {
    expect(validateMcpServerParameters('{bad json')).toBe('Invalid JSON format')
  })

  it('formats ZodError issues with path prefixes for missing or invalid fields', () => {
    const missingCommandError = validateMcpServerParameters(JSON.stringify({}))
    expect(missingCommandError).toContain('command:')

    const invalidEnvError = validateMcpServerParameters(
      JSON.stringify({
        command: 'npx',
        env: { TOKEN: 123 },
      }),
    )
    expect(invalidEnvError).toContain('env.TOKEN:')

    const unknownKeyError = validateMcpServerParameters(
      JSON.stringify({
        command: 'npx',
        unexpected: true,
      }),
    )
    expect(unknownKeyError).not.toBeNull()
    expect(unknownKeyError).toContain('unexpected')
  })
})
