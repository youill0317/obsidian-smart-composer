import { renderToStaticMarkup } from 'react-dom/server'

import { useSettings } from '../../contexts/settings-context'
import { useTools } from '../../contexts/tools-context'
import { CLI_TOOL_NAME } from '../../types/cli.types'
import { ToolCallResponseStatus } from '../../types/tool-call.types'

import ToolMessage, { StatusIcon } from './ToolMessage'

jest.mock('../../contexts/settings-context', () => ({
  useSettings: jest.fn(),
}))

jest.mock('../../contexts/tools-context', () => ({
  useTools: jest.fn(),
}))

jest.mock('./ObsidianMarkdown', () => ({
  ObsidianCodeBlock: ({ content }: { content: string }) => (
    <pre data-testid="code-block">{content}</pre>
  ),
}))

describe('StatusIcon', () => {
  it.each([
    [ToolCallResponseStatus.Error, 'Failed'],
    [ToolCallResponseStatus.Rejected, 'Rejected'],
    [ToolCallResponseStatus.Aborted, 'Aborted'],
    [ToolCallResponseStatus.Running, 'Running'],
    [ToolCallResponseStatus.Success, 'Succeeded'],
  ])(
    'exposes role="img" and aria-label="%s" for status %s',
    (status, expectedLabel) => {
      const html = renderToStaticMarkup(<StatusIcon status={status} />)
      expect(html).toContain('role="img"')
      expect(html).toContain(`aria-label="${expectedLabel}"`)
      expect(html).not.toContain('aria-hidden="true"')
    },
  )

  it('marks icon as decorative when decorative prop is true', () => {
    const html = renderToStaticMarkup(
      <StatusIcon status={ToolCallResponseStatus.Success} decorative />,
    )
    expect(html).toContain('aria-hidden="true"')
    expect(html).not.toContain('role="img"')
    expect(html).not.toContain('aria-label=')
  })

  it('renders nothing for PendingApproval', () => {
    const html = renderToStaticMarkup(
      <StatusIcon status={ToolCallResponseStatus.PendingApproval} />,
    )
    expect(html).toBe('')
  })
})

describe('ToolMessage', () => {
  beforeEach(() => {
    ;(useSettings as jest.Mock).mockReturnValue({
      settings: { mcp: { servers: [] } },
      setSettings: jest.fn(),
    })
    ;(useTools as jest.Mock).mockReturnValue({
      callTool: jest.fn(),
      allowToolForConversation: jest.fn(),
      abortToolCall: jest.fn(),
    })
  })

  it('renders readable titles, parameter summaries, collapsed Raw payload, batch actions, and CLI split button', () => {
    const html = renderToStaticMarkup(
      <ToolMessage
        conversationId="conv-1"
        onToolCallUpdate={jest.fn()}
        message={{
          role: 'tool',
          id: 'tool-msg-1',
          toolCalls: [
            {
              request: {
                id: 'call-1',
                name: 'github__search_issues',
                arguments: JSON.stringify({
                  repository: 'smart-composer',
                  query: 'is:open label:bug',
                }),
              },
              response: { status: ToolCallResponseStatus.PendingApproval },
            },
            {
              request: {
                id: 'call-2',
                name: CLI_TOOL_NAME,
                arguments: JSON.stringify({
                  cliId: 'obsidian',
                  description: 'Search vault notes',
                  args: ['search', 'query=MCP'],
                }),
              },
              response: {
                status: ToolCallResponseStatus.PendingApproval,
                execution: {
                  cliId: 'obsidian',
                  name: 'Obsidian CLI',
                  command: 'Obsidian.com',
                  args: ['search', 'query=MCP'],
                  cwd: 'C:\\Vault',
                  timeoutSeconds: 60,
                  automatic: false,
                  configuration: '{}',
                },
              },
            },
          ],
        }}
      />,
    )

    expect(html).toContain('Waiting for approval')
    expect(html).toContain('2 tool calls pending')
    expect(html).toContain('Allow All')
    expect(html).toContain('Reject All')
    expect(html).toContain('GitHub · Search issues')
    expect(html).toContain('Repository:')
    expect(html).toContain('smart-composer')
    expect(html).toContain('Obsidian CLI · Search vault notes')
    expect(html).toContain('Obsidian search query=MCP')
    expect(html).toContain('Raw payload')
    // Raw payload is collapsed by default so the JSON code block is not mounted
    expect(html).not.toContain('data-testid="code-block"')
    // Both MCP and CLI cards render a SplitButton trigger
    expect(html.match(/smtcmp-split-button-toggle/g)?.length).toBe(2)
  })
})
