import {
  decodeCommonMarkInfoString,
  isExecutableCodeBlockLanguage,
  neutralizeExecutableCodeBlocks,
  neutralizeExecutableMarkdown,
  sanitizeExecutableFenceLanguage,
} from './neutralize-executable-blocks'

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
    expect(decodeCommonMarkInfoString('&#00000100;ataviewjs')).toBe(
      'dataviewjs',
    )
    expect(decodeCommonMarkInfoString('&#x0000064;ataviewjs')).toBe(
      'dataviewjs',
    )
    expect(decodeCommonMarkInfoString('&#999999999999;')).toBe('\ufffd')
    expect(decodeCommonMarkInfoString('&#xD800;')).toBe('\ufffd')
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

describe('sanitizeExecutableFenceLanguage', () => {
  it('neutralizes executable languages including meta-bind-js-view and HTML whitespace entity prefixes', () => {
    expect(sanitizeExecutableFenceLanguage('meta-bind-js-view')).toBe('js')
    expect(sanitizeExecutableFenceLanguage('META-BIND-JS-VIEW')).toBe('js')
    expect(sanitizeExecutableFenceLanguage('&#32; dataviewjs')).toBe('js')
    expect(sanitizeExecutableFenceLanguage('&Tab; js-engine')).toBe('js')
    expect(sanitizeExecutableFenceLanguage('&nbsp; dataviewjs')).toBe('js')
    expect(sanitizeExecutableFenceLanguage('&#32; meta-bind-js-view')).toBe(
      'js',
    )
    expect(sanitizeExecutableFenceLanguage('js&#45;engine title="demo"')).toBe(
      'js title="demo"',
    )
    expect(sanitizeExecutableFenceLanguage('&#00000100;ataviewjs')).toBe('js')
    expect(sanitizeExecutableFenceLanguage('&#x0000064;ataviewjs')).toBe('js')
    expect(sanitizeExecutableFenceLanguage('js&#00000045;engine')).toBe('js')
    expect(sanitizeExecutableFenceLanguage('&#00000032; dataviewjs')).toBe('js')
    expect(
      sanitizeExecutableFenceLanguage('&#x0000009; meta-bind-js-view'),
    ).toBe('js')
  })

  it('preserves non-executable languages and empty inputs', () => {
    expect(sanitizeExecutableFenceLanguage('ts')).toBe('ts')
    expect(sanitizeExecutableFenceLanguage('python')).toBe('python')
    expect(sanitizeExecutableFenceLanguage('json')).toBe('json')
    expect(sanitizeExecutableFenceLanguage('dataviewjs-docs')).toBe(
      'dataviewjs-docs',
    )
    expect(sanitizeExecutableFenceLanguage('')).toBe('')
    expect(sanitizeExecutableFenceLanguage(undefined)).toBe('')
  })
})

describe('neutralizeExecutableCodeBlocks', () => {
  it('neutralizes meta-bind-js-view and HTML whitespace entity prefixed fences', () => {
    const input = [
      '```meta-bind-js-view',
      'return "SMTCMP_MARKER"',
      '```',
      '',
      '```&#32; dataviewjs',
      'dv.paragraph("SMTCMP_MARKER")',
      '```',
      '',
      '```&Tab; js-engine',
      'return "SMTCMP_MARKER"',
      '```',
      '',
      '~~~&nbsp; meta-bind-js-view',
      'return "SMTCMP_MARKER"',
      '~~~',
      '',
      '```&#00000100;ataviewjs',
      'dv.paragraph("LONG_DEC")',
      '```',
      '',
      '```&#x0000064;ataviewjs',
      'dv.paragraph("LONG_HEX")',
      '```',
      '',
      '```js&#00000045;engine',
      'return "LONG_DEC_HYPHEN"',
      '```',
      '',
      '```&#00000032; dataviewjs',
      'dv.paragraph("LONG_DEC_SPACE")',
      '```',
      '',
      '~~~&#x0000009; meta-bind-js-view',
      'return "LONG_HEX_TAB"',
      '~~~',
    ].join('\n')

    expect(neutralizeExecutableCodeBlocks(input)).toBe(
      [
        '```js',
        'return "SMTCMP_MARKER"',
        '```',
        '',
        '```js',
        'dv.paragraph("SMTCMP_MARKER")',
        '```',
        '',
        '```js',
        'return "SMTCMP_MARKER"',
        '```',
        '',
        '~~~js',
        'return "SMTCMP_MARKER"',
        '~~~',
        '',
        '```js',
        'dv.paragraph("LONG_DEC")',
        '```',
        '',
        '```js',
        'dv.paragraph("LONG_HEX")',
        '```',
        '',
        '```js',
        'return "LONG_DEC_HYPHEN"',
        '```',
        '',
        '```js',
        'dv.paragraph("LONG_DEC_SPACE")',
        '```',
        '',
        '~~~js',
        'return "LONG_HEX_TAB"',
        '~~~',
      ].join('\n'),
    )
  })

  it('neutralizes inline DataviewJS spans after unclosed backticks across empty blockquote lines', () => {
    const input = '> `unclosed\n>\n> `$= "SMTCMP_MARKER"`'
    expect(neutralizeExecutableCodeBlocks(input)).toBe(
      '> `unclosed\n>\n> `\\$= "SMTCMP_MARKER"`',
    )

    const nestedInput = '> > `unclosed\n> >\n> > `$= dv.current()`'
    expect(neutralizeExecutableCodeBlocks(nestedInput)).toBe(
      '> > `unclosed\n> >\n> > `\\$= dv.current()`',
    )
  })

  it('preserves stateful fence tracking and standard non-executable Markdown', () => {
    const input = [
      '```ts',
      'const snippet = `$= dv.current()`',
      '```',
      '',
      '```python',
      'print("hello")',
      '```',
      '',
      '```dataviewjs-docs',
      'example',
      '```',
    ].join('\n')

    expect(neutralizeExecutableCodeBlocks(input)).toBe(input)
  })
})
