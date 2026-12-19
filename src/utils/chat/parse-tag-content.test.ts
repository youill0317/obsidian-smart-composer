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
