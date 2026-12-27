import { App, TFile } from 'obsidian'
import {
  AdvancedLinesDiffComputer,
  ILinesDiffComputerOptions,
} from 'vscode-diff'

import { DiffBlock, createDiffBlocks } from '../../utils/chat/diff'
import { readTFileContent } from '../../utils/obsidian'

export type ExternalFileStatus = 'clean' | 'modified' | 'deleted'

export type HunkDecision = 'current' | 'incoming' | 'both'

export type TrackedDiffBlock = DiffBlock & {
  entryIndex?: number
}

export type DiffEntry =
  | {
      kind: 'unchanged'
      baseLines: string[]
    }
  | {
      kind: 'hunk'
      baseLines: string[]
      incomingLines: string[]
      decision: HunkDecision | null
      block: Extract<DiffBlock, { type: 'modified' }>
    }

const DIFF_COMPUTER_OPTIONS: ILinesDiffComputerOptions = {
  ignoreTrimWhitespace: false,
  computeMoves: false,
  maxComputationTimeMs: 0,
}

export function resolveModifiedBlock(
  block: Extract<DiffBlock, { type: 'modified' }>,
  decision: HunkDecision,
): DiffBlock | null {
  if (decision === 'current') {
    if (!block.originalValue) {
      return null
    }
    return {
      type: 'unchanged',
      value: block.originalValue,
    }
  }
  if (decision === 'incoming') {
    if (!block.modifiedValue) {
      return null
    }
    return {
      type: 'unchanged',
      value: block.modifiedValue,
    }
  }
  return {
    type: 'unchanged',
    value: [block.originalValue, block.modifiedValue]
      .filter(Boolean)
      .join('\n'),
  }
}

export function entriesToDiffBlocks(entries: DiffEntry[]): TrackedDiffBlock[] {
  const blocks: TrackedDiffBlock[] = []
  entries.forEach((entry, entryIndex) => {
    if (entry.kind === 'unchanged') {
      const value = entry.baseLines.join('\n')
      if (value.length > 0) {
        blocks.push({ type: 'unchanged', value })
      }
      return
    }
    if (entry.decision === null) {
      blocks.push({
        ...entry.block,
        entryIndex,
      })
      return
    }
    const resolved = resolveModifiedBlock(entry.block, entry.decision)
    if (resolved !== null) {
      blocks.push(resolved)
    }
  })
  return blocks
}

export function buildDiffEntriesFromLines(
  baseLines: string[],
  incomingLines: string[],
  existingModifiedBlocks?: Extract<DiffBlock, { type: 'modified' }>[],
): DiffEntry[] {
  if (baseLines.length === 0 && incomingLines.length === 0) {
    return []
  }
  if (baseLines.length === 0) {
    const modifiedValue = incomingLines.join('\n')
    return [
      {
        kind: 'hunk',
        baseLines: [],
        incomingLines,
        decision: null,
        block: {
          type: 'modified',
          modifiedValue: modifiedValue.length > 0 ? modifiedValue : undefined,
        },
      },
    ]
  }
  if (incomingLines.length === 0) {
    const originalValue = baseLines.join('\n')
    return [
      {
        kind: 'hunk',
        baseLines,
        incomingLines: [],
        decision: null,
        block: {
          type: 'modified',
          originalValue: originalValue.length > 0 ? originalValue : undefined,
        },
      },
    ]
  }

  const advDiffComputer = new AdvancedLinesDiffComputer()
  const lineChanges = advDiffComputer.computeDiff(
    baseLines,
    incomingLines,
    DIFF_COMPUTER_OPTIONS,
  ).changes

  const modifiedBlocks =
    existingModifiedBlocks ??
    createDiffBlocks(baseLines.join('\n'), incomingLines.join('\n')).filter(
      (b): b is Extract<DiffBlock, { type: 'modified' }> =>
        b.type === 'modified',
    )

  const entries: DiffEntry[] = []
  let lastOriginalEnd = 0
  let modifiedBlockCursor = 0

  for (const change of lineChanges) {
    const oStart = change.originalRange.startLineNumber - 1
    const oEnd = change.originalRange.endLineNumberExclusive - 1
    const mStart = change.modifiedRange.startLineNumber - 1
    const mEnd = change.modifiedRange.endLineNumberExclusive - 1

    if (oStart > lastOriginalEnd) {
      entries.push({
        kind: 'unchanged',
        baseLines: baseLines.slice(lastOriginalEnd, oStart),
      })
    }

    const originalSlice = baseLines.slice(oStart, oEnd)
    const modifiedSlice = incomingLines.slice(mStart, mEnd)
    const originalValue = originalSlice.join('\n')
    const modifiedValue = modifiedSlice.join('\n')

    if (originalValue.length > 0 || modifiedValue.length > 0) {
      const matchedBlock = modifiedBlocks[modifiedBlockCursor]
      modifiedBlockCursor += 1
      entries.push({
        kind: 'hunk',
        baseLines: originalSlice,
        incomingLines: modifiedSlice,
        decision: null,
        block: matchedBlock ?? {
          type: 'modified',
          originalValue: originalValue.length > 0 ? originalValue : undefined,
          modifiedValue: modifiedValue.length > 0 ? modifiedValue : undefined,
        },
      })
    } else if (originalSlice.length > 0) {
      entries.push({
        kind: 'unchanged',
        baseLines: originalSlice,
      })
    }

    lastOriginalEnd = oEnd
  }

  if (baseLines.length > lastOriginalEnd) {
    entries.push({
      kind: 'unchanged',
      baseLines: baseLines.slice(lastOriginalEnd),
    })
  }

  return entries
}

type DiskLineChange = {
  oStart: number
  oEnd: number
  replacementLines: string[]
}

function entryOverlapsDiskChange(
  entry: DiffEntry,
  eStart: number,
  eEnd: number,
  change: DiskLineChange,
): boolean {
  if (change.oStart === change.oEnd) {
    const pos = change.oStart
    if (entry.kind === 'unchanged') {
      return eStart <= pos && pos <= eEnd
    }
    if (eStart === eEnd) {
      return eStart === pos
    }
    return eStart < pos && pos < eEnd
  }
  if (eStart === eEnd) {
    return change.oStart < eStart && eStart < change.oEnd
  }
  return eStart < change.oEnd && change.oStart < eEnd
}

function applyDiskChangesToBaseSpan(
  baseLines: string[],
  spanStart: number,
  spanEnd: number,
  changes: DiskLineChange[],
): string[] {
  const result: string[] = []
  let cursor = spanStart
  for (const change of changes) {
    if (change.oStart > cursor) {
      result.push(...baseLines.slice(cursor, change.oStart))
    }
    result.push(...change.replacementLines)
    cursor = change.oEnd
  }
  if (spanEnd > cursor) {
    result.push(...baseLines.slice(cursor, spanEnd))
  }
  return result
}

function mergeAdjacentUnchanged(entries: DiffEntry[]): DiffEntry[] {
  const merged: DiffEntry[] = []
  for (const entry of entries) {
    const prev = merged[merged.length - 1]
    if (entry.kind === 'unchanged' && prev && prev.kind === 'unchanged') {
      merged[merged.length - 1] = {
        kind: 'unchanged',
        baseLines: [...prev.baseLines, ...entry.baseLines],
      }
    } else {
      merged.push(entry)
    }
  }
  return merged
}

export function rebaseEntriesOnDiskChange({
  entries,
  baseContent,
  latestDiskContent,
}: {
  entries: DiffEntry[]
  baseContent: string
  latestDiskContent: string
}): DiffEntry[] | null {
  const baseLines = baseContent.split('\n')
  const diskLines = latestDiskContent.split('\n')
  const advDiffComputer = new AdvancedLinesDiffComputer()
  const rawChanges = advDiffComputer.computeDiff(
    baseLines,
    diskLines,
    DIFF_COMPUTER_OPTIONS,
  ).changes

  if (rawChanges.length === 0) {
    return entries
  }

  const diskChanges: DiskLineChange[] = rawChanges.map((change) => ({
    oStart: change.originalRange.startLineNumber - 1,
    oEnd: change.originalRange.endLineNumberExclusive - 1,
    replacementLines: diskLines.slice(
      change.modifiedRange.startLineNumber - 1,
      change.modifiedRange.endLineNumberExclusive - 1,
    ),
  }))

  const entryRanges: { start: number; end: number }[] = []
  let lineCursor = 0
  for (const entry of entries) {
    const start = lineCursor
    const end = lineCursor + entry.baseLines.length
    entryRanges.push({ start, end })
    lineCursor = end
  }

  const hasPreservedDecision = entries.some((entry, idx) => {
    if (entry.kind !== 'hunk' || entry.decision === null) {
      return false
    }
    const range = entryRanges[idx]
    return !diskChanges.some((change) =>
      entryOverlapsDiskChange(entry, range.start, range.end, change),
    )
  })
  if (!hasPreservedDecision) {
    return null
  }

  const result: DiffEntry[] = []
  let entryIdx = 0
  let changeIdx = 0

  while (entryIdx < entries.length || changeIdx < diskChanges.length) {
    if (changeIdx >= diskChanges.length) {
      result.push(entries[entryIdx])
      entryIdx += 1
      continue
    }

    const nextChange = diskChanges[changeIdx]

    if (entryIdx >= entries.length) {
      if (nextChange.replacementLines.length > 0) {
        result.push({
          kind: 'unchanged',
          baseLines: nextChange.replacementLines,
        })
      }
      changeIdx += 1
      continue
    }

    const entry = entries[entryIdx]
    const range = entryRanges[entryIdx]

    // Pure disk insertion strictly before this entry
    if (
      nextChange.oStart === nextChange.oEnd &&
      nextChange.oStart < range.start
    ) {
      if (nextChange.replacementLines.length > 0) {
        result.push({
          kind: 'unchanged',
          baseLines: nextChange.replacementLines,
        })
      }
      changeIdx += 1
      continue
    }

    // Pure disk insertion at boundary between previous hunk and current hunk
    if (
      nextChange.oStart === nextChange.oEnd &&
      nextChange.oStart === range.start &&
      entry.kind === 'hunk' &&
      range.start < range.end
    ) {
      if (nextChange.replacementLines.length > 0) {
        result.push({
          kind: 'unchanged',
          baseLines: nextChange.replacementLines,
        })
      }
      changeIdx += 1
      continue
    }

    // Entry ends before nextChange starts without overlapping
    if (!entryOverlapsDiskChange(entry, range.start, range.end, nextChange)) {
      if (range.end <= nextChange.oStart) {
        result.push(entry)
        entryIdx += 1
        continue
      }
      // nextChange ends before entry starts (should not happen for non-insertions, guard safely)
      if (nextChange.replacementLines.length > 0) {
        result.push({
          kind: 'unchanged',
          baseLines: nextChange.replacementLines,
        })
      }
      changeIdx += 1
      continue
    }

    // Collect transitively overlapping entries and disk changes
    let groupEntryEnd = entryIdx + 1
    let groupChangeEnd = changeIdx + 1
    let expanded = true

    while (expanded) {
      expanded = false
      const lastChange = diskChanges[groupChangeEnd - 1]
      while (
        groupEntryEnd < entries.length &&
        entryOverlapsDiskChange(
          entries[groupEntryEnd],
          entryRanges[groupEntryEnd].start,
          entryRanges[groupEntryEnd].end,
          lastChange,
        )
      ) {
        groupEntryEnd += 1
        expanded = true
      }

      const lastEntry = entries[groupEntryEnd - 1]
      const lastEntryRange = entryRanges[groupEntryEnd - 1]
      while (
        groupChangeEnd < diskChanges.length &&
        entryOverlapsDiskChange(
          lastEntry,
          lastEntryRange.start,
          lastEntryRange.end,
          diskChanges[groupChangeEnd],
        )
      ) {
        groupChangeEnd += 1
        expanded = true
      }
    }

    const groupEntries = entries.slice(entryIdx, groupEntryEnd)
    const groupChanges = diskChanges.slice(changeIdx, groupChangeEnd)
    const spanStart = entryRanges[entryIdx].start
    const spanEnd = entryRanges[groupEntryEnd - 1].end

    const hasHunk = groupEntries.some((e) => e.kind === 'hunk')
    const spanDiskLines = applyDiskChangesToBaseSpan(
      baseLines,
      spanStart,
      spanEnd,
      groupChanges,
    )

    if (!hasHunk) {
      if (spanDiskLines.length > 0) {
        result.push({
          kind: 'unchanged',
          baseLines: spanDiskLines,
        })
      }
    } else {
      const spanIncomingLines = groupEntries.flatMap((e) =>
        e.kind === 'unchanged' ? e.baseLines : e.incomingLines,
      )
      result.push(
        ...buildDiffEntriesFromLines(spanDiskLines, spanIncomingLines),
      )
    }

    entryIdx = groupEntryEnd
    changeIdx = groupChangeEnd
  }

  return mergeAdjacentUnchanged(result)
}

export type GuardedWriteResult =
  | { status: 'locked' }
  | { status: 'deleted' }
  | { status: 'conflict' }
  | { status: 'saved' }
  | { status: 'error'; error: unknown }

export const assembleDiffContent = (diff: DiffBlock[]): string => {
  return diff
    .map((diffBlock) => {
      if (diffBlock.type === 'modified') {
        return diffBlock.modifiedValue
      }
      return diffBlock.value
    })
    .join('\n')
}

export const checkExternalFileStatus = async ({
  app,
  file,
  originalContent,
}: {
  app: App
  file: TFile
  originalContent: string
}): Promise<ExternalFileStatus> => {
  const existing = app.vault.getAbstractFileByPath(file.path)
  if (!(existing instanceof TFile)) {
    return 'deleted'
  }
  const currentContent = await readTFileContent(existing, app)
  return currentContent !== originalContent ? 'modified' : 'clean'
}

export const executeGuardedApplyWrite = async ({
  app,
  file,
  originalContent,
  newContent,
  forceOverwrite = false,
  lockRef,
}: {
  app: App
  file: TFile
  originalContent: string
  newContent: string
  forceOverwrite?: boolean
  lockRef: { current: boolean }
}): Promise<GuardedWriteResult> => {
  if (lockRef.current) {
    return { status: 'locked' }
  }

  lockRef.current = true
  try {
    const existing = app.vault.getAbstractFileByPath(file.path)
    if (!(existing instanceof TFile)) {
      return { status: 'deleted' }
    }

    if (!forceOverwrite) {
      const currentContent = await readTFileContent(existing, app)
      if (currentContent !== originalContent) {
        return { status: 'conflict' }
      }
    }

    await app.vault.modify(existing, newContent)
    return { status: 'saved' }
  } catch (error) {
    return { status: 'error', error }
  } finally {
    lockRef.current = false
  }
}
