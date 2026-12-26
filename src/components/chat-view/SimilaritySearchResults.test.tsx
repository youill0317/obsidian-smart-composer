import { App } from 'obsidian'
import { renderToStaticMarkup } from 'react-dom/server'

import { useApp } from '../../contexts/app-context'

import { SimiliartySearchItem } from './SimilaritySearchResults'

jest.mock('path-browserify', () => ({
  __esModule: true,
  default:
    jest.requireActual<typeof import('path-browserify')>('path-browserify'),
}))

jest.mock('../../contexts/app-context', () => ({
  useApp: jest.fn(),
}))

describe('SimiliartySearchItem', () => {
  beforeEach(() => {
    ;(useApp as jest.Mock).mockReturnValue({} as App)
  })

  it('renders basename, muted parent folder path, and full-path tooltip for nested files while omitting folder path for root files', () => {
    const nestedHtml = renderToStaticMarkup(
      <SimiliartySearchItem
        chunk={{
          id: 1,
          path: 'projects/alpha/README.md',
          mtime: 1000,
          content: 'alpha content',
          model: 'text-embedding-3-small',
          dimension: 1536,
          metadata: { startLine: 12, endLine: 48 },
          similarity: 0.892,
        }}
      />,
    )

    expect(nestedHtml).toContain('title="projects/alpha/README.md"')
    expect(nestedHtml).toContain(
      '<span class="smtcmp-similarity-search-item__filename">README.md</span><span class="smtcmp-similarity-search-item__folder">projects/alpha</span>',
    )
    expect(nestedHtml).toContain('12 - 48')

    const rootHtml = renderToStaticMarkup(
      <SimiliartySearchItem
        chunk={{
          id: 2,
          path: 'README.md',
          mtime: 1000,
          content: 'root content',
          model: 'text-embedding-3-small',
          dimension: 1536,
          metadata: { startLine: 1, endLine: 10 },
          similarity: 0.75,
        }}
      />,
    )

    expect(rootHtml).toContain('title="README.md"')
    expect(rootHtml).toContain(
      '<span class="smtcmp-similarity-search-item__filename">README.md</span></span><span class="smtcmp-similarity-search-item__line-numbers">1 - 10</span>',
    )
    expect(rootHtml).not.toContain('smtcmp-similarity-search-item__folder')
  })
})
