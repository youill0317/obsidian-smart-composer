import {
  AdvancedLinesDiffComputer,
  ILinesDiffComputerOptions,
  LineRangeMapping,
} from 'vscode-diff'

export type DiffSegment = {
  value: string
  changed: boolean
}

export type HunkDecision = 'pending' | 'accepted' | 'rejected' | 'both'

export type UnchangedDiffBlock = {
  type: 'unchanged'
  value: string
}

export type ModifiedDiffBlock = {
  type: 'modified'
  originalValue?: string
  modifiedValue?: string
  originalSegments?: DiffSegment[]
  modifiedSegments?: DiffSegment[]
  decision?: HunkDecision
}

export type DiffBlock = UnchangedDiffBlock | ModifiedDiffBlock

export function getHunkDecision(block: ModifiedDiffBlock): HunkDecision {
  return block.decision ?? 'pending'
}

export function setHunkDecision(
  blocks: DiffBlock[],
  index: number,
  decision: HunkDecision,
): DiffBlock[] {
  const target = blocks[index]
  if (!target || target.type !== 'modified') {
    return blocks
  }
  if (getHunkDecision(target) === decision) {
    return blocks
  }
  return [
    ...blocks.slice(0, index),
    {
      ...target,
      decision,
    },
    ...blocks.slice(index + 1),
  ]
}

export function getResolvedHunkValue(
  block: ModifiedDiffBlock,
): string | undefined {
  const decision = getHunkDecision(block)
  switch (decision) {
    case 'rejected':
      return block.originalValue
    case 'both': {
      const parts = [block.originalValue, block.modifiedValue].filter(
        (value): value is string => value !== undefined && value.length > 0,
      )
      return parts.length > 0 ? parts.join('\n') : undefined
    }
    case 'accepted':
    case 'pending':
    default:
      return block.modifiedValue
  }
}

export function countHunkStates(blocks: DiffBlock[]): {
  total: number
  pending: number
  resolved: number
} {
  let total = 0
  let pending = 0
  for (const block of blocks) {
    if (block.type === 'modified') {
      total += 1
      if (getHunkDecision(block) === 'pending') {
        pending += 1
      }
    }
  }
  return {
    total,
    pending,
    resolved: total - pending,
  }
}

type TextRange = {
  startLineNumber: number
  startColumn: number
  endLineNumber: number
  endColumn: number
}

function positionToOffset(
  lineOffsets: number[],
  lines: string[],
  startLine: number,
  endLineExclusive: number,
  lineNumber: number,
  column: number,
  totalLength: number,
): number {
  if (lineNumber < startLine) {
    return 0
  }
  if (lineNumber >= endLineExclusive) {
    return totalLength
  }
  const localLineIndex = lineNumber - startLine
  const lineLength = lines[localLineIndex].length
  const clampedColumn = Math.max(0, Math.min(column - 1, lineLength))
  return lineOffsets[localLineIndex] + clampedColumn
}

function buildInlineSegments(
  lines: string[],
  startLine: number,
  endLineExclusive: number,
  ranges: TextRange[],
): DiffSegment[] | undefined {
  if (lines.length === 0 || ranges.length === 0) {
    return undefined
  }

  const blockText = lines.join('\n')
  if (blockText.length === 0) {
    return undefined
  }

  const lineOffsets: number[] = []
  let offset = 0
  for (const line of lines) {
    lineOffsets.push(offset)
    offset += line.length + 1
  }

  const rawIntervals: { start: number; end: number }[] = []
  for (const range of ranges) {
    const start = positionToOffset(
      lineOffsets,
      lines,
      startLine,
      endLineExclusive,
      range.startLineNumber,
      range.startColumn,
      blockText.length,
    )
    const end = positionToOffset(
      lineOffsets,
      lines,
      startLine,
      endLineExclusive,
      range.endLineNumber,
      range.endColumn,
      blockText.length,
    )
    if (end > start) {
      rawIntervals.push({ start, end })
    }
  }

  if (rawIntervals.length === 0) {
    return undefined
  }

  rawIntervals.sort((a, b) => a.start - b.start || a.end - b.end)

  const mergedIntervals: { start: number; end: number }[] = []
  for (const interval of rawIntervals) {
    const prev = mergedIntervals[mergedIntervals.length - 1]
    if (prev && interval.start <= prev.end) {
      prev.end = Math.max(prev.end, interval.end)
    } else {
      mergedIntervals.push({ ...interval })
    }
  }

  const segments: DiffSegment[] = []
  let cursor = 0
  for (const interval of mergedIntervals) {
    if (interval.start > cursor) {
      segments.push({
        value: blockText.slice(cursor, interval.start),
        changed: false,
      })
    }
    segments.push({
      value: blockText.slice(interval.start, interval.end),
      changed: true,
    })
    cursor = interval.end
  }
  if (cursor < blockText.length) {
    segments.push({
      value: blockText.slice(cursor),
      changed: false,
    })
  }

  return segments
}

export function createDiffBlocks(
  currentMarkdown: string,
  incomingMarkdown: string,
): DiffBlock[] {
  const blocks: DiffBlock[] = []

  const advOptions: ILinesDiffComputerOptions = {
    ignoreTrimWhitespace: false,
    computeMoves: false,
    maxComputationTimeMs: 0,
  }
  const advDiffComputer = new AdvancedLinesDiffComputer()

  const currentLines = currentMarkdown.split('\n')
  const incomingLines = incomingMarkdown.split('\n')
  const advLineChanges = advDiffComputer.computeDiff(
    currentLines,
    incomingLines,
    advOptions,
  ).changes

  let lastOriginalEndLineNumberExclusive = 1 // 1-indexed
  advLineChanges.forEach((change: LineRangeMapping) => {
    const oStart = change.originalRange.startLineNumber
    const oEnd = change.originalRange.endLineNumberExclusive
    const mStart = change.modifiedRange.startLineNumber
    const mEnd = change.modifiedRange.endLineNumberExclusive

    // Emit unchanged blocks
    if (oStart > lastOriginalEndLineNumberExclusive) {
      const unchangedValue = currentLines
        .slice(lastOriginalEndLineNumberExclusive - 1, oStart - 1)
        .join('\n')
      if (unchangedValue.length > 0) {
        blocks.push({
          type: 'unchanged',
          value: unchangedValue,
        })
      }
    }

    // Emit modified blocks
    const originalSlice = currentLines.slice(oStart - 1, oEnd - 1)
    const modifiedSlice = incomingLines.slice(mStart - 1, mEnd - 1)
    const originalValue = originalSlice.join('\n')
    const modifiedValue = modifiedSlice.join('\n')
    if (originalValue.length > 0 || modifiedValue.length > 0) {
      const hasBothSides = originalValue.length > 0 && modifiedValue.length > 0
      const innerChanges = change.innerChanges
      const originalSegments =
        hasBothSides && innerChanges && innerChanges.length > 0
          ? buildInlineSegments(
              originalSlice,
              oStart,
              oEnd,
              innerChanges.map((inner) => inner.originalRange),
            )
          : undefined
      const modifiedSegments =
        hasBothSides && innerChanges && innerChanges.length > 0
          ? buildInlineSegments(
              modifiedSlice,
              mStart,
              mEnd,
              innerChanges.map((inner) => inner.modifiedRange),
            )
          : undefined

      blocks.push({
        type: 'modified',
        originalValue: originalValue.length > 0 ? originalValue : undefined,
        modifiedValue: modifiedValue.length > 0 ? modifiedValue : undefined,
        ...(originalSegments ? { originalSegments } : {}),
        ...(modifiedSegments ? { modifiedSegments } : {}),
      })
    }

    lastOriginalEndLineNumberExclusive = oEnd
  })

  // Emit final unchanged blocks (if any)
  if (currentLines.length > lastOriginalEndLineNumberExclusive - 1) {
    const unchangedValue = currentLines
      .slice(lastOriginalEndLineNumberExclusive - 1)
      .join('\n')
    if (unchangedValue.length > 0) {
      blocks.push({
        type: 'unchanged',
        value: unchangedValue,
      })
    }
  }

  return blocks
}
