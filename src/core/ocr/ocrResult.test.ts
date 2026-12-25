import { combineOcrPages } from './ocrResult'
import { MistralOcrPage } from './ocrTypes'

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
