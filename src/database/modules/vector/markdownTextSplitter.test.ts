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

  it('splits CJK text via character fallback with overlap and preserves line numbers', () => {
    const cjk = '甲乙丙丁戊己庚辛壬癸子丑寅卯辰巳午未申酉戌亥'
    const splitter = new MarkdownTextSplitter({
      chunkSize: 10,
      chunkOverlap: 3,
    })

    const chunks = splitter.splitWithLines(cjk)
    expect(chunks).toEqual([
      { content: '甲乙丙丁戊己庚辛壬癸', startLine: 1, endLine: 1 },
      { content: '辛壬癸子丑寅卯辰巳午', startLine: 1, endLine: 1 },
      { content: '辰巳午未申酉戌亥', startLine: 1, endLine: 1 },
    ])
  })

  it('handles large CJK character fallback with overlap across compaction boundary', () => {
    const unit = '天地玄黄宇宙洪荒日月盈昃辰宿列张'
    const longCjk = unit.repeat(200) // 3200 chars, exercises headIdx compaction
    const splitter = new MarkdownTextSplitter({
      chunkSize: 100,
      chunkOverlap: 20,
    })

    const chunks = splitter.splitWithLines(longCjk)
    expect(chunks.length).toBeGreaterThan(35)
    expect(chunks[0]).toEqual({
      content: longCjk.slice(0, 100),
      startLine: 1,
      endLine: 1,
    })
    expect(chunks[1]).toEqual({
      content: longCjk.slice(80, 180),
      startLine: 1,
      endLine: 1,
    })
    expect(chunks[chunks.length - 1].content.endsWith(unit)).toBe(true)
    for (const chunk of chunks) {
      expect(chunk.startLine).toBe(1)
      expect(chunk.endLine).toBe(1)
    }
  })

  it('supports keepSeparator: false when splitting and rejoining', () => {
    const markdown = [
      'First paragraph line.',
      '',
      'Second paragraph line.',
      '',
      'Third paragraph line.',
    ].join('\n')

    const splitter = new MarkdownTextSplitter({
      chunkSize: 30,
      chunkOverlap: 0,
      keepSeparator: false,
    })

    const chunks = splitter.splitWithLines(markdown)
    expect(chunks).toEqual([
      { content: 'First paragraph line.', startLine: 1, endLine: 1 },
      { content: 'Second paragraph line.', startLine: 3, endLine: 3 },
      { content: 'Third paragraph line.', startLine: 5, endLine: 5 },
    ])
  })

  it('tracks distinct 1-based line numbers for repeated identical chunks', () => {
    const markdown = [
      'Repeated section content.',
      '',
      'Repeated section content.',
      '',
      'Repeated section content.',
    ].join('\n')

    const splitter = new MarkdownTextSplitter({
      chunkSize: 30,
      chunkOverlap: 0,
    })

    const chunks = splitter.splitWithLines(markdown)
    expect(chunks).toEqual([
      { content: 'Repeated section content.', startLine: 1, endLine: 1 },
      { content: 'Repeated section content.', startLine: 3, endLine: 3 },
      { content: 'Repeated section content.', startLine: 5, endLine: 5 },
    ])
  })

  it('tracks multi-line overlap startLine and endLine accurately across paragraphs', () => {
    const markdown = [
      'Alpha 1',
      'Alpha 2',
      '',
      'Beta 1',
      'Beta 2',
      '',
      'Gamma 1',
      'Gamma 2',
    ].join('\n')

    const splitter = new MarkdownTextSplitter({
      chunkSize: 35,
      chunkOverlap: 18,
    })

    const chunks = splitter.splitWithLines(markdown)
    expect(chunks).toEqual([
      {
        content: 'Alpha 1\nAlpha 2\n\nBeta 1\nBeta 2',
        startLine: 1,
        endLine: 5,
      },
      {
        content: 'Beta 1\nBeta 2\n\nGamma 1\nGamma 2',
        startLine: 4,
        endLine: 8,
      },
    ])
  })
})
