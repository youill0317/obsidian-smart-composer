import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { App, Platform } from 'obsidian'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

import { useApp } from '../../../contexts/app-context'
import { MentionableUrl } from '../../../types/mentionable'
import {
  getMentionableKey,
  serializeMentionable,
} from '../../../utils/chat/mentionable'

import { MentionableContentPreview } from './MentionableContentPreview'

jest.mock('../../../contexts/app-context', () => ({
  useApp: jest.fn(),
}))

jest.mock('../ObsidianMarkdown', () => ({
  ObsidianMarkdown: () => null,
}))

const mockUseApp = useApp as jest.Mock

function renderPreview(props: Parameters<typeof MentionableContentPreview>[0]) {
  const queryClient = new QueryClient()
  return renderToStaticMarkup(
    createElement(
      QueryClientProvider,
      { client: queryClient },
      createElement(MentionableContentPreview, props),
    ),
  )
}

describe('MentionableContentPreview mobile URL notice', () => {
  const originalIsDesktop = Platform.isDesktop
  const urlMentionable: MentionableUrl = {
    type: 'url',
    url: 'https://example.com/article',
  }
  const urlKey = getMentionableKey(serializeMentionable(urlMentionable))

  beforeEach(() => {
    mockUseApp.mockReturnValue({} as App)
  })

  afterEach(() => {
    Platform.isDesktop = originalIsDesktop
  })

  it('returns nothing for url mentionables on desktop', () => {
    Platform.isDesktop = true

    const html = renderPreview({
      displayedMentionableKey: urlKey,
      mentionables: [urlMentionable],
      onConvertUrlToPlainText: jest.fn(),
      onRemoveMentionable: jest.fn(),
    })

    expect(html).toBe('')
  })

  it('renders an inline desktop-only explanation without action buttons in read-only mode on mobile', () => {
    Platform.isDesktop = false

    const html = renderPreview({
      displayedMentionableKey: urlKey,
      mentionables: [urlMentionable],
    })

    expect(html).toContain('smtcmp-chat-user-input-url-mobile-notice')
    expect(html).toContain(
      'URL fetching is only supported on desktop for security reasons.',
    )
    expect(html).not.toContain('Keep as plain text')
    expect(html).not.toContain('Remove')
  })

  it('renders one-click recovery buttons in editable mode on mobile', () => {
    Platform.isDesktop = false

    const html = renderPreview({
      displayedMentionableKey: urlKey,
      mentionables: [urlMentionable],
      onConvertUrlToPlainText: jest.fn(),
      onRemoveMentionable: jest.fn(),
    })

    expect(html).toContain('smtcmp-chat-user-input-url-mobile-notice')
    expect(html).toContain('Keep as plain text')
    expect(html).toContain('Remove')
  })
})
