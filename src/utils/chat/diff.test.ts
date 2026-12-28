import { AdvancedLinesDiffComputer } from 'vscode-diff'

import { assembleDiffContent } from '../../components/apply-view/apply-guards'

import {
  DEFAULT_MAX_DIFF_COMPUTATION_TIME_MS,
  DiffBlock,
  createDiffBlocks,
  createDiffBlocksWithMeta,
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
        maxComputationTimeMs: DEFAULT_MAX_DIFF_COMPUTATION_TIME_MS,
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

  it('passes a positive finite default maxComputationTimeMs (regression guard against 0)', () => {
    const computeDiffSpy = jest.spyOn(
      AdvancedLinesDiffComputer.prototype,
      'computeDiff',
    )

    try {
      createDiffBlocks('Alpha line', 'Beta line')

      expect(computeDiffSpy).toHaveBeenCalledTimes(1)
      const options = computeDiffSpy.mock.calls[0][2]
      expect(options.maxComputationTimeMs).toBe(
        DEFAULT_MAX_DIFF_COMPUTATION_TIME_MS,
      )
      expect(options.maxComputationTimeMs).toBeGreaterThan(0)
      expect(Number.isFinite(options.maxComputationTimeMs)).toBe(true)
    } finally {
      computeDiffSpy.mockRestore()
    }
  })

  it('supports optional maxComputationTimeMs override and exposes hitTimeout metadata with exact round-trip fallback', () => {
    const origLines: string[] = []
    const modLines: string[] = []
    for (let i = 0; i < 400; i++) {
      origLines.push(
        `## Section ${i} original heading alpha-${i} beta-${i * 7} gamma-${i * 13}`,
      )
      modLines.push(
        `### Rewritten part ${400 - i} narrative delta-${i * 3} epsilon-${i * 11}`,
      )
    }
    const original = origLines.join('\n')
    const incoming = modLines.join('\n')

    // Small budget triggers timeout fallback on heavily rewritten note
    const timedOutResult = createDiffBlocksWithMeta(original, incoming, {
      maxComputationTimeMs: 1,
    })

    expect(timedOutResult.hitTimeout).toBe(true)
    expect(timedOutResult.blocks.length).toBeGreaterThan(0)
    expect(assembleDiffContent(timedOutResult.blocks)).toBe(incoming)

    // Preserves every line of currentMarkdown in the fallback blocks as well
    const reconstructedOriginal = timedOutResult.blocks
      .map((block) =>
        block.type === 'modified' ? block.originalValue : block.value,
      )
      .filter((value): value is string => value !== undefined)
      .join('\n')
    expect(reconstructedOriginal).toBe(original)

    // Normal small edits complete without hitting timeout
    const normalResult = createDiffBlocksWithMeta(
      'Line 1\nOld line 2\nLine 3',
      'Line 1\nNew line 2\nLine 3',
    )
    expect(normalResult.hitTimeout).toBe(false)
    expect(assembleDiffContent(normalResult.blocks)).toBe(
      'Line 1\nNew line 2\nLine 3',
    )
  })
})
