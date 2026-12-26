import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

import QueryProgress from './QueryProgress'

describe('QueryProgress error recovery card', () => {
  it('renders provider, status, file count, and actionable recovery buttons', () => {
    const html = renderToStaticMarkup(
      createElement(QueryProgress, {
        state: {
          type: 'error',
          error: {
            code: 'rate-limit',
            title: 'Embedding rate limit exceeded',
            message:
              'Voyage AI rate limit exceeded (HTTP 429) (3 files affected). Retry after a short wait.',
            providerId: 'voyage',
            providerLabel: 'Voyage AI',
            httpStatus: 429,
            failedFileCount: 3,
            canOpenSettings: true,
            canRetry: true,
          },
        },
        onOpenSettings: () => {},
        onRetry: () => {},
        onSendWithoutVaultSearch: () => {},
      }),
    )

    expect(html).toContain('Embedding rate limit exceeded')
    expect(html).toContain('Provider: Voyage AI (voyage)')
    expect(html).toContain('HTTP 429')
    expect(html).toContain('3 files failed')
    expect(html).toContain('Open RAG Settings')
    expect(html).toContain('Retry Vault Search')
    expect(html).toContain('Send without Vault Search')
  })

  it('omits Send without Vault Search button when callback is not provided', () => {
    const html = renderToStaticMarkup(
      createElement(QueryProgress, {
        state: {
          type: 'error',
          error: {
            code: 'provider-not-configured',
            title: 'Embedding provider not configured',
            message: 'Voyage AI API key is missing.',
            providerId: 'voyage',
            providerLabel: 'Voyage AI',
            canOpenSettings: true,
            canRetry: true,
          },
        },
        onOpenSettings: () => {},
        onRetry: () => {},
      }),
    )

    expect(html).toContain('Open RAG Settings')
    expect(html).toContain('Retry Vault Search')
    expect(html).not.toContain('Send without Vault Search')
  })
})

describe('QueryProgress display states', () => {
  it('renders nothing for idle state', () => {
    const html = renderToStaticMarkup(
      createElement(QueryProgress, {
        state: { type: 'idle' },
      }),
    )

    expect(html).toBe('')
  })

  it('renders reading-mentionables and querying states', () => {
    const readingHtml = renderToStaticMarkup(
      createElement(QueryProgress, {
        state: { type: 'reading-mentionables' },
      }),
    )
    const queryingHtml = renderToStaticMarkup(
      createElement(QueryProgress, {
        state: { type: 'querying' },
      }),
    )

    expect(readingHtml).toContain('Reading mentioned files')
    expect(queryingHtml).toContain('Querying the vault')
  })

  it('pluralizes file counts accurately and renders Cancel button during indexing', () => {
    const singularHtml = renderToStaticMarkup(
      createElement(QueryProgress, {
        state: {
          type: 'indexing',
          indexProgress: {
            completedChunks: 1,
            totalChunks: 4,
            totalFiles: 1,
          },
        },
        onCancel: () => {},
      }),
    )
    const pluralHtml = renderToStaticMarkup(
      createElement(QueryProgress, {
        state: {
          type: 'indexing',
          indexProgress: {
            completedChunks: 3,
            totalChunks: 10,
            totalFiles: 2,
            waitingForRateLimit: true,
          },
        },
      }),
    )

    expect(singularHtml).toContain('Indexing 1 file')
    expect(singularHtml).not.toContain('Indexing 1 files')
    expect(singularHtml).toContain('1/4 chunks indexed')
    expect(singularHtml).toContain('>Cancel</button>')

    expect(pluralHtml).toContain('Indexing 2 files')
    expect(pluralHtml).toContain('3/10 chunks indexed')
    expect(pluralHtml).toContain('Waiting for rate limit to reset...')
    expect(pluralHtml).not.toContain('>Cancel</button>')
  })

  it('keys multi-chunk results by result.id with zero React duplicate key warnings and formats similarity scores', () => {
    const consoleErrorSpy = jest
      .spyOn(console, 'error')
      .mockImplementation(() => {})

    try {
      const html = renderToStaticMarkup(
        createElement(QueryProgress, {
          state: {
            type: 'querying-done',
            queryResult: [
              {
                id: 101,
                path: 'notes/guide.md',
                mtime: 1000,
                content: 'First chunk',
                model: 'openai/text-embedding-3-small',
                dimension: 3,
                metadata: { startLine: 1, endLine: 10 },
                similarity: 0.95234,
              },
              {
                id: 102,
                path: 'notes/guide.md',
                mtime: 1000,
                content: 'Second chunk',
                model: 'openai/text-embedding-3-small',
                dimension: 3,
                metadata: { startLine: 11, endLine: 20 },
                similarity: 0.8,
              },
            ],
          },
        }),
      )

      expect(html).toContain('Reading related files')
      expect(html).toContain('notes/guide.md')
      expect(html).toContain('95.2%')
      expect(html).toContain('80.0%')
      expect(html).not.toContain('0.95234')
      expect(consoleErrorSpy).not.toHaveBeenCalled()
    } finally {
      consoleErrorSpy.mockRestore()
    }
  })
})
