import { App, TFile } from 'obsidian'

import { createDiffBlocks } from '../../utils/chat/diff'

import {
  assembleDiffContent,
  checkExternalFileStatus,
  executeGuardedApplyWrite,
} from './apply-guards'

function makeTFile(path: string, mtime = 1000): TFile {
  const file = Object.create(TFile.prototype) as TFile
  const name = path.split('/').pop() ?? path
  const lastDot = name.lastIndexOf('.')
  const extension = lastDot > 0 ? name.slice(lastDot + 1) : ''
  Object.assign(file, {
    path,
    name,
    extension,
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
  const cachedRead = jest.fn(
    async (file: TFile) => fileContents[file.path] ?? '',
  )
  const app = {
    workspace: {
      getLeavesOfType: jest.fn(() => []),
    },
    vault: {
      getAbstractFileByPath: jest.fn(
        (path: string) => vaultFiles[path] ?? null,
      ),
      cachedRead,
      modify,
    },
  } as unknown as App

  return { app, modify, cachedRead }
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

  it('omits undefined pure deletion blocks without injecting blank lines', () => {
    expect(
      assembleDiffContent([
        {
          type: 'modified',
          originalValue: 'preamble',
          modifiedValue: undefined,
        },
        { type: 'unchanged', value: '---\ntitle: Note\n---' },
      ]),
    ).toBe('---\ntitle: Note\n---')

    expect(
      assembleDiffContent([
        { type: 'unchanged', value: '- item 1' },
        {
          type: 'modified',
          originalValue: '- item 2',
          modifiedValue: undefined,
        },
        { type: 'unchanged', value: '- item 3' },
      ]),
    ).toBe('- item 1\n- item 3')

    expect(
      assembleDiffContent([
        { type: 'modified', originalValue: 'line 1', modifiedValue: undefined },
        { type: 'modified', originalValue: 'line 2', modifiedValue: undefined },
      ]),
    ).toBe('')
  })

  it('preserves empty-string blank lines and trailing newlines', () => {
    expect(
      assembleDiffContent([
        { type: 'unchanged', value: 'Paragraph 1' },
        { type: 'unchanged', value: '' },
        { type: 'unchanged', value: 'Paragraph 2' },
        { type: 'unchanged', value: '' },
      ]),
    ).toBe('Paragraph 1\n\nParagraph 2\n')
  })

  it.each([
    {
      name: 'deletion before YAML frontmatter',
      original: 'Preamble to remove\n---\ntitle: Spec\n---\n\nBody',
      incoming: '---\ntitle: Spec\n---\n\nBody',
    },
    {
      name: 'middle paragraph deletion',
      original: 'First\n\nRemove me\n\nLast',
      incoming: 'First\n\nLast',
    },
    {
      name: 'list item deletion',
      original: '- one\n- two\n- three',
      incoming: '- one\n- three',
    },
    {
      name: 'unchanged single blank line between edits',
      original: 'Alpha v1\n\nBeta v1',
      incoming: 'Alpha v2\n\nBeta v2',
    },
    {
      name: 'preserved trailing newline',
      original: '# Heading\nOld body\n',
      incoming: '# Heading\nNew body\n',
    },
    {
      name: 'pure blank-line insertion',
      original: 'Line A\nLine B',
      incoming: 'Line A\n\nLine B',
    },
    {
      name: 'pure blank-line deletion',
      original: 'Line A\n\nLine B',
      incoming: 'Line A\nLine B',
    },
    {
      name: 'empty file to non-empty content',
      original: '',
      incoming: '# New Note\n\nHello world\n',
    },
    {
      name: 'non-empty content to empty file',
      original: '# Old Note\n\nGoodbye',
      incoming: '',
    },
  ])(
    'round-trips createDiffBlocks + assembleDiffContent for $name',
    ({ original, incoming }) => {
      const blocks = createDiffBlocks(original, incoming)
      expect(assembleDiffContent(blocks)).toBe(incoming)
    },
  )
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

  it.each([
    { path: 'docs/report.pdf', forceOverwrite: false },
    { path: 'images/diagram.png', forceOverwrite: true },
    { path: 'notes/extensionless', forceOverwrite: true },
  ])(
    'blocks writes to non-markdown file "$path" (forceOverwrite=$forceOverwrite)',
    async ({ path, forceOverwrite }) => {
      const file = makeTFile(path)
      const { app, modify, cachedRead } = makeMockApp({
        vaultFiles: { [path]: file },
        fileContents: { [path]: 'binary-bytes' },
      })
      const lockRef = { current: false }

      const result = await executeGuardedApplyWrite({
        app,
        file,
        originalContent: 'binary-bytes',
        newContent: '# Rewritten text',
        forceOverwrite,
        lockRef,
      })

      expect(result.status).toBe('error')
      if (result.status === 'error') {
        expect(result.error).toBeInstanceOf(Error)
        expect((result.error as Error).message).toContain('markdown (.md)')
      }
      expect(modify).not.toHaveBeenCalled()
      expect(cachedRead).not.toHaveBeenCalled()
      expect(lockRef.current).toBe(false)
    },
  )

  it('allows writes to uppercase .MD files', async () => {
    const file = makeTFile('notes/UPPER.MD')
    const { app, modify } = makeMockApp({
      vaultFiles: { 'notes/UPPER.MD': file },
      fileContents: { 'notes/UPPER.MD': 'original' },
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
    expect(modify).toHaveBeenCalledWith(file, 'updated')
    expect(lockRef.current).toBe(false)
  })
})
