import { Platform, TFile, TFolder } from 'obsidian'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

import { useSettings } from '../../../contexts/settings-context'
import { Mentionable } from '../../../types/mentionable'

import MentionableBadge from './MentionableBadge'

jest.mock('../../../contexts/settings-context', () => ({
  useSettings: jest.fn(),
}))

const mockUseSettings = useSettings as jest.Mock

const mockFile = { name: 'notes.md', path: 'notes.md' } as TFile
const mockPdf = { name: 'paper.pdf', path: 'papers/paper.pdf' } as TFile
const mockFolder = { name: 'projects', path: 'projects' } as TFolder

describe('MentionableBadge static variants', () => {
  const originalIsDesktop = Platform.isDesktop

  beforeEach(() => {
    Platform.isDesktop = true
    mockUseSettings.mockReset()
  })

  afterEach(() => {
    Platform.isDesktop = originalIsDesktop
  })
  const cases: {
    name: string
    mentionable: Mentionable
    expectedLabel: string
    expectedSuffix?: string
    expectedDeleteAriaLabel: string
  }[] = [
    {
      name: 'file',
      mentionable: { type: 'file', file: mockFile },
      expectedLabel: 'notes.md',
      expectedDeleteAriaLabel: 'Remove notes.md',
    },
    {
      name: 'folder',
      mentionable: { type: 'folder', folder: mockFolder },
      expectedLabel: 'projects',
      expectedDeleteAriaLabel: 'Remove projects',
    },
    {
      name: 'vault',
      mentionable: { type: 'vault' },
      expectedLabel: 'Vault',
      expectedDeleteAriaLabel: 'Remove Vault',
    },
    {
      name: 'block',
      mentionable: {
        type: 'block',
        file: mockFile,
        content: 'hello',
        startLine: 10,
        endLine: 25,
      },
      expectedLabel: 'notes.md',
      expectedSuffix: ' (10:25)',
      expectedDeleteAriaLabel: 'Remove notes.md (10:25)',
    },
    {
      name: 'url',
      mentionable: { type: 'url', url: 'https://example.com' },
      expectedLabel: 'https://example.com',
      expectedDeleteAriaLabel: 'Remove https://example.com',
    },
    {
      name: 'image',
      mentionable: {
        type: 'image',
        name: 'diagram.png',
        mimeType: 'image/png',
        data: 'abc',
      },
      expectedLabel: 'diagram.png',
      expectedDeleteAriaLabel: 'Remove diagram.png',
    },
    {
      name: 'tag',
      mentionable: { type: 'tag', tag: '#project/alpha' },
      expectedLabel: '#project/alpha',
      expectedDeleteAriaLabel: 'Remove #project/alpha',
    },
    {
      name: 'pdf',
      mentionable: { type: 'pdf', file: mockPdf },
      expectedLabel: 'paper.pdf',
      expectedDeleteAriaLabel: 'Remove paper.pdf',
    },
  ]

  it.each(cases)(
    'renders expected label, suffix, icon, and delete button for $name',
    ({
      mentionable,
      expectedLabel,
      expectedSuffix,
      expectedDeleteAriaLabel,
    }) => {
      const html = renderToStaticMarkup(
        createElement(MentionableBadge, {
          mentionable,
          onClick: () => {},
          onDelete: () => {},
          isFocused: false,
        }),
      )

      expect(html).toContain(
        '<span class="smtcmp-chat-user-input-file-badge-name">',
      )
      expect(html).toContain('class="lucide lucide-')
      expect(html).toContain('smtcmp-chat-user-input-file-badge-name-icon')
      expect(html).toContain('aria-hidden="true"')
      expect(html).toContain(`<span>${expectedLabel}</span>`)
      expect(html).toContain(
        `class="smtcmp-chat-user-input-file-badge-delete" aria-label="${expectedDeleteAriaLabel}"`,
      )

      if (expectedSuffix) {
        expect(html).toContain(
          `<span class="smtcmp-chat-user-input-file-badge-name-suffix">${expectedSuffix}</span>`,
        )
      } else {
        expect(html).not.toContain(
          'smtcmp-chat-user-input-file-badge-name-suffix',
        )
      }
    },
  )

  it('applies focused class and aria-pressed when isFocused is true', () => {
    const html = renderToStaticMarkup(
      createElement(MentionableBadge, {
        mentionable: { type: 'file', file: mockFile },
        onClick: () => {},
        onDelete: () => {},
        isFocused: true,
      }),
    )

    expect(html).toContain('smtcmp-chat-user-input-file-badge-focused')
    expect(html).toContain('aria-pressed="true"')
  })

  it('omits delete button when readOnly is true', () => {
    const html = renderToStaticMarkup(
      createElement(MentionableBadge, {
        mentionable: { type: 'vault' },
        onClick: () => {},
        onDelete: () => {},
        readOnly: true,
      }),
    )

    expect(html).not.toContain('smtcmp-chat-user-input-file-badge-delete')
  })

  it('renders muted desktop-only styling and accessible label for url badges on mobile', () => {
    Platform.isDesktop = false

    const html = renderToStaticMarkup(
      createElement(MentionableBadge, {
        mentionable: { type: 'url', url: 'https://example.com' },
        onClick: () => {},
        onDelete: () => {},
        isFocused: false,
      }),
    )

    expect(html).toContain('aria-label="https://example.com (Desktop only)"')
    expect(html).toContain(
      '<span class="smtcmp-excluded-content">https://example.com</span>',
    )
    expect(html).toContain(
      '<span class="smtcmp-chat-user-input-file-badge-name-suffix smtcmp-excluded-content"> (Desktop only)</span>',
    )

    const readOnlyHtml = renderToStaticMarkup(
      createElement(MentionableBadge, {
        mentionable: { type: 'url', url: 'https://example.com' },
        onClick: () => {},
        readOnly: true,
      }),
    )

    expect(readOnlyHtml).toContain(
      'aria-label="https://example.com (Desktop only)"',
    )
    expect(readOnlyHtml).toContain('smtcmp-excluded-content')
    expect(readOnlyHtml).not.toContain(
      'smtcmp-chat-user-input-file-badge-delete',
    )
  })

  it('does not apply desktop-only styling to non-url badges on mobile', () => {
    Platform.isDesktop = false

    const html = renderToStaticMarkup(
      createElement(MentionableBadge, {
        mentionable: { type: 'file', file: mockFile },
        onClick: () => {},
        onDelete: () => {},
      }),
    )

    expect(html).not.toContain('smtcmp-excluded-content')
    expect(html).not.toContain('Desktop only')
  })
})
