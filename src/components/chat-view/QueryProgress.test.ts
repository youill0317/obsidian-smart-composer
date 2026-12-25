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
