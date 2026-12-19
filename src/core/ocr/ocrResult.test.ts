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
