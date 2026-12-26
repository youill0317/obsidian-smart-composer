import {
  decodeCommonMarkInfoString,
  isExecutableCodeBlockLanguage,
  neutralizeExecutableMarkdown,
} from './neutralize-executable-markdown'

describe('decodeCommonMarkInfoString', () => {
  it('decodes backslash escapes and HTML numeric and named character references', () => {
    expect(decodeCommonMarkInfoString('dataview\\js')).toBe('dataviewjs')
    expect(decodeCommonMarkInfoString('js\\-engine')).toBe('js-engine')
    expect(decodeCommonMarkInfoString('dataview&#x6a;s')).toBe('dataviewjs')
    expect(decodeCommonMarkInfoString('&#100;ataviewjs')).toBe('dataviewjs')
    expect(decodeCommonMarkInfoString('js&#45;engine')).toBe('js-engine')
    expect(decodeCommonMarkInfoString('&Tab;dataviewjs')).toBe('\tdataviewjs')
    expect(decodeCommonMarkInfoString('dataview\\\\js')).toBe('dataview\\js')
    expect(decodeCommonMarkInfoString('&#0;')).toBe('\ufffd')
  })
})

describe('isExecutableCodeBlockLanguage', () => {
  it('identifies executable Obsidian plugin code block languages case-insensitively', () => {
    expect(isExecutableCodeBlockLanguage('dataviewjs')).toBe(true)
    expect(isExecutableCodeBlockLanguage('DATAVIEWJS')).toBe(true)
    expect(isExecutableCodeBlockLanguage('js-engine')).toBe(true)
    expect(isExecutableCodeBlockLanguage('JS-Engine')).toBe(true)
    expect(isExecutableCodeBlockLanguage('meta-bind-js-view')).toBe(true)

    expect(isExecutableCodeBlockLanguage('js')).toBe(false)
    expect(isExecutableCodeBlockLanguage('javascript')).toBe(false)
    expect(isExecutableCodeBlockLanguage('ts')).toBe(false)
    expect(isExecutableCodeBlockLanguage('dataviewjs-docs')).toBe(false)
  })
})

describe('neutralizeExecutableMarkdown', () => {
  it('neutralizes obfuscated CommonMark info strings with backslash escapes and HTML entities', () => {
    const input = [
      '```dataview\\js',
      'dv.span("backslash")',
      '```',
      '',
      '```js\\-engine',
      'return 1',
      '```',
      '',
      '```dataview&#x6a;s meta',
      'dv.span("hex")',
      '```',
      '',
      '~~~&#100;&#97;&#116;&#97;&#118;&#105;&#101;&#119;&#106;&#115;',
      'dv.span("decimal")',
      '~~~',
      '',
      '```&#32;dataviewjs',
      'dv.span("leading-entity-space")',
      '```',
      '',
      '```dataviewjs&#32;meta',
      'dv.span("trailing-entity-space")',
      '```',
      '',
      '```&Tab;js&#x2d;engine',
      'return 2',
      '```',
      '',
      '```meta-bind-js-view',
      'return 3',
      '```',
    ].join('\n')

    expect(neutralizeExecutableMarkdown(input)).toBe(
      [
        '```js',
        'dv.span("backslash")',
        '```',
        '',
        '```js',
        'return 1',
        '```',
        '',
        '```js meta',
        'dv.span("hex")',
        '```',
        '',
        '~~~js',
        'dv.span("decimal")',
        '~~~',
        '',
        '```js',
        'dv.span("leading-entity-space")',
        '```',
        '',
        '```js',
        'dv.span("trailing-entity-space")',
        '```',
        '',
        '```js',
        'return 2',
        '```',
        '',
        '```js',
        'return 3',
        '```',
      ].join('\n'),
    )
  })

  it('neutralizes executable fences inside blockquotes, callouts, lists, and CRLF documents', () => {
    const input = [
      '> ```dataview\\js',
      '> dv.span(1)',
      '> ```',
      '',
      '- [x] ~~~js&#45;engine title="a"',
      '  return 1',
      '  ~~~',
    ].join('\r\n')

    expect(neutralizeExecutableMarkdown(input)).toBe(
      [
        '> ```js',
        '> dv.span(1)',
        '> ```',
        '',
        '- [x] ~~~js title="a"',
        '  return 1',
        '  ~~~',
      ].join('\r\n'),
    )
  })

  it('neutralizes inline DataviewJS spans including multi-backtick, leading whitespace, blockquote breaks, and escaped backticks', () => {
    const input = [
      'Simple: `$= dv.span(1)`',
      'Leading spaces: `  $= dv.span(2)`',
      'Multi-backtick: `` $= dv.span(3) ``',
      'Triple-backtick inline: ```$= dv.span(4)```',
      'Escaped backtick before span: \\` text `$= dv.span(5)`',
      'Escaped backtick adjacent: \\``$= dv.span(6)`',
      'Double backslash before span: \\\\`$= dv.span(7)`',
      '> stray `',
      '>',
      '> `$= dv.span(8)`',
      'Already escaped: `\\$= dv.span(9)`',
    ].join('\n')

    expect(neutralizeExecutableMarkdown(input)).toBe(
      [
        'Simple: `\\$= dv.span(1)`',
        'Leading spaces: `  \\$= dv.span(2)`',
        'Multi-backtick: `` \\$= dv.span(3) ``',
        'Triple-backtick inline: ```\\$= dv.span(4)```',
        'Escaped backtick before span: \\` text `\\$= dv.span(5)`',
        'Escaped backtick adjacent: \\``\\$= dv.span(6)`',
        'Double backslash before span: \\\\`\\$= dv.span(7)`',
        '> stray `',
        '>',
        '> `\\$= dv.span(8)`',
        'Already escaped: `\\$= dv.span(9)`',
      ].join('\n'),
    )
  })

  it('preserves standard Markdown formatting and non-executable code blocks', () => {
    const input = [
      '# Heading',
      '',
      'See [[Internal Note]] and [link](https://example.com) with $x + y = 2$ and price $=5.',
      '',
      '| Col A | Col B |',
      '| ----- | ----- |',
      '| `ts`  | `$100` |',
      '',
      '```ts',
      'const x = 1',
      '```',
      '',
      '```python',
      'print("hello")',
      '```',
      '',
      '```json',
      '{"ok": true}',
      '```',
      '',
      '```dataviewjs-docs',
      'example',
      '```',
    ].join('\n')

    expect(neutralizeExecutableMarkdown(input)).toBe(input)
  })
})
