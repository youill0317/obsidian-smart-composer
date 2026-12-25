import { App, TFile } from 'obsidian'

import {
  assembleDiffContent,
  checkExternalFileStatus,
  executeGuardedApplyWrite,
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

  it('assembles resolved hunk decisions and applies modifiedValue for pending hunks', () => {
    expect(
      assembleDiffContent([
        { type: 'unchanged', value: '# Title' },
        {
          type: 'modified',
          originalValue: 'orig 1',
          modifiedValue: 'ai 1',
          decision: 'accepted',
        },
        {
          type: 'modified',
          originalValue: 'orig 2',
          modifiedValue: 'ai 2',
          decision: 'rejected',
        },
        {
          type: 'modified',
          originalValue: 'orig 3',
          modifiedValue: 'ai 3',
          decision: 'both',
        },
        {
          type: 'modified',
          originalValue: 'orig 4',
          modifiedValue: 'ai 4',
          decision: 'pending',
        },
      ]),
    ).toBe('# Title\nai 1\norig 2\norig 3\nai 3\nai 4')
  })

  it('omits empty sides without inserting blank lines on pure insertions and deletions', () => {
    // Pure insertion rejected (Keep Original) -> omits inserted line cleanly
    expect(
      assembleDiffContent([
        { type: 'unchanged', value: 'Line 1' },
        {
          type: 'modified',
          originalValue: undefined,
          modifiedValue: 'Line 2',
          decision: 'rejected',
        },
        { type: 'unchanged', value: 'Line 3' },
      ]),
    ).toBe('Line 1\nLine 3')

    // Pure deletion accepted (Use AI Edit) -> omits deleted line cleanly
    expect(
      assembleDiffContent([
        { type: 'unchanged', value: 'Line 1' },
        {
          type: 'modified',
          originalValue: 'Line 2',
          modifiedValue: undefined,
          decision: 'accepted',
        },
        { type: 'unchanged', value: 'Line 3' },
      ]),
    ).toBe('Line 1\nLine 3')
  })

  it('returns original text when there are zero modified hunks', () => {
    expect(
      assembleDiffContent([{ type: 'unchanged', value: 'Same\nContent' }]),
    ).toBe('Same\nContent')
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
