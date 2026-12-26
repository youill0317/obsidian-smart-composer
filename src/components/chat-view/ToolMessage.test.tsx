import { renderToStaticMarkup } from 'react-dom/server'

import { useSettings } from '../../contexts/settings-context'
import { useTools } from '../../contexts/tools-context'
import { ToolCallResponseStatus } from '../../types/tool-call.types'

import ToolMessage, { StatusIcon } from './ToolMessage'

jest.mock('clsx', () => {
  const fn = (...args: unknown[]) => args.filter(Boolean).join(' ')
  return {
    __esModule: true,
    default: fn,
    clsx: fn,
  }
})

jest.mock('../../contexts/settings-context', () => ({
  useSettings: jest.fn(),
}))

jest.mock('../../contexts/tools-context', () => ({
  useTools: jest.fn(),
}))

jest.mock('./ObsidianMarkdown', () => ({
  ObsidianCodeBlock: () => null,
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

describe('ToolMessage built-in vault tool approval controls', () => {
  it.each([
    ['vault_read_note', JSON.stringify({ path: 'Notes/Test.md' })],
    [
      'vault_propose_edit',
      JSON.stringify({ path: 'Notes/Test.md', newContent: '# Updated' }),
    ],
  ])(
    'renders plain Allow and Reject buttons without MCP auto-allow split menu for %s',
    (toolName, args) => {
      ;(useSettings as jest.Mock).mockReturnValue({
        settings: { mcp: { servers: [] } },
        setSettings: jest.fn(),
      })
      ;(useTools as jest.Mock).mockReturnValue({
        callTool: jest.fn(),
        allowToolForConversation: jest.fn(),
        abortToolCall: jest.fn(),
      })

      const html = renderToStaticMarkup(
        <ToolMessage
          message={{
            role: 'tool',
            id: 'tool-msg-1',
            toolCalls: [
              {
                request: {
                  id: 'tc-1',
                  name: toolName,
                  arguments: args,
                },
                response: {
                  status: ToolCallResponseStatus.PendingApproval,
                },
              },
            ],
          }}
          conversationId="conv-1"
          onToolCallUpdate={jest.fn()}
        />,
      )

      expect(html).toContain(toolName)
      expect(html).toContain('>Allow</button>')
      expect(html).toContain('>Reject</button>')
      expect(html).not.toContain('Always allow this tool')
      expect(html).not.toContain('Allow for this chat')
    },
  )
})
