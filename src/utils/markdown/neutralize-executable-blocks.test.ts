import {
  decodeCommonMarkInfoString,
  isExecutableCodeBlockLanguage,
  neutralizeExecutableCodeBlocks,
  neutralizeExecutableMarkdown,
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

  it('ignores 4-space and tab-indented fake fences before inline DataviewJS spans', () => {
    const cases = [
      {
        input: ['    ```', '`$= "SMTCMP_MARKER"`', '```'].join('\n'),
        expected: ['    ```', '`\\$= "SMTCMP_MARKER"`', '```'].join('\n'),
      },
      {
        input: ['\t```', '`$= "SMTCMP_MARKER"`', '```'].join('\n'),
        expected: ['\t```', '`\\$= "SMTCMP_MARKER"`', '```'].join('\n'),
      },
      {
        input: ['    `', '`$= "SMTCMP_MARKER"`'].join('\n'),
        expected: ['    `', '`\\$= "SMTCMP_MARKER"`'].join('\n'),
      },
      {
        input: ['>     ```', '> `$= "SMTCMP_MARKER"`', '> ```'].join('\n'),
        expected: ['>     ```', '> `\\$= "SMTCMP_MARKER"`', '> ```'].join('\n'),
      },
      {
        input: ['>\t```', '> `$= "SMTCMP_MARKER"`', '> ```'].join('\n'),
        expected: ['>\t```', '> `\\$= "SMTCMP_MARKER"`', '> ```'].join('\n'),
      },
      {
        input: ['    ~~~', '```dataviewjs', 'dv.paragraph("x")', '```'].join(
          '\n',
        ),
        expected: ['    ~~~', '```js', 'dv.paragraph("x")', '```'].join('\n'),
      },
      {
        input: ['\t~~~', '```js-engine', 'return 1', '```'].join('\n'),
        expected: ['\t~~~', '```js', 'return 1', '```'].join('\n'),
      },
    ]

    for (const { input, expected } of cases) {
      expect(neutralizeExecutableMarkdown(input)).toBe(expected)
    }
  })

  it('preserves valid 0-3 space indented fences and container-nested fences', () => {
    const input = [
      '   ```dataviewjs',
      '   dv.span(1)',
      '   ```',
      '',
      '>    ```js-engine',
      '>    return 1',
      '>    ```',
      '',
      '  -   [x]   ```meta-bind-js-view',
      '    return 2',
      '    ```',
    ].join('\n')

    expect(neutralizeExecutableMarkdown(input)).toBe(
      [
        '   ```js',
        '   dv.span(1)',
        '   ```',
        '',
        '>    ```js',
        '>    return 1',
        '>    ```',
        '',
        '  -   [x]   ```js',
        '    return 2',
        '    ```',
      ].join('\n'),
    )
  })

  it('preserves defensive coverage for tabs after container markers and list-nested indented fences', () => {
    const input = [
      '>\t```dataviewjs',
      '> dv.span("quote-tab")',
      '> ```',
      '',
      '> \t```js-engine',
      '> return "quote-space-tab"',
      '> ```',
      '',
      '-\t```dataviewjs',
      '    dv.span("list-tab")',
      '    ```',
      '',
      '1.\t```js-engine',
      '    return "olist-tab"',
      '    ```',
      '',
      '- [x]\t```meta-bind-js-view',
      '    return "task-tab"',
      '    ```',
      '',
      '- outer',
      '  - inner',
      '',
      '    ```dataviewjs',
      '    dv.span("nested-list-4sp")',
      '    ```',
      '',
      '- outer',
      '  - inner',
      '',
      '\t```dataviewjs',
      '\tdv.span("nested-list-tab")',
      '\t```',
      '',
      '100. item',
      '',
      '     ```dataviewjs',
      '     dv.span("olist-100-5sp")',
      '     ```',
    ].join('\n')

    expect(neutralizeExecutableMarkdown(input)).toBe(
      [
        '>\t```js',
        '> dv.span("quote-tab")',
        '> ```',
        '',
        '> \t```js',
        '> return "quote-space-tab"',
        '> ```',
        '',
        '-\t```js',
        '    dv.span("list-tab")',
        '    ```',
        '',
        '1.\t```js',
        '    return "olist-tab"',
        '    ```',
        '',
        '- [x]\t```js',
        '    return "task-tab"',
        '    ```',
        '',
        '- outer',
        '  - inner',
        '',
        '    ```js',
        '    dv.span("nested-list-4sp")',
        '    ```',
        '',
        '- outer',
        '  - inner',
        '',
        '\t```js',
        '\tdv.span("nested-list-tab")',
        '\t```',
        '',
        '100. item',
        '',
        '     ```js',
        '     dv.span("olist-100-5sp")',
        '     ```',
      ].join('\n'),
    )
  })
})

describe('neutralizeExecutableCodeBlocks', () => {
  it('ignores 4-space and tab-indented fence openings before executable fences', () => {
    const cases = [
      {
        input: [
          '# Document',
          '',
          '    ~~~',
          '```dataviewjs',
          'dv.paragraph("SMTCMP_MARKER")',
          '```',
        ].join('\n'),
        expected: [
          '# Document',
          '',
          '    ~~~',
          '```js',
          'dv.paragraph("SMTCMP_MARKER")',
          '```',
        ].join('\n'),
      },
      {
        input: ['\t~~~', '```js-engine', 'return "SMTCMP_MARKER"', '```'].join(
          '\n',
        ),
        expected: ['\t~~~', '```js', 'return "SMTCMP_MARKER"', '```'].join(
          '\n',
        ),
      },
      {
        input: ['    ```', '~~~dataviewjs', 'dv.span(1)', '~~~'].join('\n'),
        expected: ['    ```', '~~~js', 'dv.span(1)', '~~~'].join('\n'),
      },
      {
        input: ['\t```', '~~~js-engine', 'return 1', '~~~'].join('\n'),
        expected: ['\t```', '~~~js', 'return 1', '~~~'].join('\n'),
      },
      {
        input: ['    ```', '`$= "SMTCMP_MARKER"`', '```'].join('\n'),
        expected: ['    ```', '`\\$= "SMTCMP_MARKER"`', '```'].join('\n'),
      },
    ]

    for (const { input, expected } of cases) {
      expect(neutralizeExecutableCodeBlocks(input)).toBe(expected)
    }
  })

  it('ignores 4-space and tab-indented closing fence spoofs inside open code blocks', () => {
    const fourSpaceSpoof = [
      '```ts',
      '    ```',
      '```',
      '```dataviewjs',
      'dv.paragraph("SMTCMP_MARKER")',
      '```',
    ].join('\n')

    expect(neutralizeExecutableCodeBlocks(fourSpaceSpoof)).toBe(
      [
        '```ts',
        '    ```',
        '```',
        '```js',
        'dv.paragraph("SMTCMP_MARKER")',
        '```',
      ].join('\n'),
    )

    const tabSpoof = [
      '```ts',
      '\t```',
      '```',
      '```js-engine',
      'return "SMTCMP_MARKER"',
      '```',
    ].join('\n')

    expect(neutralizeExecutableCodeBlocks(tabSpoof)).toBe(
      ['```ts', '\t```', '```', '```js', 'return "SMTCMP_MARKER"', '```'].join(
        '\n',
      ),
    )
  })

  it('handles indented fence spoofing nested inside blockquotes and list items', () => {
    const quotedFiveSpaces = [
      '>     ~~~',
      '> ```dataviewjs',
      '> dv.paragraph("quoted-5sp")',
      '> ```',
    ].join('\n')

    expect(neutralizeExecutableCodeBlocks(quotedFiveSpaces)).toBe(
      ['>     ~~~', '> ```js', '> dv.paragraph("quoted-5sp")', '> ```'].join(
        '\n',
      ),
    )

    const quotedTab = [
      '>\t~~~',
      '> ```dataviewjs',
      '> dv.paragraph("quoted-tab")',
      '> ```',
    ].join('\n')

    expect(neutralizeExecutableCodeBlocks(quotedTab)).toBe(
      ['>\t~~~', '> ```js', '> dv.paragraph("quoted-tab")', '> ```'].join('\n'),
    )

    const listFiveSpaces = [
      '-     ~~~',
      '  ```dataviewjs',
      '  dv.paragraph("list-5sp")',
      '  ```',
    ].join('\n')

    expect(neutralizeExecutableCodeBlocks(listFiveSpaces)).toBe(
      ['-     ~~~', '  ```js', '  dv.paragraph("list-5sp")', '  ```'].join(
        '\n',
      ),
    )

    const listUnclosedThenTopLevel = [
      '- ~~~',
      '```dataviewjs',
      'dv.paragraph("after-list")',
      '```',
    ].join('\n')

    expect(neutralizeExecutableCodeBlocks(listUnclosedThenTopLevel)).toBe(
      ['- ~~~', '```js', 'dv.paragraph("after-list")', '```'].join('\n'),
    )
  })

  it('preserves defensive coverage for tabs after container markers, list-nested fences, and closing-fence desync', () => {
    const cases = [
      {
        input: ['>\t```dataviewjs', '> dv.span("quote-tab")', '> ```'].join(
          '\n',
        ),
        expected: ['>\t```js', '> dv.span("quote-tab")', '> ```'].join('\n'),
      },
      {
        input: ['-\t```dataviewjs', '    dv.span("list-tab")', '    ```'].join(
          '\n',
        ),
        expected: ['-\t```js', '    dv.span("list-tab")', '    ```'].join('\n'),
      },
      {
        input: ['1.\t```js-engine', '    return 1', '    ```'].join('\n'),
        expected: ['1.\t```js', '    return 1', '    ```'].join('\n'),
      },
      {
        input: [
          '- outer',
          '  - inner',
          '',
          '    ```dataviewjs',
          '    dv.span("nested-4sp")',
          '    ```',
        ].join('\n'),
        expected: [
          '- outer',
          '  - inner',
          '',
          '    ```js',
          '    dv.span("nested-4sp")',
          '    ```',
        ].join('\n'),
      },
      {
        input: [
          '- outer',
          '  - inner',
          '',
          '\t```dataviewjs',
          '\tdv.span("nested-tab")',
          '\t```',
        ].join('\n'),
        expected: [
          '- outer',
          '  - inner',
          '',
          '\t```js',
          '\tdv.span("nested-tab")',
          '\t```',
        ].join('\n'),
      },
      {
        input: [
          '100. item',
          '',
          '     ```dataviewjs',
          '     dv.span("olist-5sp")',
          '     ```',
        ].join('\n'),
        expected: [
          '100. item',
          '',
          '     ```js',
          '     dv.span("olist-5sp")',
          '     ```',
        ].join('\n'),
      },
      {
        input: [
          '>\t```js',
          '> x',
          '> ```',
          '> `$= "AFTER_QUOTE_TAB_CLOSE"`',
        ].join('\n'),
        expected: [
          '>\t```js',
          '> x',
          '> ```',
          '> `\\$= "AFTER_QUOTE_TAB_CLOSE"`',
        ].join('\n'),
      },
      {
        input: [
          '>\t```dataviewjs',
          '> dv.span(1)',
          '> ```',
          '> ```dataviewjs',
          '> dv.span(2)',
          '> ```',
        ].join('\n'),
        expected: [
          '>\t```js',
          '> dv.span(1)',
          '> ```',
          '> ```js',
          '> dv.span(2)',
          '> ```',
        ].join('\n'),
      },
      {
        input: ['    ```', '`$= "INSIDE"`', '```', '`$= "AFTER"`'].join('\n'),
        expected: ['    ```', '`\\$= "INSIDE"`', '```', '`\\$= "AFTER"`'].join(
          '\n',
        ),
      },
    ]

    for (const { input, expected } of cases) {
      expect(neutralizeExecutableCodeBlocks(input)).toBe(expected)
    }
  })

  it('preserves ordinary indented code blocks without executable fences', () => {
    const input = [
      '    const x = 1',
      '    function foo() { return 2 }',
      '',
      '    ```ts',
      '    const y = 3',
      '    ```',
    ].join('\n')

    expect(neutralizeExecutableCodeBlocks(input)).toBe(input)
    expect(neutralizeExecutableMarkdown(input)).toBe(input)
  })
})
