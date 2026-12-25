import { renderToStaticMarkup } from 'react-dom/server'

import { Annotation } from '../../types/llm/response'

import AssistantMessageAnnotations from './AssistantMessageAnnotations'

describe('AssistantMessageAnnotations', () => {
  it('renders http and https citations as links and disallowed schemes as plain text', () => {
    const annotations: Annotation[] = [
      {
        type: 'url_citation',
        url_citation: {
          url: 'https://example.com/safe-reference',
          title: 'Safe Reference',
        },
      },
      {
        type: 'url_citation',
        url_citation: {
          url: 'http://example.com/http-reference',
          title: 'HTTP Reference',
        },
      },
      {
        type: 'url_citation',
        url_citation: {
          url: 'javascript:void("CANARY_SCHEME_CHECK")',
          title: 'Inert JS Scheme Marker',
        },
      },
      {
        type: 'url_citation',
        url_citation: {
          url: 'file:///tmp/canary-scheme-check',
          title: 'Inert File Scheme Marker',
        },
      },
    ]

    const html = renderToStaticMarkup(
      <AssistantMessageAnnotations annotations={annotations} />,
    )

    expect(html).toContain(
      '<a href="https://example.com/safe-reference" target="_blank" rel="noopener noreferrer">Safe Reference</a>',
    )
    expect(html).toContain(
      '<a href="http://example.com/http-reference" target="_blank" rel="noopener noreferrer">HTTP Reference</a>',
    )
    expect(html).not.toContain('href="javascript:')
    expect(html).not.toContain('href="file:')
    expect(html).toContain('<span>Inert JS Scheme Marker</span>')
    expect(html).toContain('<span>Inert File Scheme Marker</span>')
  })

  it('renders uppercase, whitespace-padded, data, obsidian, and malformed URLs as inert text', () => {
    const annotations: Annotation[] = [
      {
        type: 'url_citation',
        url_citation: {
          url: 'JAVASCRIPT:alert(1)',
        },
      },
      {
        type: 'url_citation',
        url_citation: {
          url: '  javascript:alert(2) ',
          title: 'Whitespace JS',
        },
      },
      {
        type: 'url_citation',
        url_citation: {
          url: 'data:text/html,<script>alert(1)</script>',
          title: 'Data URL',
        },
      },
      {
        type: 'url_citation',
        url_citation: {
          url: 'obsidian://open?vault=test',
          title: 'Obsidian URI',
        },
      },
      {
        type: 'url_citation',
        url_citation: {
          url: '/relative/path',
          title: 'Relative Path',
        },
      },
      {
        type: 'url_citation',
        url_citation: {
          url: '',
        },
      },
    ]

    const html = renderToStaticMarkup(
      <AssistantMessageAnnotations annotations={annotations} />,
    )

    expect(html).not.toContain('<a ')
    expect(html).not.toContain('href=')
    expect(html).toContain('<span>JAVASCRIPT:alert(1)</span>')
    expect(html).toContain('<span>Whitespace JS</span>')
    expect(html).toContain('<span>Data URL</span>')
    expect(html).toContain('<span>Obsidian URI</span>')
    expect(html).toContain('<span>Relative Path</span>')
  })
})
