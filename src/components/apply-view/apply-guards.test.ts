import { App, TFile } from 'obsidian'

import {
  assembleDiffContent,
  buildDiffEntriesFromLines,
  checkExternalFileStatus,
  entriesToDiffBlocks,
  executeGuardedApplyWrite,
  rebaseEntriesOnDiskChange,
} from './apply-guards'

function makeTFile(path: string, mtime = 1000): TFile {
  const file = Object.create(TFile.prototype) as TFile
  Object.assign(file, {
    path,
    name: path.split('/').pop() ?? path,
    stat: { mtime, ctime: mtime, size: 10 },
  })
  return file
}

function makeMockApp({
  vaultFiles,
  fileContents,
  modifyImpl,
}: {
  vaultFiles: Record<string, TFile>
  fileContents: Record<string, string>
  modifyImpl?: (file: TFile, content: string) => Promise<void>
}) {
  const modify = jest.fn(
    modifyImpl ??
      (async (file: TFile, content: string) => {
        fileContents[file.path] = content
      }),
  )
  const app = {
    workspace: {
      getLeavesOfType: jest.fn(() => []),
    },
    vault: {
      getAbstractFileByPath: jest.fn(
        (path: string) => vaultFiles[path] ?? null,
      ),
      cachedRead: jest.fn(async (file: TFile) => fileContents[file.path] ?? ''),
      modify,
    },
  } as unknown as App

  return { app, modify }
}

describe('assembleDiffContent', () => {
  it('joins unchanged and modified blocks', () => {
    expect(
      assembleDiffContent([
        { type: 'unchanged', value: '# Title' },
        { type: 'modified', originalValue: 'old', modifiedValue: 'new' },
        { type: 'unchanged', value: 'footer' },
      ]),
    ).toBe('# Title\nnew\nfooter')
  })
})

describe('checkExternalFileStatus', () => {
  it('returns clean when disk content matches originalContent', async () => {
    const file = makeTFile('notes/a.md')
    const { app } = makeMockApp({
      vaultFiles: { 'notes/a.md': file },
      fileContents: { 'notes/a.md': 'original' },
    })

    await expect(
      checkExternalFileStatus({ app, file, originalContent: 'original' }),
    ).resolves.toBe('clean')
  })

  it('returns modified when disk content changed during rewrite', async () => {
    const file = makeTFile('notes/a.md')
    const { app } = makeMockApp({
      vaultFiles: { 'notes/a.md': file },
      fileContents: { 'notes/a.md': 'concurrent edit' },
    })

    await expect(
      checkExternalFileStatus({ app, file, originalContent: 'original' }),
    ).resolves.toBe('modified')
  })

  it('returns deleted when file is no longer in vault', async () => {
    const file = makeTFile('notes/a.md')
    const { app } = makeMockApp({
      vaultFiles: {},
      fileContents: {},
    })

    await expect(
      checkExternalFileStatus({ app, file, originalContent: 'original' }),
    ).resolves.toBe('deleted')
  })
})

describe('executeGuardedApplyWrite', () => {
  it('writes changes when file exists and disk content is unchanged', async () => {
    const file = makeTFile('notes/a.md')
    const { app, modify } = makeMockApp({
      vaultFiles: { 'notes/a.md': file },
      fileContents: { 'notes/a.md': 'original' },
    })
    const lockRef = { current: false }

    const result = await executeGuardedApplyWrite({
      app,
      file,
      originalContent: 'original',
      newContent: 'updated',
      lockRef,
    })

    expect(result).toEqual({ status: 'saved' })
    expect(modify).toHaveBeenCalledTimes(1)
    expect(modify).toHaveBeenCalledWith(file, 'updated')
    expect(lockRef.current).toBe(false)
  })

  it('blocks silent overwrite when disk content changed externally', async () => {
    const file = makeTFile('notes/a.md')
    const { app, modify } = makeMockApp({
      vaultFiles: { 'notes/a.md': file },
      fileContents: { 'notes/a.md': 'newer external content' },
    })
    const lockRef = { current: false }

    const result = await executeGuardedApplyWrite({
      app,
      file,
      originalContent: 'original',
      newContent: 'updated',
      lockRef,
    })

    expect(result).toEqual({ status: 'conflict' })
    expect(modify).not.toHaveBeenCalled()
    expect(lockRef.current).toBe(false)
  })

  it('allows intentional overwrite when forceOverwrite is true', async () => {
    const file = makeTFile('notes/a.md')
    const { app, modify } = makeMockApp({
      vaultFiles: { 'notes/a.md': file },
      fileContents: { 'notes/a.md': 'newer external content' },
    })
    const lockRef = { current: false }

    const result = await executeGuardedApplyWrite({
      app,
      file,
      originalContent: 'original',
      newContent: 'updated',
      forceOverwrite: true,
      lockRef,
    })

    expect(result).toEqual({ status: 'saved' })
    expect(modify).toHaveBeenCalledTimes(1)
    expect(modify).toHaveBeenCalledWith(file, 'updated')
  })

  it('blocks write when file was deleted', async () => {
    const file = makeTFile('notes/a.md')
    const { app, modify } = makeMockApp({
      vaultFiles: {},
      fileContents: {},
    })
    const lockRef = { current: false }

    const result = await executeGuardedApplyWrite({
      app,
      file,
      originalContent: 'original',
      newContent: 'updated',
      lockRef,
    })

    expect(result).toEqual({ status: 'deleted' })
    expect(modify).not.toHaveBeenCalled()
  })

  it('catches vault.modify errors cleanly and releases lock', async () => {
    const file = makeTFile('notes/a.md')
    const writeError = new Error('Disk full')
    const { app } = makeMockApp({
      vaultFiles: { 'notes/a.md': file },
      fileContents: { 'notes/a.md': 'original' },
      modifyImpl: async () => {
        throw writeError
      },
    })
    const lockRef = { current: false }

    const result = await executeGuardedApplyWrite({
      app,
      file,
      originalContent: 'original',
      newContent: 'updated',
      lockRef,
    })

    expect(result).toEqual({ status: 'error', error: writeError })
    expect(lockRef.current).toBe(false)
  })

  it('prevents double-click from calling vault.modify more than once', async () => {
    const file = makeTFile('notes/a.md')
    let resolveModify!: () => void
    const modifyPromise = new Promise<void>((resolve) => {
      resolveModify = resolve
    })
    const { app, modify } = makeMockApp({
      vaultFiles: { 'notes/a.md': file },
      fileContents: { 'notes/a.md': 'original' },
      modifyImpl: async () => {
        await modifyPromise
      },
    })
    const lockRef = { current: false }

    const first = executeGuardedApplyWrite({
      app,
      file,
      originalContent: 'original',
      newContent: 'updated',
      lockRef,
    })
    const second = executeGuardedApplyWrite({
      app,
      file,
      originalContent: 'original',
      newContent: 'updated',
      lockRef,
    })

    await expect(second).resolves.toEqual({ status: 'locked' })
    resolveModify()
    await expect(first).resolves.toEqual({ status: 'saved' })
    expect(modify).toHaveBeenCalledTimes(1)
    expect(lockRef.current).toBe(false)
  })
})

describe('rebaseEntriesOnDiskChange', () => {
  it('preserves current, incoming, and both decisions across consecutive reloads even when adjacent lines change on disk', () => {
    const baseContent = ['a1', 'mid', 'a2', 'sep', 'a3'].join('\n')
    const incomingContent = ['b1', 'mid', 'b2', 'sep', 'b3'].join('\n')
    const entries = buildDiffEntriesFromLines(
      baseContent.split('\n'),
      incomingContent.split('\n'),
    )

    // Decide hunk 0 = current, hunk 1 = both, hunk 2 = incoming
    const decided = entries.map((entry) => {
      if (entry.kind !== 'hunk') return entry
      if (entry.block.originalValue === 'a1') {
        return { ...entry, decision: 'current' as const }
      }
      if (entry.block.originalValue === 'a2') {
        return { ...entry, decision: 'both' as const }
      }
      if (entry.block.originalValue === 'a3') {
        return { ...entry, decision: 'incoming' as const }
      }
      return entry
    })

    const disk1 = ['a1', 'mid-disk-1', 'a2', 'sep', 'a3'].join('\n')
    const rebased1 = rebaseEntriesOnDiskChange({
      entries: decided,
      baseContent,
      latestDiskContent: disk1,
    })
    expect(rebased1).not.toBeNull()
    if (!rebased1) return

    expect(assembleDiffContent(entriesToDiffBlocks(rebased1))).toBe(
      ['a1', 'mid-disk-1', 'a2\nb2', 'sep', 'b3'].join('\n'),
    )
    expect(
      entriesToDiffBlocks(rebased1).filter((b) => b.type === 'modified').length,
    ).toBe(0)

    // Second reload modifies another unchanged line
    const disk2 = ['a1', 'mid-disk-1', 'a2', 'sep-disk-2', 'a3'].join('\n')
    const rebased2 = rebaseEntriesOnDiskChange({
      entries: rebased1,
      baseContent: disk1,
      latestDiskContent: disk2,
    })
    expect(rebased2).not.toBeNull()
    if (!rebased2) return

    expect(assembleDiffContent(entriesToDiffBlocks(rebased2))).toBe(
      ['a1', 'mid-disk-1', 'a2\nb2', 'sep-disk-2', 'b3'].join('\n'),
    )
    expect(
      entriesToDiffBlocks(rebased2).filter((b) => b.type === 'modified').length,
    ).toBe(0)
  })

  it('preserves rejected pure insertions and accepted pure deletions across reloads', () => {
    const baseContent = ['top', 'deleted line', 'bottom'].join('\n')
    // Build explicit separate pure insertion + pure deletion entries
    const entries = [
      { kind: 'unchanged' as const, baseLines: ['top'] },
      {
        kind: 'hunk' as const,
        baseLines: [],
        incomingLines: ['inserted line'],
        decision: 'current' as const,
        block: { type: 'modified' as const, modifiedValue: 'inserted line' },
      },
      {
        kind: 'hunk' as const,
        baseLines: ['deleted line'],
        incomingLines: [],
        decision: 'incoming' as const,
        block: { type: 'modified' as const, originalValue: 'deleted line' },
      },
      { kind: 'unchanged' as const, baseLines: ['bottom'] },
    ]

    const latestDiskContent = ['top-edited', 'deleted line', 'bottom'].join(
      '\n',
    )
    const rebased = rebaseEntriesOnDiskChange({
      entries,
      baseContent,
      latestDiskContent,
    })
    expect(rebased).not.toBeNull()
    if (!rebased) return

    const blocks = entriesToDiffBlocks(rebased)
    expect(blocks.filter((b) => b.type === 'modified').length).toBe(0)
    expect(assembleDiffContent(blocks)).toBe(
      ['top-edited', 'bottom'].join('\n'),
    )
  })

  it('re-opens only the overlapping hunk when disk edits a decided hunk and preserves duplicate identical hunks independently', () => {
    const baseContent = ['TODO', 'sep', 'TODO'].join('\n')
    const incomingContent = ['Done', 'sep', 'Done'].join('\n')
    const entries = buildDiffEntriesFromLines(
      baseContent.split('\n'),
      incomingContent.split('\n'),
    )

    let seen = 0
    const decided = entries.map((entry) => {
      if (entry.kind !== 'hunk') return entry
      const decision = seen === 0 ? ('current' as const) : ('both' as const)
      seen += 1
      return { ...entry, decision }
    })

    // External edit modifies only the first TODO
    const latestDiskContent = ['In progress', 'sep', 'TODO'].join('\n')
    const rebased = rebaseEntriesOnDiskChange({
      entries: decided,
      baseContent,
      latestDiskContent,
    })
    expect(rebased).not.toBeNull()
    if (!rebased) return

    const blocks = entriesToDiffBlocks(rebased)
    expect(blocks).toEqual([
      expect.objectContaining({
        type: 'modified',
        originalValue: 'In progress',
        modifiedValue: 'Done',
      }),
      { type: 'unchanged', value: 'sep' },
      { type: 'unchanged', value: 'TODO\nDone' },
    ])
  })
})
