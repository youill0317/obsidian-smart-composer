import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { Platform, TFile } from 'obsidian'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

import { useApp } from '../../../contexts/app-context'
import {
  Mentionable,
  MentionableBlock,
  MentionableCurrentFile,
  MentionableFile,
  MentionableUrl,
} from '../../../types/mentionable'
import {
  getMentionableKey,
  serializeMentionable,
} from '../../../utils/chat/mentionable'

import { MentionableContentPreview } from './MentionableContentPreview'

jest.mock('../../../contexts/app-context', () => ({
  useApp: jest.fn(),
}))

const mockObsidianMarkdown = jest.fn(
  ({
    content,
    sourcePath,
  }: {
    content: string
    scale?: string
    sourcePath?: string
  }) =>
    createElement(
      'div',
      {
        'data-testid': 'obsidian-markdown',
        'data-source-path': sourcePath ?? '',
      },
      content,
    ),
)

jest.mock('../ObsidianMarkdown', () => ({
  ObsidianMarkdown: (props: {
    content: string
    scale?: string
    sourcePath?: string
  }) => mockObsidianMarkdown(props),
}))

const mockUseApp = useApp as jest.Mock

function createMockFile(path: string): TFile {
  const file = Object.create(TFile.prototype) as TFile
  Object.assign(file, { path })
  return file
}

function renderPreview(
  props: Parameters<typeof MentionableContentPreview>[0],
  cachedContent?: string,
) {
  const queryClient = new QueryClient()
  if (cachedContent !== undefined) {
    queryClient.setQueryData(
      [
        'file',
        props.displayedMentionableKey,
        props.mentionables.map((m) =>
          getMentionableKey(serializeMentionable(m)),
        ),
      ],
      cachedContent,
    )
  }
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
    mockUseApp.mockReturnValue({})
    mockObsidianMarkdown.mockClear()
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

describe('MentionableContentPreview sourcePath forwarding', () => {
  beforeEach(() => {
    mockUseApp.mockReturnValue({})
    mockObsidianMarkdown.mockClear()
  })

  it('passes file.path as sourcePath for file mentionables', () => {
    const fileMentionable: MentionableFile = {
      type: 'file',
      file: createMockFile('notes/project/overview.md'),
    }
    const key = getMentionableKey(serializeMentionable(fileMentionable))

    const html = renderPreview(
      {
        displayedMentionableKey: key,
        mentionables: [fileMentionable],
      },
      '[[./details.md]]',
    )

    expect(html).toContain('data-source-path="notes/project/overview.md"')
    expect(mockObsidianMarkdown).toHaveBeenCalledWith({
      content: '[[./details.md]]',
      scale: 'xs',
      sourcePath: 'notes/project/overview.md',
    })
  })

  it('passes file.path as sourcePath for current-file mentionables and handles null file safely', () => {
    const currentFileMentionable: MentionableCurrentFile = {
      type: 'current-file',
      file: createMockFile('daily/2026-12-28.md'),
    }
    const key = getMentionableKey(serializeMentionable(currentFileMentionable))

    renderPreview(
      {
        displayedMentionableKey: key,
        mentionables: [currentFileMentionable],
      },
      'Current note content',
    )

    expect(mockObsidianMarkdown).toHaveBeenCalledWith({
      content: 'Current note content',
      scale: 'xs',
      sourcePath: 'daily/2026-12-28.md',
    })

    mockObsidianMarkdown.mockClear()
    const emptyCurrentFile: Mentionable = {
      type: 'current-file',
      file: null,
    }
    const emptyKey = getMentionableKey(serializeMentionable(emptyCurrentFile))

    renderPreview(
      {
        displayedMentionableKey: emptyKey,
        mentionables: [emptyCurrentFile],
      },
      'Fallback content',
    )

    expect(mockObsidianMarkdown).toHaveBeenCalledWith({
      content: 'Fallback content',
      scale: 'xs',
      sourcePath: undefined,
    })
  })

  it('passes file.path as sourcePath for block mentionables', () => {
    const blockMentionable: MentionableBlock = {
      type: 'block',
      file: createMockFile('docs/architecture.md'),
      content: 'See ![[diagram.png]]',
      startLine: 5,
      endLine: 10,
    }
    const key = getMentionableKey(serializeMentionable(blockMentionable))

    const html = renderPreview(
      {
        displayedMentionableKey: key,
        mentionables: [blockMentionable],
      },
      'See ![[diagram.png]]',
    )

    expect(html).toContain('data-source-path="docs/architecture.md"')
    expect(mockObsidianMarkdown).toHaveBeenCalledWith({
      content: 'See ![[diagram.png]]',
      scale: 'xs',
      sourcePath: 'docs/architecture.md',
    })
  })
})
