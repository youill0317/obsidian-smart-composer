import { renderToStaticMarkup } from 'react-dom/server'

import { ToolCallResponseStatus } from '../../types/tool-call.types'

import { StatusIcon } from './ToolMessage'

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
