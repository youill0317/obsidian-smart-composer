import * as markdownPlugin from 'prettier/plugins/markdown'

import { combineOcrPages } from './ocrResult'
import { MistralOcrPage } from './ocrTypes'

type MarkdownAstNode = {
  type?: string
  lang?: string | null
  value?: string
  children?: MarkdownAstNode[]
}

function collectExecutableNodes(
  node: MarkdownAstNode,
  found: { type: string; detail: string }[] = [],
) {
  if (node.type === 'code' && typeof node.lang === 'string') {
    const lang = node.lang.trim().toLowerCase()
    if (lang === 'dataviewjs' || lang === 'js-engine') {
      found.push({ type: 'code', detail: node.lang })
    }
  }
  if (
    node.type === 'inlineCode' &&
    typeof node.value === 'string' &&
    node.value.trimStart().startsWith('$=')
  ) {
    found.push({ type: 'inlineCode', detail: node.value })
  }
  for (const child of node.children ?? []) {
    collectExecutableNodes(child, found)
  }
  return found
}

const page = (
  index: number,
  markdown: string,
  images: MistralOcrPage['images'] = [],
): MistralOcrPage => ({ index, markdown, images })

describe('combineOcrPages', () => {
  it('does not keep executable code blocks from the PDF', () => {
    const result = combineOcrPages(
      [page(0, '```dataviewjs\ndv.paragraph(1)\n```')],
      'report',
    )
    expect(result.markdown).toBe('```js\ndv.paragraph(1)\n```\n')
  })

  it('neutralizes executable fences with trailing info strings and tilde fences', () => {
    const input = [
      '```dataviewjs meta',
      'dv.paragraph(1)',
      '```',
      '',
      '```js-engine title="x"',
      'return 1',
      '```',
      '',
      '~~~DATAVIEWJS',
      'dv.paragraph(2)',
      '~~~',
      '',
      '~~~js-engine meta',
      'return 2',
      '~~~',
    ].join('\n')

    const result = combineOcrPages([page(0, input)], 'report')
    expect(result.markdown).toBe(
      [
        '```js meta',
        'dv.paragraph(1)',
        '```',
        '',
        '```js title="x"',
        'return 1',
        '```',
        '',
        '~~~js',
        'dv.paragraph(2)',
        '~~~',
        '',
        '~~~js meta',
        'return 2',
        '~~~',
      ].join('\n') + '\n',
    )
  })

  it('neutralizes executable fences nested inside blockquotes, callouts, and lists', () => {
    const input = [
      '> [!note]',
      '> ```dataviewjs',
      '> dv.paragraph(1)',
      '> ```',
      '',
      '> > ```js-engine meta',
      '> > return 1',
      '> > ```',
      '',
      '- ```dataviewjs',
      '  dv.paragraph(2)',
      '  ```',
      '',
      '1. ```js-engine',
      '   return 2',
      '   ```',
      '',
      '> - [ ] ```dataviewjs',
      '>   dv.paragraph(3)',
      '>   ```',
    ].join('\n')

    const result = combineOcrPages([page(0, input)], 'report')
    expect(result.markdown).toBe(
      [
        '> [!note]',
        '> ```js',
        '> dv.paragraph(1)',
        '> ```',
        '',
        '> > ```js meta',
        '> > return 1',
        '> > ```',
        '',
        '- ```js',
        '  dv.paragraph(2)',
        '  ```',
        '',
        '1. ```js',
        '   return 2',
        '   ```',
        '',
        '> - [ ] ```js',
        '>   dv.paragraph(3)',
        '>   ```',
      ].join('\n') + '\n',
    )
  })

  it('neutralizes inline DataviewJS expressions without altering prose currency or normal code', () => {
    const input = [
      'Result: `$= "OCR_CANARY_INLINE"`',
      'Multi: ``$= dv.current()`` and `` $= dv.current() ``',
      'Stray ` in first paragraph',
      '',
      'After blank line: `$= dv.paragraph(1)`',
      'Price is $=5, code `$100`, and `foo`$=bar `baz`',
      '```ts',
      'const x = 1',
      '```',
      '```dataviewjs-docs',
      'example',
      '```',
    ].join('\n')

    const result = combineOcrPages([page(0, input)], 'report')
    expect(result.markdown).toBe(
      [
        'Result: `\\$= "OCR_CANARY_INLINE"`',
        'Multi: ``\\$= dv.current()`` and `` \\$= dv.current() ``',
        'Stray ` in first paragraph',
        '',
        'After blank line: `\\$= dv.paragraph(1)`',
        'Price is $=5, code `$100`, and `foo`$=bar `baz`',
        '```ts',
        'const x = 1',
        '```',
        '```dataviewjs-docs',
        'example',
        '```',
      ].join('\n') + '\n',
    )
  })

  it('neutralizes fenced code blocks using CommonMark HTML entities and backslash escapes', () => {
    const input = [
      '```&#100;ataviewjs',
      'dv.span("OCR_BYPASS_MARKER_HTML_DEC")',
      '```',
      '',
      '```&#x64;ataviewjs',
      'dv.span("OCR_BYPASS_MARKER_HTML_HEX")',
      '```',
      '',
      '```&#0100;ataviewjs',
      'dv.span("leading-zero")',
      '```',
      '',
      '```&#68;ataviewjs meta',
      'dv.span("uppercase")',
      '```',
      '',
      '```js\\-engine',
      'return "OCR_BYPASS_MARKER_BACKSLASH"',
      '```',
      '',
      '~~~&#x6a;s\\-engine title="mixed"',
      'return "mixed"',
      '~~~',
      '',
      '> ```&#100;ataviewjs',
      '> dv.span("quoted")',
      '> ```',
    ].join('\n')

    const result = combineOcrPages([page(0, input)], 'report')
    expect(result.markdown).toBe(
      [
        '```js',
        'dv.span("OCR_BYPASS_MARKER_HTML_DEC")',
        '```',
        '',
        '```js',
        'dv.span("OCR_BYPASS_MARKER_HTML_HEX")',
        '```',
        '',
        '```js',
        'dv.span("leading-zero")',
        '```',
        '',
        '```js meta',
        'dv.span("uppercase")',
        '```',
        '',
        '```js',
        'return "OCR_BYPASS_MARKER_BACKSLASH"',
        '```',
        '',
        '~~~js title="mixed"',
        'return "mixed"',
        '~~~',
        '',
        '> ```js',
        '> dv.span("quoted")',
        '> ```',
      ].join('\n') + '\n',
    )
  })

  it('neutralizes inline DataviewJS spans of 3+ backticks with leading newlines without altering fenced bodies', () => {
    const input = [
      'note ```\n$=dv.span("OCR_BYPASS_MARKER_INLINE3") ```',
      '',
      'crlf ````\r\n$=dv.span("4ticks") ````',
      '',
      '```$=dv.span("line-start-inline")```',
      '',
      '\\`escaped `$=dv.span("after-escaped")`',
      '',
      '> ```ts',
      '> const sample = `$= dv.current()`',
      '> ```',
      '',
      '- ```js',
      '  const sample = `$= dv.current()`',
      '  ```',
      '',
      '~~~js',
      'const sample = `$= dv.current()`',
      '~~~',
    ].join('\n')

    const result = combineOcrPages([page(0, input)], 'report')
    expect(result.markdown).toBe(
      [
        'note ```\n\\$=dv.span("OCR_BYPASS_MARKER_INLINE3") ```',
        '',
        'crlf ````\r\n\\$=dv.span("4ticks") ````',
        '',
        '```\\$=dv.span("line-start-inline")```',
        '',
        '\\`escaped `\\$=dv.span("after-escaped")`',
        '',
        '> ```ts',
        '> const sample = `$= dv.current()`',
        '> ```',
        '',
        '- ```js',
        '  const sample = `$= dv.current()`',
        '  ```',
        '',
        '~~~js',
        'const sample = `$= dv.current()`',
        '~~~',
      ].join('\n') + '\n',
    )
  })

  it('neutralizes executable fences and inline expressions spliced by removed image references', () => {
    const input = [
      '```![x](img-0.jpeg)dataviewjs',
      'dv.span("OCR_BYPASS_MARKER_IMGREF_FENCE")',
      '```',
      '',
      'note `![x](img-0.jpeg)$=dv.span("OCR_BYPASS_MARKER_IMGREF_INLINE")`',
      '',
      '```dataview![x](img-1.jpeg)js',
      'dv.span("split-lang")',
      '```',
      '',
      'note `$![x](img-1.jpeg)=dv.span("split-prefix")`',
    ].join('\n')

    const result = combineOcrPages([page(0, input)], 'report')
    expect(result.markdown).toBe(
      [
        '```js',
        'dv.span("OCR_BYPASS_MARKER_IMGREF_FENCE")',
        '```',
        '',
        'note `\\$=dv.span("OCR_BYPASS_MARKER_IMGREF_INLINE")`',
        '',
        '```js',
        'dv.span("split-lang")',
        '```',
        '',
        'note `\\$=dv.span("split-prefix")`',
      ].join('\n') + '\n',
    )
  })

  it('produces zero executable CommonMark AST nodes for all bypass vectors', async () => {
    const cases = [
      '```&#100;ataviewjs\ndv.span("OCR_BYPASS_MARKER_HTML_DEC")\n```',
      '```&#x64;ataviewjs\ndv.span("OCR_BYPASS_MARKER_HTML_HEX")\n```',
      '```js\\-engine\nreturn "OCR_BYPASS_MARKER_BACKSLASH"\n```',
      'note ```\n$=dv.span("OCR_BYPASS_MARKER_INLINE3") ```',
      '```![x](img-0.jpeg)dataviewjs\ndv.span("OCR_BYPASS_MARKER_IMGREF_FENCE")\n```',
      'note `![x](img-0.jpeg)$=dv.span("OCR_BYPASS_MARKER_IMGREF_INLINE")`',
      '```&#0100;ataviewjs\ndv.span("LEADING_ZERO")\n```',
      '```&#68;ataviewjs\ndv.span("UPPERCASE")\n```',
      '```&#x6a;s\\-engine\nreturn "MIXED"\n```',
      '```dataviewjs&Tab;meta\ndv.span("NAMED_TAB")\n```',
      '> ```&#x64;ataviewjs\n> dv.span("QUOTED_HEX")\n> ```',
      '```$=dv.span("LINE_START_3TICKS")```',
      '\\`escaped `$=dv.span("AFTER_ESCAPED_TICK")`',
      [
        '# Document',
        '',
        '    ~~~',
        '```dataviewjs',
        'dv.paragraph("SMTCMP_MARKER")',
        '```',
      ].join('\n'),
      ['\t~~~', '```js-engine', 'return "SMTCMP_MARKER"', '```'].join('\n'),
      [
        '>     ~~~',
        '> ```dataviewjs',
        '> dv.paragraph("QUOTED_INDENT")',
        '> ```',
      ].join('\n'),
      [
        '```ts',
        '    ```',
        '```',
        '```dataviewjs',
        'dv.paragraph("CLOSING_SPOOF")',
        '```',
      ].join('\n'),
      ['    ```', '`$= "SMTCMP_MARKER"`', '```'].join('\n'),
      ['>\t```dataviewjs', '> dv.span("QUOTE_TAB")', '> ```'].join('\n'),
      ['-\t```dataviewjs', '    dv.span("LIST_TAB")', '    ```'].join('\n'),
      ['1.\t```js-engine', '    return "OLIST_TAB"', '    ```'].join('\n'),
      [
        '- outer',
        '  - inner',
        '',
        '    ```dataviewjs',
        '    dv.span("NESTED_LIST_4SP")',
        '    ```',
      ].join('\n'),
      [
        '- outer',
        '  - inner',
        '',
        '\t```dataviewjs',
        '\tdv.span("NESTED_LIST_TAB")',
        '\t```',
      ].join('\n'),
      [
        '100. item',
        '',
        '     ```dataviewjs',
        '     dv.span("OLIST_100_5SP")',
        '     ```',
      ].join('\n'),
      ['>\t```js', '> x', '> ```', '> `$= "AFTER_QUOTE_TAB_CLOSE"`'].join('\n'),
    ]

    for (const input of cases) {
      const result = combineOcrPages([page(0, input)], 'report')
      const ast = (await markdownPlugin.parsers.markdown.parse(
        result.markdown,
        {} as Parameters<typeof markdownPlugin.parsers.markdown.parse>[1],
      )) as MarkdownAstNode
      expect(collectExecutableNodes(ast)).toEqual([])
    }
  })

  it('keeps both images when pages reuse an image id', () => {
    const { markdown, images } = combineOcrPages(
      [
        page(0, '![a](img-0.jpeg)', [{ id: 'img-0.jpeg', image_base64: 'A' }]),
        page(1, '![b](img-0.jpeg)', [{ id: 'img-0.jpeg', image_base64: 'B' }]),
      ],
      'report',
    )
    expect(images).toHaveLength(2)
    expect(images[0].fileName).not.toBe(images[1].fileName)
    expect(markdown).toContain(`![a](assets/${images[0].fileName})`)
    expect(markdown).toContain(`![b](assets/${images[1].fileName})`)
  })
})
