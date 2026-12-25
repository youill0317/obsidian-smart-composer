import { App, TFile } from 'obsidian'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

import ApplyViewRoot, {
  getDecisionBadgeLabel,
  getPrimaryActionLabel,
} from './ApplyViewRoot'

jest.mock('../modals/ConfirmModal', () => ({
  confirmAsync: jest.fn(async () => true),
}))

jest.mock('../../contexts/app-context', () => ({
  useApp: () =>
    ({
      vault: {
        getAbstractFileByPath: jest.fn(() => null),
        on: jest.fn(() => ({})),
        offref: jest.fn(),
      },
    }) as unknown as App,
}))

function makeTFile(path: string): TFile {
  const file = Object.create(TFile.prototype) as TFile
  Object.assign(file, {
    path,
    name: path.split('/').pop() ?? path,
    stat: { mtime: 1000, ctime: 1000, size: 10 },
  })
  return file
}

describe('ApplyViewRoot helpers', () => {
  it('maps resolved hunk decisions to plain-language badge labels', () => {
    expect(getDecisionBadgeLabel('accepted')).toBe('Used AI Edit')
    expect(getDecisionBadgeLabel('rejected')).toBe('Kept Original')
    expect(getDecisionBadgeLabel('both')).toBe('Kept Both')
  })

  it('switches primary action label based on pending hunks and saving state', () => {
    expect(getPrimaryActionLabel(2, false)).toBe('Apply All Remaining')
    expect(getPrimaryActionLabel(1, false)).toBe('Apply All Remaining')
    expect(getPrimaryActionLabel(0, false)).toBe('Save Changes')
    expect(getPrimaryActionLabel(2, true)).toBe('Saving...')
    expect(getPrimaryActionLabel(0, true)).toBe('Saving...')
  })
})

describe('ApplyViewRoot rendering', () => {
  it('renders plain-language hunk controls and pending count for multi-hunk diffs', () => {
    const html = renderToStaticMarkup(
      createElement(ApplyViewRoot, {
        state: {
          file: makeTFile('Project Notes.md'),
          originalContent:
            'Intro\n\nOld paragraph 1\n\nMiddle\n\nOld paragraph 2',
          newContent: 'Intro\n\nNew paragraph 1\n\nMiddle\n\nNew paragraph 2',
        },
        close: jest.fn(),
      }),
    )

    expect(html).toContain('Applying: Project Notes.md')
    expect(html).toContain('2 of 2 pending')
    expect(html).toContain('Apply All Remaining')
    expect(html).toContain('Discard')
    expect(html).toContain('Use AI Edit')
    expect(html).toContain('Keep Original')
    expect(html).toContain('Keep Both')
    expect(html).not.toContain('Accept Incoming')
    expect(html).not.toContain('Accept Current')
    expect(html).not.toContain('Accept Both')
    expect(html).not.toContain('No changes to apply')
  })

  it('renders No changes to apply empty state and disables save and navigation when content is identical', () => {
    const html = renderToStaticMarkup(
      createElement(ApplyViewRoot, {
        state: {
          file: makeTFile('Project Notes.md'),
          originalContent: 'Unchanged content',
          newContent: 'Unchanged content',
        },
        close: jest.fn(),
      }),
    )

    expect(html).toContain('No changes to apply')
    expect(html).toContain('0 of 0 pending')
    expect(html).toContain('Save Changes')
    expect(html).toContain('Close')
    expect(html).toMatch(
      /<button[^>]*class="smtcmp-apply-primary-btn"[^>]*disabled=""/,
    )
    expect(html).toMatch(
      /<button[^>]*disabled=""[^>]*aria-label="Previous pending hunk"/,
    )
    expect(html).toMatch(
      /<button[^>]*disabled=""[^>]*aria-label="Next pending hunk"/,
    )
  })
})
