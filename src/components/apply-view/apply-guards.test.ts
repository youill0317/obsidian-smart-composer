import { App, TFile, TFolder } from 'obsidian'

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

function makeTFolder(path: string): TFolder {
  const folder = Object.create(TFolder.prototype) as TFolder
  Object.assign(folder, {
    path,
    name: path.split('/').pop() ?? path,
    children: [],
  })
  return folder
}

function makeMockApp({
  vaultFiles,
  fileContents,
  modifyImpl,
}: {
  vaultFiles: Record<string, TFile | TFolder>
  fileContents: Record<string, string>
  modifyImpl?: (file: TFile, content: string) => Promise<void>
}) {
  const modify = jest.fn(
    modifyImpl ??
      (async (file: TFile, content: string) => {
        fileContents[file.path] = content
      }),
  )
  const create = jest.fn(async (path: string, content: string) => {
    const file = makeTFile(path)
    vaultFiles[path] = file
    fileContents[path] = content
    return file
  })
  const createFolder = jest.fn(async (path: string) => {
    const folder = makeTFolder(path)
    vaultFiles[path] = folder
    return folder
  })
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
      create,
      createFolder,
    },
  } as unknown as App

  return { app, modify, create, createFolder }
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

  it('creates parent folders and new file when targetPath is staged without an existing TFile', async () => {
    const { app, create, createFolder, modify } = makeMockApp({
      vaultFiles: {},
      fileContents: {},
    })
    const lockRef = { current: false }
    const onFileSaved = jest.fn()

    const result = await executeGuardedApplyWrite({
      app,
      targetPath: 'Project/Sub/Scan.md',
      originalContent: '',
      newContent: '# Extracted',
      lockRef,
      onFileSaved,
    })

    expect(result).toEqual({ status: 'saved' })
    expect(createFolder).toHaveBeenCalledWith('Project')
    expect(createFolder).toHaveBeenCalledWith('Project/Sub')
    expect(create).toHaveBeenCalledWith('Project/Sub/Scan.md', '# Extracted')
    expect(modify).not.toHaveBeenCalled()
    expect(onFileSaved).toHaveBeenCalledWith(
      expect.objectContaining({ path: 'Project/Sub/Scan.md' }),
    )
    expect(lockRef.current).toBe(false)
  })

  it('blocks silent overwrite with conflict when a file appears at targetPath in new-file mode', async () => {
    const appeared = makeTFile('Project/Scan.md')
    const { app, create, modify } = makeMockApp({
      vaultFiles: { 'Project/Scan.md': appeared },
      fileContents: { 'Project/Scan.md': 'user note' },
    })
    const lockRef = { current: false }
    const onFileSaved = jest.fn()

    const result = await executeGuardedApplyWrite({
      app,
      targetPath: 'Project/Scan.md',
      originalContent: '',
      newContent: '# OCR output',
      lockRef,
      onFileSaved,
    })

    expect(result).toEqual({ status: 'conflict' })
    expect(create).not.toHaveBeenCalled()
    expect(modify).not.toHaveBeenCalled()
    expect(onFileSaved).not.toHaveBeenCalled()
  })

  it('returns error when a folder exists at targetPath in new-file mode', async () => {
    const folder = makeTFolder('Project/Scan.md')
    const { app, create, modify } = makeMockApp({
      vaultFiles: { 'Project/Scan.md': folder },
      fileContents: {},
    })
    const lockRef = { current: false }

    const result = await executeGuardedApplyWrite({
      app,
      targetPath: 'Project/Scan.md',
      originalContent: '',
      newContent: '# OCR output',
      lockRef,
    })

    expect(result.status).toBe('error')
    expect(create).not.toHaveBeenCalled()
    expect(modify).not.toHaveBeenCalled()
  })
})
