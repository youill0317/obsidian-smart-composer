import { AdvancedLinesDiffComputer } from 'vscode-diff'

import {
  DiffBlock,
  countHunkStates,
  createDiffBlocks,
  getHunkDecision,
  getResolvedHunkValue,
  setHunkDecision,
} from './diff'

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

  it('disables unused move detection while preserving identical diff blocks for moved sections', () => {
    const original = [
      '# Title',
      '',
      '## Alpha',
      'Alpha line 1',
      'Alpha line 2',
      'Alpha line 3',
      '',
      '## Beta',
      'Beta line 1',
      'Beta line 2',
      '',
      '## Gamma',
      'Gamma line 1',
    ].join('\n')

    const modified = [
      '# Title',
      '',
      '## Beta',
      'Beta line 1',
      'Beta line 2',
      '',
      '## Gamma',
      'Gamma line 1',
      '',
      '## Alpha',
      'Alpha line 1',
      'Alpha line 2',
      'Alpha line 3',
    ].join('\n')

    const computeDiffSpy = jest.spyOn(
      AdvancedLinesDiffComputer.prototype,
      'computeDiff',
    )

    try {
      const blocks = createDiffBlocks(original, modified)

      expect(computeDiffSpy).toHaveBeenCalledTimes(1)
      expect(computeDiffSpy.mock.calls[0][2]).toEqual({
        ignoreTrimWhitespace: false,
        computeMoves: false,
        maxComputationTimeMs: 0,
      })

      const withMovesChanges = new AdvancedLinesDiffComputer().computeDiff(
        original.split('\n'),
        modified.split('\n'),
        {
          ignoreTrimWhitespace: false,
          computeMoves: true,
          maxComputationTimeMs: 0,
        },
      ).changes
      const withoutMovesChanges = computeDiffSpy.mock.results[0].value.changes

      expect(withoutMovesChanges).toEqual(withMovesChanges)
      expect(blocks.filter((b) => b.type === 'modified')).toHaveLength(2)
    } finally {
      computeDiffSpy.mockRestore()
    }
  })
})

describe('non-destructive hunk review state', () => {
  it('defaults omitted decision to pending and preserves original/modified data across decisions and undo', () => {
    const initial = createDiffBlocks(
      'The quick brown fox.',
      'The quick red fox.',
    )
    expect(initial).toHaveLength(1)
    const first = initial[0]
    if (first.type !== 'modified') {
      throw new Error('Expected modified block')
    }
    expect(getHunkDecision(first)).toBe('pending')

    const accepted = setHunkDecision(initial, 0, 'accepted')
    const acceptedBlock = accepted[0]
    if (acceptedBlock.type !== 'modified') {
      throw new Error('Expected modified block')
    }
    expect(getHunkDecision(acceptedBlock)).toBe('accepted')
    expect(acceptedBlock.originalValue).toBe(first.originalValue)
    expect(acceptedBlock.modifiedValue).toBe(first.modifiedValue)
    expect(acceptedBlock.originalSegments).toEqual(first.originalSegments)
    expect(acceptedBlock.modifiedSegments).toEqual(first.modifiedSegments)

    const rejected = setHunkDecision(accepted, 0, 'rejected')
    expect(
      rejected[0].type === 'modified' ? getHunkDecision(rejected[0]) : null,
    ).toBe('rejected')

    const both = setHunkDecision(rejected, 0, 'both')
    expect(both[0].type === 'modified' ? getHunkDecision(both[0]) : null).toBe(
      'both',
    )

    // Undo restores pending state with original diff data intact
    const undone = setHunkDecision(both, 0, 'pending')
    const undoneBlock = undone[0]
    if (undoneBlock.type !== 'modified') {
      throw new Error('Expected modified block')
    }
    expect(getHunkDecision(undoneBlock)).toBe('pending')
    expect(undoneBlock.originalValue).toBe('The quick brown fox.')
    expect(undoneBlock.modifiedValue).toBe('The quick red fox.')
    expect(undoneBlock.originalSegments).toEqual(first.originalSegments)
    expect(undoneBlock.modifiedSegments).toEqual(first.modifiedSegments)
  })

  it('ignores unchanged blocks and out-of-range indices in setHunkDecision', () => {
    const blocks: DiffBlock[] = [{ type: 'unchanged', value: 'Hello' }]
    expect(setHunkDecision(blocks, 0, 'accepted')).toBe(blocks)
    expect(setHunkDecision(blocks, 5, 'accepted')).toBe(blocks)
  })

  it('resolves hunk values accurately for each decision', () => {
    const base = {
      type: 'modified' as const,
      originalValue: 'old line',
      modifiedValue: 'new line',
    }
    expect(getResolvedHunkValue({ ...base, decision: 'pending' })).toBe(
      'new line',
    )
    expect(getResolvedHunkValue({ ...base, decision: 'accepted' })).toBe(
      'new line',
    )
    expect(getResolvedHunkValue({ ...base, decision: 'rejected' })).toBe(
      'old line',
    )
    expect(getResolvedHunkValue({ ...base, decision: 'both' })).toBe(
      'old line\nnew line',
    )

    // Pure insertion rejected -> undefined
    expect(
      getResolvedHunkValue({
        type: 'modified',
        originalValue: undefined,
        modifiedValue: 'added',
        decision: 'rejected',
      }),
    ).toBeUndefined()

    // Pure deletion accepted -> undefined
    expect(
      getResolvedHunkValue({
        type: 'modified',
        originalValue: 'removed',
        modifiedValue: undefined,
        decision: 'accepted',
      }),
    ).toBeUndefined()
  })

  it('counts total, pending, and resolved hunks accurately', () => {
    const blocks: DiffBlock[] = [
      { type: 'unchanged', value: 'Header' },
      {
        type: 'modified',
        originalValue: 'a',
        modifiedValue: 'b',
        decision: 'accepted',
      },
      { type: 'unchanged', value: 'Middle' },
      {
        type: 'modified',
        originalValue: 'c',
        modifiedValue: 'd',
      },
    ]
    expect(countHunkStates(blocks)).toEqual({
      total: 2,
      pending: 1,
      resolved: 1,
    })
    expect(countHunkStates([{ type: 'unchanged', value: 'Only' }])).toEqual({
      total: 0,
      pending: 0,
      resolved: 0,
    })
  })
})
