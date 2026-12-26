import { MarkdownTextSplitter } from './markdownTextSplitter'

describe('MarkdownTextSplitter', () => {
  it('throws when chunkOverlap is greater than or equal to chunkSize', () => {
    expect(() => new MarkdownTextSplitter({ chunkSize: 200 })).toThrow(
      'Cannot have chunkOverlap >= chunkSize',
    )
    expect(() => new MarkdownTextSplitter({ chunkSize: 100 })).toThrow(
      'Cannot have chunkOverlap >= chunkSize',
    )
    expect(
      () => new MarkdownTextSplitter({ chunkSize: 50, chunkOverlap: 50 }),
    ).toThrow('Cannot have chunkOverlap >= chunkSize')
  })

  it('returns no chunks for empty or whitespace-only input', () => {
    const splitter = new MarkdownTextSplitter({
      chunkSize: 100,
      chunkOverlap: 20,
    })

    expect(splitter.splitWithLines('')).toEqual([])
    expect(splitter.splitWithLines('   \n\n\t  \n')).toEqual([])
  })

  it('splits along Markdown headings in level order while keeping headings', () => {
    const markdown = [
      '# Document Title',
      'Intro paragraph with enough text to fill part of the chunk.',
      '## Section One',
      'Body of section one with details.',
      '## Section Two',
      'Body of section two with more details.',
    ].join('\n')

    const splitter = new MarkdownTextSplitter({
      chunkSize: 120,
      chunkOverlap: 0,
    })

    const chunks = splitter.splitWithLines(markdown)
    expect(chunks).toEqual([
      {
        content:
          '# Document Title\nIntro paragraph with enough text to fill part of the chunk.',
        startLine: 1,
        endLine: 2,
      },
      {
        content:
          '## Section One\nBody of section one with details.\n## Section Two\nBody of section two with more details.',
        startLine: 3,
        endLine: 6,
      },
    ])
  })

  it('splits at fenced code block boundaries before horizontal rules or paragraphs', () => {
    const markdown = [
      'Intro text before code.',
      '```ts',
      'const a = 1',
      'const b = 2',
      '```',
      '',
      'Text after the first fenced block.',
    ].join('\n')

    const splitter = new MarkdownTextSplitter({
      chunkSize: 60,
      chunkOverlap: 0,
    })

    const chunks = splitter.splitWithLines(markdown)
    expect(chunks).toEqual([
      {
        content: 'Intro text before code.\n```ts\nconst a = 1\nconst b = 2',
        startLine: 1,
        endLine: 4,
      },
      {
        content: '```\n\nText after the first fenced block.',
        startLine: 5,
        endLine: 7,
      },
    ])
  })

  it('splits along horizontal rules (***, ---, ___)', () => {
    const markdown = [
      'First block of content here.',
      '',
      '---',
      '',
      'Second block of content here.',
      '',
      '***',
      '',
      'Third block of content here.',
      '',
      '___',
      '',
      'Fourth block of content here.',
    ].join('\n')

    const splitter = new MarkdownTextSplitter({
      chunkSize: 55,
      chunkOverlap: 0,
    })

    const chunks = splitter.splitWithLines(markdown)
    expect(chunks.length).toBeGreaterThanOrEqual(4)
    expect(chunks[0]).toEqual({
      content: 'First block of content here.',
      startLine: 1,
      endLine: 1,
    })
    expect(chunks[1].content).toContain('Second block of content here.')
    expect(chunks[2].content).toContain('Third block of content here.')
    expect(chunks[3].content).toContain('Fourth block of content here.')
  })

  it('falls back to paragraphs, lines, spaces, and characters for oversized spans', () => {
    const longToken = 'a'.repeat(45)
    const splitter = new MarkdownTextSplitter({
      chunkSize: 20,
      chunkOverlap: 5,
    })

    const chunks = splitter.splitWithLines(longToken)
    expect(chunks).toEqual([
      { content: 'a'.repeat(20), startLine: 1, endLine: 1 },
      { content: 'a'.repeat(20), startLine: 1, endLine: 1 },
      { content: 'a'.repeat(15), startLine: 1, endLine: 1 },
    ])
  })

  it('tracks 1-based startLine and endLine with leading blank lines and overlapping chunks', () => {
    const markdown = [
      '',
      '',
      'Line 3 alpha',
      'Line 4 beta',
      'Line 5 gamma',
      'Line 6 delta',
      'Line 7 epsilon',
      'Line 8 zeta',
    ].join('\n')

    const splitter = new MarkdownTextSplitter({
      chunkSize: 38,
      chunkOverlap: 15,
    })

    const chunks = splitter.splitWithLines(markdown)
    expect(chunks).toEqual([
      {
        content: 'Line 3 alpha\nLine 4 beta',
        startLine: 3,
        endLine: 4,
      },
      {
        content: 'Line 4 beta\nLine 5 gamma\nLine 6 delta',
        startLine: 4,
        endLine: 6,
      },
      {
        content: 'Line 6 delta\nLine 7 epsilon',
        startLine: 6,
        endLine: 7,
      },
      {
        content: 'Line 7 epsilon\nLine 8 zeta',
        startLine: 7,
        endLine: 8,
      },
    ])
  })
})
