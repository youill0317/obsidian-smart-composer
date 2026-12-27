import { CLI_TOOL_NAME } from '../../types/cli.types'
import { RequestMessage } from '../../types/llm/request'

import {
  CLI_TOOL_FALLBACK_LABEL,
  filterValidToolPairs,
  getToolCallDisplayName,
} from './tool-calls'

describe('getToolCallDisplayName', () => {
  it('returns trimmed CLI description when present', () => {
    expect(
      getToolCallDisplayName({
        name: CLI_TOOL_NAME,
        arguments: JSON.stringify({
          cliId: 'obsidian',
          args: ['search', 'query=notes'],
          description: '  Search vault notes  ',
        }),
      }),
    ).toBe('Search vault notes')
  })

  it.each([
    ['missing arguments', undefined],
    ['empty string arguments', ''],
    ['malformed JSON', '{not valid json'],
    ['null JSON', 'null'],
    ['non-object JSON', '"just a string"'],
    [
      'missing description field',
      JSON.stringify({ cliId: 'obsidian', args: [] }),
    ],
    [
      'blank description',
      JSON.stringify({ cliId: 'obsidian', args: [], description: '   ' }),
    ],
    [
      'non-string description',
      JSON.stringify({ cliId: 'obsidian', args: [], description: 42 }),
    ],
  ])('falls back to CLI command for %s', (_label, args) => {
    expect(
      getToolCallDisplayName({
        name: CLI_TOOL_NAME,
        arguments: args,
      }),
    ).toBe(CLI_TOOL_FALLBACK_LABEL)
  })

  it('formats MCP tool names as serverName:toolName', () => {
    expect(
      getToolCallDisplayName({
        name: 'filesystem__read_file',
        arguments: '{"path":"note.md"}',
      }),
    ).toBe('filesystem:read_file')
  })

  it('returns raw name for non-MCP non-CLI tools', () => {
    expect(
      getToolCallDisplayName({
        name: 'custom_tool',
      }),
    ).toBe('custom_tool')
  })
})

describe('filterValidToolPairs', () => {
  it('keeps matched assistant tool_calls and tool results in order', () => {
    const messages: RequestMessage[] = [
      { role: 'user', content: 'Read a.md' },
      {
        role: 'assistant',
        content: 'Reading a.md',
        tool_calls: [
          { id: 'tc-1', name: 'read_file', arguments: '{"path":"a.md"}' },
        ],
      },
      {
        role: 'tool',
        tool_call: {
          id: 'tc-1',
          name: 'read_file',
          arguments: '{"path":"a.md"}',
        },
        content: 'content of a.md',
      },
      { role: 'assistant', content: 'Done' },
    ]

    expect(filterValidToolPairs(messages)).toEqual(messages)
  })

  it('strips unmatched tool_calls while preserving matched ones on an assistant message', () => {
    const originalAssistant: RequestMessage = {
      role: 'assistant',
      content: 'Calling two tools',
      tool_calls: [
        { id: 'tc-matched', name: 'read_file', arguments: '{"path":"a.md"}' },
        {
          id: 'tc-orphan',
          name: 'read_file',
          arguments: '{"path":"missing.md"}',
        },
      ],
    }
    const messages: RequestMessage[] = [
      originalAssistant,
      {
        role: 'tool',
        tool_call: {
          id: 'tc-matched',
          name: 'read_file',
          arguments: '{"path":"a.md"}',
        },
        content: 'content of a.md',
      },
    ]

    const result = filterValidToolPairs(messages)

    expect(result).toEqual([
      {
        role: 'assistant',
        content: 'Calling two tools',
        tool_calls: [
          { id: 'tc-matched', name: 'read_file', arguments: '{"path":"a.md"}' },
        ],
      },
      messages[1],
    ])
    // Ensure input message object is not mutated
    expect(originalAssistant.tool_calls).toHaveLength(2)
  })

  it('sets tool_calls to undefined when all tool_calls on an assistant message are unmatched', () => {
    const messages: RequestMessage[] = [
      {
        role: 'assistant',
        content: 'Orphaned tool call',
        tool_calls: [{ id: 'tc-orphan', name: 'search', arguments: '{}' }],
      },
      {
        role: 'assistant',
        content: 'Empty tool calls array',
        tool_calls: [],
      },
    ]

    const result = filterValidToolPairs(messages)

    expect(result).toHaveLength(2)
    expect(result[0]).toEqual({
      role: 'assistant',
      content: 'Orphaned tool call',
      tool_calls: undefined,
    })
    expect(
      result[0].role === 'assistant' && result[0].tool_calls,
    ).toBeUndefined()
    expect(result[1]).toEqual({
      role: 'assistant',
      content: 'Empty tool calls array',
      tool_calls: undefined,
    })
    expect(
      result[1].role === 'assistant' && result[1].tool_calls,
    ).toBeUndefined()
  })

  it('drops orphan tool messages with no matching assistant tool_call', () => {
    const messages: RequestMessage[] = [
      { role: 'user', content: 'Hello' },
      {
        role: 'tool',
        tool_call: { id: 'tc-orphan', name: 'search', arguments: '{}' },
        content: 'orphan result',
      },
      { role: 'assistant', content: 'Hi there' },
    ]

    expect(filterValidToolPairs(messages)).toEqual([
      { role: 'user', content: 'Hello' },
      { role: 'assistant', content: 'Hi there' },
    ])
  })

  it('passes system, user, and assistant messages without tool_calls through unchanged', () => {
    const systemMsg: RequestMessage = {
      role: 'system',
      content: 'You are helpful.',
    }
    const userMsg: RequestMessage = {
      role: 'user',
      content: [{ type: 'text', text: 'Hello' }],
    }
    const assistantMsg: RequestMessage = {
      role: 'assistant',
      content: 'Hi',
      providerMetadata: {
        deepseek: { reasoningContent: 'thinking' },
      },
    }
    const messages: RequestMessage[] = [systemMsg, userMsg, assistantMsg]

    const result = filterValidToolPairs(messages)

    expect(result).toStrictEqual([systemMsg, userMsg, assistantMsg])
    expect(result).not.toBe(messages)
    expect(result[0]).toBe(systemMsg)
    expect(result[1]).toBe(userMsg)
    expect(result[2]).toBe(assistantMsg)
  })

  it('returns an empty array for empty input', () => {
    expect(filterValidToolPairs([])).toEqual([])
  })
})
