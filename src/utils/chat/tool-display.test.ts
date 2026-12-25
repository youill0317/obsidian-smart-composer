import { CLI_TOOL_NAME } from '../../types/cli.types'

import {
  extractToolParameterSummary,
  formatToolDisplayTitle,
} from './tool-display'

describe('tool-display', () => {
  it('formats MCP server and tool names into readable titles', () => {
    expect(formatToolDisplayTitle('github__search_issues')).toEqual({
      title: 'GitHub · Search issues',
      source: 'GitHub',
      action: 'Search issues',
      isCli: false,
    })
  })

  it('formats CLI titles using execution name and model description', () => {
    expect(
      formatToolDisplayTitle(CLI_TOOL_NAME, {
        args: JSON.stringify({
          cliId: 'obsidian',
          description: 'Search vault notes',
          args: ['search', 'query=MCP'],
        }),
        execution: {
          cliId: 'obsidian',
          name: 'Obsidian CLI',
          command: 'C:\\Program Files\\Obsidian\\Obsidian.com',
          args: ['search', 'query=MCP'],
          cwd: 'C:\\Vault',
          timeoutSeconds: 60,
          automatic: false,
          configuration: '{}',
        },
      }),
    ).toEqual({
      title: 'Obsidian CLI · Search vault notes',
      source: 'Obsidian CLI',
      action: 'Search vault notes',
      isCli: true,
    })
  })

  it('extracts structured key-value rows for MCP parameters', () => {
    const summary = extractToolParameterSummary({
      id: '1',
      name: 'github__search_issues',
      arguments: JSON.stringify({
        repository: 'smart-composer',
        query: 'is:open label:bug',
      }),
    })
    expect(summary.kind).toBe('fields')
    if (summary.kind === 'fields') {
      expect(summary.rows).toEqual([
        { label: 'Repository', value: 'smart-composer' },
        { label: 'Query', value: 'is:open label:bug' },
      ])
    }
  })

  it('extracts compact CLI command preview and hides internal execution keys in raw payload', () => {
    const summary = extractToolParameterSummary(
      {
        id: '2',
        name: CLI_TOOL_NAME,
        arguments: JSON.stringify({
          cliId: 'obsidian',
          description: 'Search vault notes',
          args: ['search', 'query=MCP'],
        }),
      },
      {
        cliId: 'obsidian',
        name: 'Obsidian CLI',
        command: 'C:\\Program Files\\Obsidian\\Obsidian.com',
        args: ['search', 'query=MCP'],
        cwd: 'C:\\Vault',
        timeoutSeconds: 60,
        automatic: false,
        configuration: '{"secret":true}',
      },
    )
    expect(summary.kind).toBe('cli')
    if (summary.kind === 'cli') {
      expect(summary.commandPreview).toBe('Obsidian search query=MCP')
      expect(summary.rawPayload).not.toContain('configuration')
      expect(summary.rawPayload).not.toContain('automatic')
    }
  })
})
