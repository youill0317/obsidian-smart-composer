import { App, HeadingCache, TFile } from 'obsidian'

import { extractHeadingSection } from './heading'

function makeHeading(
  heading: string,
  level: number,
  line: number,
): HeadingCache {
  return {
    heading,
    level,
    position: {
      start: { line, col: 0, offset: 0 },
      end: { line, col: heading.length, offset: heading.length },
    },
  }
}

function createMockApp(content: string, headings?: HeadingCache[]): App {
  return {
    vault: {
      cachedRead: jest.fn(async () => content),
    },
    workspace: {
      getLeavesOfType: jest.fn(() => []),
    },
    metadataCache: {
      getFileCache: jest.fn(() => (headings ? { headings } : null)),
    },
  } as unknown as App
}

describe('extractHeadingSection', () => {
  const sampleNote = [
    '# Project Plan',
    'Intro line.',
    '',
    '## Goals',
    'Primary goal.',
    '',
    '### Sub-goal',
    'Nested detail under Goals.',
    '',
    '## Timeline',
    'Q1 milestone.',
    '',
    '# Appendix',
    'Extra references.',
  ].join('\n')

  const sampleHeadings: HeadingCache[] = [
    makeHeading('Project Plan', 1, 0),
    makeHeading('Goals', 2, 3),
    makeHeading('Sub-goal', 3, 6),
    makeHeading('Timeline', 2, 9),
    makeHeading('Appendix', 1, 12),
  ]

  const mockFile = { path: 'ProjectPlan.md', name: 'ProjectPlan.md' } as TFile

  it('slices from the matched heading to the line before the next equal-or-higher heading', async () => {
    const app = createMockApp(sampleNote, sampleHeadings)

    const result = await extractHeadingSection(app, mockFile, 'Goals', 2, 4)

    expect(result).toEqual({
      found: true,
      content: [
        '## Goals',
        'Primary goal.',
        '',
        '### Sub-goal',
        'Nested detail under Goals.',
      ].join('\n'),
      startLine: 4,
      endLine: 9,
    })
  })

  it('stops at a higher-level heading (e.g. H2 followed by H1)', async () => {
    const app = createMockApp(sampleNote, sampleHeadings)

    const result = await extractHeadingSection(app, mockFile, 'Timeline', 2, 10)

    expect(result).toEqual({
      found: true,
      content: ['## Timeline', 'Q1 milestone.'].join('\n'),
      startLine: 10,
      endLine: 12,
    })
  })

  it('slices through end of file when no subsequent equal-or-higher heading exists', async () => {
    const app = createMockApp(sampleNote, sampleHeadings)

    const result = await extractHeadingSection(app, mockFile, 'Appendix', 1, 13)

    expect(result).toEqual({
      found: true,
      content: ['# Appendix', 'Extra references.'].join('\n'),
      startLine: 13,
      endLine: 14,
    })
  })

  it('handles moved headings when the line number changed since mention creation', async () => {
    const app = createMockApp(sampleNote, sampleHeadings)

    // Originally recorded at line 20, now moved to line 10
    const result = await extractHeadingSection(app, mockFile, 'Timeline', 2, 20)

    expect(result.found).toBe(true)
    if (result.found) {
      expect(result.content).toBe('## Timeline\nQ1 milestone.')
      expect(result.startLine).toBe(10)
    }
  })

  it('disambiguates duplicate headings using startLine', async () => {
    const noteWithDuplicates = [
      '# Section A',
      '## Notes',
      'Notes for A.',
      '# Section B',
      '## Notes',
      'Notes for B.',
    ].join('\n')
    const duplicateHeadings = [
      makeHeading('Section A', 1, 0),
      makeHeading('Notes', 2, 1),
      makeHeading('Section B', 1, 3),
      makeHeading('Notes', 2, 4),
    ]
    const app = createMockApp(noteWithDuplicates, duplicateHeadings)

    const result = await extractHeadingSection(app, mockFile, 'Notes', 2, 5)

    expect(result.found).toBe(true)
    if (result.found) {
      expect(result.content).toBe('## Notes\nNotes for B.')
      expect(result.startLine).toBe(5)
    }
  })

  it('returns a graceful notice when a heading has been renamed or deleted', async () => {
    const app = createMockApp(sampleNote, sampleHeadings)

    const result = await extractHeadingSection(
      app,
      mockFile,
      'Deleted Heading',
      2,
      4,
    )

    expect(result).toEqual({
      found: false,
      notice: '[Heading "#Deleted Heading" was not found in ProjectPlan.md]',
    })
  })
})
