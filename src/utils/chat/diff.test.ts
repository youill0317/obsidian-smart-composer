import { DiffBlock, createDiffBlocks } from './diff'

describe('createDiffBlocks', () => {
  it('computes inline word-level segments for single-line prose edits', () => {
    const original = 'The quick brown fox jumps over the lazy dog.'
    const modified = 'The quick red fox leaps over the lazy dog.'

    const blocks = createDiffBlocks(original, modified)

    expect(blocks).toHaveLength(1)
    const block = blocks[0]
    expect(block.type).toBe('modified')
    if (block.type !== 'modified') {
      throw new Error('Expected modified block')
    }

    expect(block.originalValue).toBe(original)
    expect(block.modifiedValue).toBe(modified)
    expect(block.originalSegments).toBeDefined()
    expect(block.modifiedSegments).toBeDefined()

    expect(block.originalSegments?.map((s) => s.value).join('')).toBe(original)
    expect(block.modifiedSegments?.map((s) => s.value).join('')).toBe(modified)

    const removedChanged = block.originalSegments
      ?.filter((s) => s.changed)
      .map((s) => s.value)
    const addedChanged = block.modifiedSegments
      ?.filter((s) => s.changed)
      .map((s) => s.value)

    expect(removedChanged).toEqual(['brown', 'jumps'])
    expect(addedChanged).toEqual(['red', 'leaps'])
  })

  it('computes inline segments across multi-line modified hunks while preserving exact text', () => {
    const original = [
      '# Meeting Notes',
      '',
      'We decided to ship v1 on Monday.',
      'Alice will update the docs.',
      '',
      'Footer stays unchanged.',
    ].join('\n')

    const modified = [
      '# Meeting Notes',
      '',
      'We decided to ship v2 on Tuesday.',
      'Alice will update the release notes.',
      '',
      'Footer stays unchanged.',
    ].join('\n')

    const blocks = createDiffBlocks(original, modified)
    const modifiedBlocks = blocks.filter(
      (b): b is Extract<DiffBlock, { type: 'modified' }> =>
        b.type === 'modified',
    )

    expect(modifiedBlocks).toHaveLength(1)
    const hunk = modifiedBlocks[0]
    expect(hunk.originalValue).toBe(
      'We decided to ship v1 on Monday.\nAlice will update the docs.',
    )
    expect(hunk.modifiedValue).toBe(
      'We decided to ship v2 on Tuesday.\nAlice will update the release notes.',
    )

    expect(hunk.originalSegments?.map((s) => s.value).join('')).toBe(
      hunk.originalValue,
    )
    expect(hunk.modifiedSegments?.map((s) => s.value).join('')).toBe(
      hunk.modifiedValue,
    )

    expect(hunk.originalSegments?.some((s) => !s.changed)).toBe(true)
    expect(hunk.originalSegments?.some((s) => s.changed)).toBe(true)
    expect(hunk.modifiedSegments?.some((s) => !s.changed)).toBe(true)
    expect(hunk.modifiedSegments?.some((s) => s.changed)).toBe(true)
  })

  it('omits inline segments for pure insertions and pure deletions', () => {
    const insertionBlocks = createDiffBlocks(
      'Line 1\nLine 3',
      'Line 1\nLine 2\nLine 3',
    )
    const inserted = insertionBlocks.find((b) => b.type === 'modified')
    expect(inserted).toEqual({
      type: 'modified',
      originalValue: undefined,
      modifiedValue: 'Line 2',
    })

    const deletionBlocks = createDiffBlocks(
      'Line 1\nLine 2\nLine 3',
      'Line 1\nLine 3',
    )
    const deleted = deletionBlocks.find((b) => b.type === 'modified')
    expect(deleted).toEqual({
      type: 'modified',
      originalValue: 'Line 2',
      modifiedValue: undefined,
    })
  })

  it('handles inline word insertion on an existing line without crashing', () => {
    const original = 'Hello world.'
    const modified = 'Hello wonderful world.'

    const blocks = createDiffBlocks(original, modified)
    expect(blocks).toHaveLength(1)
    const block = blocks[0]
    expect(block.type).toBe('modified')
    if (block.type !== 'modified') {
      throw new Error('Expected modified block')
    }

    expect(block.originalSegments).toBeUndefined()
    expect(block.modifiedSegments).toBeDefined()
    expect(block.modifiedSegments?.map((s) => s.value).join('')).toBe(modified)
    expect(
      block.modifiedSegments
        ?.filter((s) => s.changed)
        .map((s) => s.value.trim()),
    ).toEqual(['wonderful'])
  })

  it('returns only an unchanged block when content is identical', () => {
    const content = 'Paragraph one\n\nParagraph two'
    const blocks = createDiffBlocks(content, content)
    expect(blocks).toEqual([{ type: 'unchanged', value: content }])
  })
})
