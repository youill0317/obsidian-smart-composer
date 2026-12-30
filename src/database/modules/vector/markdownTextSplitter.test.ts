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

  it('preserves exact splitting on self-overlapping separators like \\n\\n\\n and consecutive spaces', () => {
    const tripleNewline = [
      'First paragraph text.',
      '',
      '',
      'Second paragraph text.',
      '',
      '',
      '',
      'Third paragraph text.',
    ].join('\n')

    const splitter = new MarkdownTextSplitter({
      chunkSize: 32,
      chunkOverlap: 6,
    })

    expect(splitter.splitWithLines(tripleNewline)).toEqual(
      baselineSplitWithLines(tripleNewline, {
        chunkSize: 32,
        chunkOverlap: 6,
      }),
    )

    const consecutiveSpaces = 'alpha     beta     gamma     delta     epsilon'
    const spaceSplitter = new MarkdownTextSplitter({
      chunkSize: 18,
      chunkOverlap: 5,
    })

    expect(spaceSplitter.splitWithLines(consecutiveSpaces)).toEqual(
      baselineSplitWithLines(consecutiveSpaces, {
        chunkSize: 18,
        chunkOverlap: 5,
      }),
    )
  })

  it('trims non-ASCII whitespace accurately while preserving line numbers', () => {
    const markdown = [
      '\uFEFF\u3000',
      '\u3000# Heading with BOM and ideographic spaces\u3000',
      '\u00A0First line of body.\u00A0',
      '',
      '\u3000Second paragraph with full-width spaces.\uFEFF',
    ].join('\n')

    const splitter = new MarkdownTextSplitter({
      chunkSize: 60,
      chunkOverlap: 10,
    })

    expect(splitter.splitWithLines(markdown)).toEqual(
      baselineSplitWithLines(markdown, {
        chunkSize: 60,
        chunkOverlap: 10,
      }),
    )
    expect(splitter.splitWithLines('\u3000\uFEFF\u00A0\n\u3000')).toEqual([])
  })

  it('keeps splitText consistent with splitWithLines for both keepSeparator modes', () => {
    const markdown = [
      '# Title',
      'First paragraph.',
      '',
      '## Section',
      'Second paragraph with more words to trigger splitting.',
      '',
      'Third paragraph.',
    ].join('\n')

    for (const keepSeparator of [true, false]) {
      const splitter = new MarkdownTextSplitter({
        chunkSize: 45,
        chunkOverlap: 10,
        keepSeparator,
      })
      const withLines = splitter.splitWithLines(markdown)
      expect(splitter.splitText(markdown)).toEqual(
        withLines.map((chunk) => chunk.content),
      )
      expect(withLines).toEqual(
        baselineSplitWithLines(markdown, {
          chunkSize: 45,
          chunkOverlap: 10,
          keepSeparator,
        }),
      )
    }
  })

  it('matches baseline output byte-identically on prose, daily log, 125 KB single-line, and CJK fixtures', () => {
    const prose = Array.from({ length: 12 }, (_, idx) =>
      [
        `## Section ${idx + 1}`,
        `Paragraph A in section ${idx + 1} with realistic prose about Obsidian vault indexing, vector search, and chunk overlap.`,
        '',
        '```ts',
        `export const value${idx} = ${idx}`,
        '```',
        '',
        `Paragraph B in section ${idx + 1} concluding the section.`,
      ].join('\n'),
    ).join('\n\n')

    const dailyLog = Array.from({ length: 60 }, (_, idx) => {
      const hour = String(8 + (idx % 12)).padStart(2, '0')
      const min = String((idx * 7) % 60).padStart(2, '0')
      return `- ${hour}:${min} Worked on task #${idx + 1} with notes and follow-ups.`
    }).join('\n')

    const singleLine125KB =
      'word '.repeat(25_000) + 'tail_token_without_spaces_1234567890'

    const largeCjk =
      '天地玄黄宇宙洪荒日月盈昃辰宿列张寒来暑往秋收冬藏闰余成岁律吕调阳'.repeat(
        180,
      )

    const fixtures = [
      { name: 'prose', text: prose, chunkSize: 300, chunkOverlap: 60 },
      { name: 'dailyLog', text: dailyLog, chunkSize: 250, chunkOverlap: 50 },
      {
        name: 'singleLine125KB',
        text: singleLine125KB,
        chunkSize: 1000,
        chunkOverlap: 200,
      },
      { name: 'largeCjk', text: largeCjk, chunkSize: 500, chunkOverlap: 100 },
    ]

    for (const fixture of fixtures) {
      const splitter = new MarkdownTextSplitter({
        chunkSize: fixture.chunkSize,
        chunkOverlap: fixture.chunkOverlap,
      })
      const actual = splitter.splitWithLines(fixture.text)
      const expected = baselineSplitWithLines(fixture.text, {
        chunkSize: fixture.chunkSize,
        chunkOverlap: fixture.chunkOverlap,
      })
      expect(actual).toEqual(expected)
      expect(splitter.splitText(fixture.text)).toEqual(
        expected.map((c) => c.content),
      )
    }
  })

  it('matches baseline output byte-identically on large structured heading documents with missing intermediate separators', () => {
    const buildStructuredDoc = (sections: number, includeLateH3: boolean) =>
      Array.from({ length: sections }, (_, idx) =>
        [
          `## Section ${idx + 1}`,
          `Paragraph 1 of section ${idx + 1}: ${'Lorem ipsum dolor sit amet, consectetur adipiscing elit. '.repeat(10)}`,
          '',
          `Paragraph 2 of section ${idx + 1}: ${'Sed do eiusmod tempor incididunt ut labore et dolore magna aliqua. '.repeat(10)}`,
          '',
          `Paragraph 3 of section ${idx + 1}: ${'Ut enim ad minim veniam, quis nostrud exercitation ullamco laboris. '.repeat(10)}`,
          ...(includeLateH3 && idx === sections - 1
            ? [
                '### Final Subsection',
                'Closing content under a late h3 heading.',
              ]
            : []),
        ].join('\n'),
      ).join('\n')

    const splitter = new MarkdownTextSplitter({
      chunkSize: 1000,
      chunkOverlap: 200,
    })

    for (const includeLateH3 of [false, true]) {
      const doc = buildStructuredDoc(60, includeLateH3)
      const actual = splitter.splitWithLines(doc)
      const expected = baselineSplitWithLines(doc, {
        chunkSize: 1000,
        chunkOverlap: 200,
      })
      expect(actual).toEqual(expected)
      expect(splitter.splitText(doc)).toEqual(expected.map((c) => c.content))
    }
  })

  it('handles separators straddling recursive span boundaries accurately', () => {
    const doc = [
      '## Alpha',
      'a'.repeat(45),
      '',
      '---',
      '',
      '## Beta',
      'b'.repeat(45),
      '',
      '***',
      '',
      'c'.repeat(45),
    ].join('\n')

    const splitter = new MarkdownTextSplitter({
      chunkSize: 50,
      chunkOverlap: 10,
    })

    const actual = splitter.splitWithLines(doc)
    const expected = baselineSplitWithLines(doc, {
      chunkSize: 50,
      chunkOverlap: 10,
    })
    expect(actual).toEqual(expected)
  })
})

const BASELINE_SEPARATORS = [
  '\n## ',
  '\n### ',
  '\n#### ',
  '\n##### ',
  '\n###### ',
  '```\n\n',
  '\n\n***\n\n',
  '\n\n---\n\n',
  '\n\n___\n\n',
  '\n\n',
  '\n',
  ' ',
  '',
]

function baselineCountNewLines(
  text: string,
  start?: number,
  end?: number,
): number {
  const from = start ?? 0
  const to = end ?? text.length
  if (from >= to) return 0
  let count = 0
  let pos = text.indexOf('\n', from)
  while (pos !== -1 && pos < to) {
    count += 1
    pos = text.indexOf('\n', pos + 1)
  }
  return count
}

function baselineSplitText(
  text: string,
  options: { chunkSize: number; chunkOverlap: number; keepSeparator?: boolean },
): string[] {
  const { chunkSize, chunkOverlap, keepSeparator = true } = options

  const mergeSplits = (splits: string[], separator: string): string[] => {
    const docs: string[] = []
    const currentDoc: string[] = []
    let headIdx = 0
    let total = 0

    for (const d of splits) {
      const len = d.length
      const activeCount = currentDoc.length - headIdx
      if (total + len + activeCount * separator.length > chunkSize) {
        if (activeCount > 0) {
          const doc = (headIdx === 0 ? currentDoc : currentDoc.slice(headIdx))
            .join(separator)
            .trim()
          if (doc !== '') {
            docs.push(doc)
          }
          while (
            headIdx < currentDoc.length &&
            (total > chunkOverlap ||
              (total + len + (currentDoc.length - headIdx) * separator.length >
                chunkSize &&
                total > 0))
          ) {
            total -= currentDoc[headIdx].length
            headIdx += 1
          }
        }
      }
      currentDoc.push(d)
      total += len
    }

    if (headIdx < currentDoc.length) {
      const doc = (headIdx === 0 ? currentDoc : currentDoc.slice(headIdx))
        .join(separator)
        .trim()
      if (doc !== '') {
        docs.push(doc)
      }
    }
    return docs
  }

  const splitRecursive = (input: string, separators: string[]): string[] => {
    const finalChunks: string[] = []
    let separator = separators[separators.length - 1]
    let newSeparators: string[] | undefined

    for (let i = 0; i < separators.length; i += 1) {
      const s = separators[i]
      if (s === '') {
        separator = s
        break
      }
      if (input.includes(s)) {
        separator = s
        newSeparators = separators.slice(i + 1)
        break
      }
    }

    let splits: string[]
    if (separator) {
      if (keepSeparator) {
        const escaped = separator.replace(/[/\-\\^$*+?.()|[\]{}]/g, '\\$&')
        splits = input.split(new RegExp(`(?=${escaped})`))
      } else {
        splits = input.split(separator)
      }
    } else {
      splits = input.split('')
    }
    splits = splits.filter((s) => s !== '')

    let goodSplits: string[] = []
    const joinSeparator = keepSeparator ? '' : separator

    for (const s of splits) {
      if (s.length < chunkSize) {
        goodSplits.push(s)
      } else {
        if (goodSplits.length > 0) {
          finalChunks.push(...mergeSplits(goodSplits, joinSeparator))
          goodSplits = []
        }
        if (!newSeparators) {
          finalChunks.push(s)
        } else {
          finalChunks.push(...splitRecursive(s, newSeparators))
        }
      }
    }
    if (goodSplits.length > 0) {
      finalChunks.push(...mergeSplits(goodSplits, joinSeparator))
    }
    return finalChunks
  }

  return splitRecursive(text, BASELINE_SEPARATORS)
}

function baselineSplitWithLines(
  text: string,
  options: { chunkSize: number; chunkOverlap: number; keepSeparator?: boolean },
): Array<{ content: string; startLine: number; endLine: number }> {
  const chunks: Array<{ content: string; startLine: number; endLine: number }> =
    []
  let lineCounterIndex = 1
  let prevChunk: string | null = null
  let indexPrevChunk = -1

  for (const chunk of baselineSplitText(text, options)) {
    const indexChunk = text.indexOf(chunk, indexPrevChunk + 1)
    if (prevChunk === null) {
      lineCounterIndex += baselineCountNewLines(text, 0, indexChunk)
    } else {
      const indexEndPrevChunk = indexPrevChunk + prevChunk.length
      if (indexEndPrevChunk < indexChunk) {
        lineCounterIndex += baselineCountNewLines(
          text,
          indexEndPrevChunk,
          indexChunk,
        )
      } else if (indexEndPrevChunk > indexChunk) {
        lineCounterIndex -= baselineCountNewLines(
          text,
          indexChunk,
          indexEndPrevChunk,
        )
      }
    }
    const newLinesCount = baselineCountNewLines(chunk)
    chunks.push({
      content: chunk,
      startLine: lineCounterIndex,
      endLine: lineCounterIndex + newLinesCount,
    })
    lineCounterIndex += newLinesCount
    prevChunk = chunk
    indexPrevChunk = indexChunk
  }

  return chunks
}
