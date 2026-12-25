import { isReferenceBlock, parseTagContents } from './parse-tag-content'

it('exposes only proposed edits outside reasoning to Apply', () => {
  const parsed =
    parseTagContents(`<think><smtcmp_block filename="draft.md">discard</smtcmp_block></think>
<smtcmp_block filename="note.md" language="markdown">
# Updated
</smtcmp_block>`)

  expect(parsed.filter((part) => part.type === 'smtcmp_block')).toMatchObject([
    { filename: 'note.md', content: '# Updated' },
  ])
})

it('distinguishes a file citation from a proposed edit', () => {
  const [quote, edit] = parseTagContents(
    '<smtcmp_block filename="note.md" startLine="2" endLine="5"></smtcmp_block>' +
      '<smtcmp_block filename="note.md">New text</smtcmp_block>',
  )
  expect(isReferenceBlock(quote)).toBe(true)
  expect(isReferenceBlock(edit)).toBe(false)
})

it('returns an empty array for empty input', () => {
  expect(parseTagContents('')).toEqual([])
})

it('preserves plain markdown, code fences, non-custom HTML, and angle brackets', () => {
  const markdown =
    '\n## Notes\n\nSee [[Project]] where a < b and <span>raw html</span>.\n\n```ts\nconst x: Array<string> = ["<div>"]\n```\n'
  expect(parseTagContents(markdown)).toEqual([
    {
      type: 'string',
      content:
        '## Notes\n\nSee [[Project]] where a < b and <span>raw html</span>.\n\n```ts\nconst x: Array<string> = ["<div>"]\n```',
    },
  ])
})

it('keeps non-matching tag prefixes as plain text', () => {
  const input =
    '<thinking>not reasoning</thinking> <smtcmp_block_extra>plain</smtcmp_block_extra>'
  expect(parseTagContents(input)).toEqual([{ type: 'string', content: input }])
})

it('parses think blocks, omits empty think blocks, and keeps nested smtcmp_block as raw reasoning', () => {
  const input = [
    '<think></think>',
    'Intro',
    '<THINK>',
    'Consider <smtcmp_block filename="draft.md">draft</smtcmp_block>',
    '</THINK>',
    'Outro',
  ].join('\n')

  expect(parseTagContents(input)).toEqual([
    { type: 'string', content: 'Intro' },
    {
      type: 'think',
      content:
        'Consider <smtcmp_block filename="draft.md">draft</smtcmp_block>',
    },
    { type: 'string', content: 'Outro' },
  ])
})

it('parses smtcmp_block attributes case-insensitively with double, single, and unquoted values', () => {
  const parsed = parseTagContents(
    `<SMTCMP_BLOCK FILENAME='notes/a.md' LANGUAGE=typescript STARTLINE="10" endline=20></SMTCMP_BLOCK>` +
      `<smtcmp_block filename="notes/b.md" language='markdown' startLine=1 endLine=4 />` +
      `<smtcmp_block></smtcmp_block>`,
  )

  expect(parsed).toEqual([
    {
      type: 'smtcmp_block',
      content: '',
      filename: 'notes/a.md',
      language: 'typescript',
      startLine: 10,
      endLine: 20,
    },
    {
      type: 'smtcmp_block',
      content: '',
      filename: 'notes/b.md',
      language: 'markdown',
      startLine: 1,
      endLine: 4,
    },
    {
      type: 'smtcmp_block',
      content: '',
      filename: undefined,
      language: undefined,
      startLine: undefined,
      endLine: undefined,
    },
  ])
  expect(isReferenceBlock(parsed[0])).toBe(true)
  expect(isReferenceBlock(parsed[1])).toBe(true)
  expect(isReferenceBlock(parsed[2])).toBe(false)
})

it('handles unclosed think and smtcmp_block tags during streaming', () => {
  expect(parseTagContents('<think>\npartial thought')).toEqual([
    { type: 'think', content: 'partial thought' },
  ])

  expect(
    parseTagContents(
      'Before\n<smtcmp_block filename="note.md" language="markdown">\n# Streaming',
    ),
  ).toEqual([
    { type: 'string', content: 'Before' },
    {
      type: 'smtcmp_block',
      content: '# Streaming',
      filename: 'note.md',
      language: 'markdown',
      startLine: undefined,
      endLine: undefined,
    },
  ])

  expect(parseTagContents('Before <smtcmp_block filename="note.m')).toEqual([
    { type: 'string', content: 'Before <smtcmp_block filename="note.m' },
  ])
})

it('handles malformed attributes without throwing', () => {
  const parsed = parseTagContents(
    '<smtcmp_block disabled filename="note.md" = startLine="abc" endLine="5" unknown=val>\nbody\n</smtcmp_block>',
  )

  expect(parsed).toEqual([
    {
      type: 'smtcmp_block',
      content: 'body',
      filename: 'note.md',
      language: undefined,
      startLine: NaN,
      endLine: 5,
    },
  ])
  expect(isReferenceBlock(parsed[0])).toBe(false)
})

it('trims only a single leading and single trailing newline per block', () => {
  const parsed = parseTagContents(
    '\n\nhello\n\n<smtcmp_block>\n\ncode\n\n</smtcmp_block>\n\n',
  )
  expect(parsed).toEqual([
    { type: 'string', content: '\nhello\n' },
    {
      type: 'smtcmp_block',
      content: '\ncode\n',
      filename: undefined,
      language: undefined,
      startLine: undefined,
      endLine: undefined,
    },
    { type: 'string', content: '' },
  ])
})

it('streams 8 KB plain and tagged payloads well below the parse5 baseline', () => {
  const makePayload = (unit: string, targetBytes: number): string => {
    let out = ''
    while (out.length < targetBytes) {
      out += unit
    }
    return out.slice(0, targetBytes)
  }

  const plainPayload = makePayload(
    '## Section\n\nParagraph with [[Link]] and `code` and a < b.\n\n```ts\nconst xs: Array<number> = [1, 2, 3]\n```\n\n',
    8192,
  )
  const taggedPayload =
    '<think>\nReasoning with <smtcmp_block filename="draft.md">draft</smtcmp_block>\n</think>\n' +
    makePayload(
      'Text before block.\n<smtcmp_block filename="note.md" language="markdown">\n# Heading\n- item\n</smtcmp_block>\n\n',
      8192,
    ).slice(0, 8192 - 90)

  const measureStreaming = (payload: string): number => {
    const start = performance.now()
    for (let i = 4; i <= payload.length; i += 4) {
      parseTagContents(payload.slice(0, i))
    }
    return performance.now() - start
  }

  const plainMs = measureStreaming(plainPayload)
  const taggedMs = measureStreaming(taggedPayload)

  expect(plainMs).toBeLessThan(200)
  expect(taggedMs).toBeLessThan(400)
})
