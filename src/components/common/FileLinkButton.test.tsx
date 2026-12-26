import { App } from 'obsidian'
import { ReactElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

import { useApp } from '../../contexts/app-context'
import { openMarkdownFile } from '../../utils/obsidian'

import { FileLinkButton } from './FileLinkButton'

jest.mock('../../utils/obsidian', () => ({
  openMarkdownFile: jest.fn(),
}))

jest.mock('../../contexts/app-context', () => ({
  useApp: jest.fn(),
}))

describe('FileLinkButton', () => {
  const mockApp = {} as App

  beforeEach(() => {
    jest.clearAllMocks()
    ;(useApp as jest.Mock).mockReturnValue(mockApp)
  })

  it('renders a native button with shared file-link class and default path title', () => {
    const html = renderToStaticMarkup(
      <FileLinkButton path="notes/example.md" startLine={12}>
        example.md
      </FileLinkButton>,
    )

    expect(html).toContain('<button type="button"')
    expect(html).toContain('class="smtcmp-file-link-button"')
    expect(html).toContain('title="notes/example.md"')
    expect(html).toContain('example.md')
  })

  it('allows callers to override the default title tooltip', () => {
    const html = renderToStaticMarkup(
      <FileLinkButton path="notes/example.md" title="Custom label">
        example.md
      </FileLinkButton>,
    )

    expect(html).toContain('title="Custom label"')
    expect(html).not.toContain('title="notes/example.md"')
  })

  it('invokes openMarkdownFile with path and optional startLine on click', () => {
    const element = FileLinkButton({
      path: 'notes/example.md',
      startLine: 42,
      children: 'example.md',
    }) as ReactElement<{ onClick: () => void }>

    element.props.onClick()

    expect(openMarkdownFile).toHaveBeenCalledWith(
      mockApp,
      'notes/example.md',
      42,
    )
  })
})
