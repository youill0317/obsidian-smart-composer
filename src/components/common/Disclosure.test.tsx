import { renderToStaticMarkup } from 'react-dom/server'

import { Disclosure } from './Disclosure'

describe('Disclosure', () => {
  it('renders a native button with aria-expanded and aria-controls linked to the panel', () => {
    const html = renderToStaticMarkup(
      <Disclosure
        defaultOpen
        className="wrapper"
        triggerClassName="trigger"
        panelClassName="panel"
        chevron="trailing"
        chevronClassName="chevron-icon"
        trigger={<span>Toggle</span>}
      >
        <div>Panel body</div>
      </Disclosure>,
    )

    expect(html).toContain('<button type="button"')
    expect(html).toContain('aria-expanded="true"')
    expect(html).toContain('aria-hidden="true"')

    const controlsMatch = html.match(/aria-controls="([^"]+)"/)
    expect(controlsMatch).not.toBeNull()
    const panelId = controlsMatch?.[1] ?? ''
    expect(panelId).not.toBe('')
    expect(html).toContain(`<div id="${panelId}" class="panel">`)
    expect(html).toContain('Panel body')
  })

  it('omits the panel when collapsed and keepMounted is false', () => {
    const html = renderToStaticMarkup(
      <Disclosure
        defaultOpen={false}
        chevron="leading"
        trigger={<span>Collapsed</span>}
      >
        <div>Hidden body</div>
      </Disclosure>,
    )

    expect(html).toContain('<button type="button"')
    expect(html).toContain('aria-expanded="false"')
    expect(html).toContain('aria-controls=')
    expect(html).not.toContain('Hidden body')
  })

  it('keeps the panel mounted with hidden attribute when keepMounted is true', () => {
    const collapsedHtml = renderToStaticMarkup(
      <Disclosure
        open={false}
        keepMounted
        panelClassName="work-group-panel"
        trigger={<span>Group</span>}
      >
        <div>Mounted entry</div>
      </Disclosure>,
    )

    expect(collapsedHtml).toContain('aria-expanded="false"')
    expect(collapsedHtml).toContain('class="work-group-panel" hidden=""')
    expect(collapsedHtml).toContain('Mounted entry')

    const pendingApprovalHtml = renderToStaticMarkup(
      <Disclosure
        open={false}
        keepMounted
        panelHidden={false}
        panelClassName="work-group-panel"
        trigger={<span>Waiting for approval</span>}
      >
        <div>Pending tool call</div>
      </Disclosure>,
    )

    expect(pendingApprovalHtml).toContain('aria-expanded="false"')
    expect(pendingApprovalHtml).not.toContain('hidden=""')
    expect(pendingApprovalHtml).toContain('Pending tool call')
  })
})
