import { App, TFile, TFolder } from 'obsidian'

import { APPLY_VIEW_TYPE } from '../../constants'
import { smartComposerSettingsSchema } from '../../settings/schema/setting.types'
import { ToolCallResponseStatus as Status } from '../../types/tool-call.types'

import { MAX_READ_NOTE_CHARS, VaultToolManager } from './vaultToolManager'

jest.mock('obsidian', () => {
  class MockTFile {
    path: string
    name: string
    stat: { mtime: number; ctime: number; size: number }
    constructor(path: string, mtime = 1700000000000) {
      this.path = path
      this.name = path.split('/').pop() ?? path
      this.stat = { mtime, ctime: mtime, size: 10 }
    }
  }
  class MockTFolder {
    path: string
    name: string
    children: unknown[] = []
    constructor(path: string) {
      this.path = path
      this.name = path.split('/').pop() ?? path
    }
  }
  return {
    TFile: MockTFile,
    TFolder: MockTFolder,
    MarkdownView: class {},
    normalizePath: (p: string) =>
      p
        .replace(/\\/g, '/')
        .replace(/\/+/g, '/')
        .replace(/^\/|\/$/g, ''),
  }
})

type FakeVaultFixture = {
  app: App
  manager: VaultToolManager
  files: Map<string, { file: TFile; content: string }>
  folders: Set<string>
  setViewStateMock: jest.Mock
  cachedReadMock: jest.Mock
  modifyMock: jest.Mock
  createMock: jest.Mock
  createFolderMock: jest.Mock
  resolvedLinks: Record<string, Record<string, number>>
  unresolvedLinks: Record<string, Record<string, number>>
  setExcludePatterns: (patterns: string[]) => void
}

function createFixture(options?: {
  files?: Record<string, { content: string; mtime?: number }>
  excludePatterns?: string[]
  configDir?: string
  resolvedLinks?: Record<string, Record<string, number>>
  unresolvedLinks?: Record<string, Record<string, number>>
  enableVaultTools?: boolean
}): FakeVaultFixture {
  const settings = smartComposerSettingsSchema.parse({})
  settings.ragOptions.excludePatterns = options?.excludePatterns ?? []
  settings.chatOptions.enableVaultTools = options?.enableVaultTools ?? true

  const files = new Map<string, { file: TFile; content: string }>()
  const folders = new Set<string>()

  const registerFile = (path: string, content: string, mtime = 1000) => {
    const file = new (TFile as unknown as new (p: string, m?: number) => TFile)(
      path,
      mtime,
    )
    files.set(path, { file, content })
    const parts = path.split('/')
    let current = ''
    for (let i = 0; i < parts.length - 1; i++) {
      current = current ? `${current}/${parts[i]}` : parts[i]
      folders.add(current)
    }
    return file
  }

  for (const [path, data] of Object.entries(options?.files ?? {})) {
    registerFile(path, data.content, data.mtime ?? 1000)
  }

  const setViewStateMock = jest.fn().mockResolvedValue(undefined)
  const cachedReadMock = jest.fn(async (file: TFile) => {
    const entry = files.get(file.path)
    if (!entry) throw new Error(`Missing file: ${file.path}`)
    return entry.content
  })
  const modifyMock = jest.fn().mockResolvedValue(undefined)
  const createMock = jest.fn(async (path: string, content: string) => {
    return registerFile(path, content, 2000)
  })
  const createFolderMock = jest.fn(async (path: string) => {
    folders.add(path)
  })

  const resolvedLinks: Record<
    string,
    Record<string, number>
  > = options?.resolvedLinks ?? {}
  const unresolvedLinks: Record<
    string,
    Record<string, number>
  > = options?.unresolvedLinks ?? {}

  const app = {
    vault: {
      configDir: options?.configDir ?? '.obsidian',
      getMarkdownFiles: jest.fn(() =>
        Array.from(files.values())
          .map((entry) => entry.file)
          .filter((f) => f.path.endsWith('.md')),
      ),
      getAbstractFileByPath: jest.fn((path: string) => {
        const entry = files.get(path)
        if (entry) return entry.file
        if (folders.has(path)) {
          return new (TFolder as unknown as new (p: string) => TFolder)(path)
        }
        return null
      }),
      cachedRead: cachedReadMock,
      modify: modifyMock,
      create: createMock,
      createFolder: createFolderMock,
    },
    metadataCache: {
      resolvedLinks,
      unresolvedLinks,
    },
    workspace: {
      getLeavesOfType: jest.fn(() => []),
      getLeaf: jest.fn(() => ({
        setViewState: setViewStateMock,
      })),
    },
  } as unknown as App

  const manager = new VaultToolManager(app, () => settings)

  return {
    app,
    manager,
    files,
    folders,
    setViewStateMock,
    cachedReadMock,
    modifyMock,
    createMock,
    createFolderMock,
    resolvedLinks,
    unresolvedLinks,
    setExcludePatterns: (patterns: string[]) => {
      settings.ragOptions.excludePatterns = patterns
    },
  }
}

describe('VaultToolManager', () => {
  it('defaults to disabled and advertises zero tools or blocks calls until opted in', async () => {
    const defaultSettings = smartComposerSettingsSchema.parse({})
    expect(defaultSettings.chatOptions.enableVaultTools).toBe(false)

    const { manager, cachedReadMock } = createFixture({
      enableVaultTools: false,
      files: {
        'Notes/Secret.md': { content: 'Top secret content' },
      },
    })

    expect(manager.isEnabled()).toBe(false)
    expect(manager.listAvailableTools()).toEqual([])

    const res = await manager.callTool({
      id: 'read-disabled',
      name: 'vault_read_note',
      args: JSON.stringify({ path: 'Notes/Secret.md' }),
    })
    expect(res.status).toBe(Status.Error)
    if (res.status === Status.Error) {
      expect(res.error).toContain('disabled')
    }
    expect(cachedReadMock).not.toHaveBeenCalled()
  })

  it('lists all 6 built-in vault tools when opted in', () => {
    const { manager } = createFixture({ enableVaultTools: true })
    expect(manager.isEnabled()).toBe(true)
    const names = manager.listAvailableTools().map((tool) => tool.name)
    expect(names).toEqual([
      'vault_list_files',
      'vault_search_notes',
      'vault_read_note',
      'vault_get_links',
      'vault_propose_edit',
      'vault_create_note',
    ])
  })

  describe('vault_list_files', () => {
    it('lists sorted markdown files while excluding excludePatterns and hidden paths', async () => {
      const { manager } = createFixture({
        files: {
          'Projects/Beta.md': { content: 'beta' },
          'Projects/Alpha.md': { content: 'alpha' },
          'Private/Secret.md': { content: 'secret' },
          '.obsidian/notes.md': { content: 'hidden' },
          'Notes/Overview.md': { content: 'overview' },
        },
        excludePatterns: ['Private/**'],
      })

      const res = await manager.callTool({
        name: 'vault_list_files',
        id: 'list-1',
      })
      expect(res.status).toBe(Status.Success)
      if (res.status === Status.Success) {
        const data = JSON.parse(res.data.text) as {
          files: string[]
          totalMatched: number
          truncated: boolean
        }
        expect(data.files).toEqual([
          'Notes/Overview.md',
          'Projects/Alpha.md',
          'Projects/Beta.md',
        ])
        expect(data.totalMatched).toBe(3)
        expect(data.truncated).toBe(false)
      }
    })

    it('supports folder scoping, limit truncation, and rejects excluded folders', async () => {
      const { manager } = createFixture({
        files: {
          'Projects/A.md': { content: 'a' },
          'Projects/B.md': { content: 'b' },
          'Notes/C.md': { content: 'c' },
        },
        excludePatterns: ['Private/**'],
      })

      const scoped = await manager.callTool({
        name: 'vault_list_files',
        args: JSON.stringify({ folder: 'Projects', limit: 1 }),
        id: 'list-2',
      })
      expect(scoped.status).toBe(Status.Success)
      if (scoped.status === Status.Success) {
        const data = JSON.parse(scoped.data.text) as {
          files: string[]
          totalMatched: number
          truncated: boolean
        }
        expect(data.files).toEqual(['Projects/A.md'])
        expect(data.totalMatched).toBe(2)
        expect(data.truncated).toBe(true)
      }

      const excludedFolder = await manager.callTool({
        name: 'vault_list_files',
        args: JSON.stringify({ folder: 'Private' }),
        id: 'list-3',
      })
      expect(excludedFolder.status).toBe(Status.Error)
      if (excludedFolder.status === Status.Error) {
        expect(excludedFolder.error).toMatch(/access denied|excluded/i)
      }
    })
  })

  describe('vault_search_notes', () => {
    it('finds matching paths and line snippets while filtering excluded patterns', async () => {
      const { manager } = createFixture({
        files: {
          'Notes/Roadmap.md': {
            content: 'Line one\nWe plan to ship Vault Tools soon.\nLine three',
          },
          'Private/VaultSecrets.md': {
            content: 'Vault Tools secret password',
          },
          'Notes/Other.md': {
            content: 'Unrelated content',
          },
        },
        excludePatterns: ['Private/**'],
      })

      const res = await manager.callTool({
        name: 'vault_search_notes',
        args: JSON.stringify({ query: 'vault tools' }),
        id: 'search-1',
      })
      expect(res.status).toBe(Status.Success)
      if (res.status === Status.Success) {
        const data = JSON.parse(res.data.text) as {
          results: {
            path: string
            snippets: { line: number; text: string }[]
          }[]
          truncated: boolean
        }
        expect(data.results).toHaveLength(1)
        expect(data.results[0].path).toBe('Notes/Roadmap.md')
        expect(data.results[0].snippets).toEqual([
          { line: 2, text: 'We plan to ship Vault Tools soon.' },
        ])
        expect(data.truncated).toBe(false)
      }
    })

    it('honors abort signals during search', async () => {
      const { manager } = createFixture({
        files: {
          'Notes/A.md': { content: 'match' },
        },
      })
      const controller = new AbortController()
      controller.abort()

      const res = await manager.callTool({
        name: 'vault_search_notes',
        args: JSON.stringify({ query: 'match' }),
        id: 'search-abort',
        signal: controller.signal,
      })
      expect(res.status).toBe(Status.Aborted)
    })

    it('supports abortToolCall for an in-flight search', async () => {
      const { app, manager } = createFixture({
        files: {
          'Notes/A.md': { content: 'match' },
          'Notes/B.md': { content: 'match' },
        },
      })

      let resolveRead: ((val: string) => void) | undefined
      ;(app.vault.cachedRead as jest.Mock).mockImplementationOnce(
        () =>
          new Promise<string>((resolve) => {
            resolveRead = resolve
          }),
      )

      const promise = manager.callTool({
        name: 'vault_search_notes',
        args: JSON.stringify({ query: 'match' }),
        id: 'search-inflight',
      })

      expect(manager.abortToolCall('search-inflight')).toBe(true)
      resolveRead?.('match')

      const res = await promise
      expect(res.status).toBe(Status.Aborted)
    })
  })

  describe('vault_read_note', () => {
    it('reads line ranges and truncates oversized note content cleanly', async () => {
      const longLine = 'A'.repeat(MAX_READ_NOTE_CHARS + 500)
      const { manager } = createFixture({
        files: {
          'Notes/Lines.md': { content: 'L1\nL2\nL3\nL4' },
          'Notes/Huge.md': { content: longLine },
        },
      })

      const ranged = await manager.callTool({
        name: 'vault_read_note',
        args: JSON.stringify({
          path: 'Notes/Lines.md',
          startLine: 2,
          endLine: 3,
        }),
        id: 'read-1',
      })
      expect(ranged.status).toBe(Status.Success)
      if (ranged.status === Status.Success) {
        const data = JSON.parse(ranged.data.text) as {
          content: string
          truncated: boolean
          startLine: number
          endLine: number
        }
        expect(data.content).toBe('L2\nL3')
        expect(data.truncated).toBe(false)
        expect(data.startLine).toBe(2)
        expect(data.endLine).toBe(3)
      }

      const huge = await manager.callTool({
        name: 'vault_read_note',
        args: JSON.stringify({ path: 'Notes/Huge.md' }),
        id: 'read-2',
      })
      expect(huge.status).toBe(Status.Success)
      if (huge.status === Status.Success) {
        const data = JSON.parse(huge.data.text) as {
          content: string
          truncated: boolean
          returnedChars: number
          totalChars: number
        }
        expect(data.truncated).toBe(true)
        expect(data.returnedChars).toBeLessThanOrEqual(MAX_READ_NOTE_CHARS)
        expect(data.totalChars).toBe(longLine.length)
      }
    })

    it('denies excluded patterns, path traversal, absolute paths, and hidden/config directories', async () => {
      const { manager } = createFixture({
        files: {
          'Private/Secret.md': { content: 'top secret' },
          '.obsidian/app.json': { content: '{}' },
          'custom-config/app.json': { content: '{}' },
        },
        excludePatterns: ['Private/**'],
        configDir: 'custom-config',
      })

      for (const badPath of [
        'Private/Secret.md',
        '../outside.md',
        'Notes/../../outside.md',
        '/etc/passwd',
        'C:\\Windows\\win.ini',
        '.obsidian/app.json',
        'custom-config/app.json',
      ]) {
        const res = await manager.callTool({
          name: 'vault_read_note',
          args: JSON.stringify({ path: badPath }),
          id: `read-deny-${badPath}`,
        })
        expect(res.status).toBe(Status.Error)
        if (res.status === Status.Error) {
          expect(res.error).toMatch(/access denied/i)
        }
      }
    })
  })

  describe('vault_get_links', () => {
    it('returns outgoing, backlinks, and unresolved links while filtering excluded notes', async () => {
      const { manager } = createFixture({
        files: {
          'Notes/Hub.md': { content: 'hub' },
          'Notes/Child.md': { content: 'child' },
          'Notes/Parent.md': { content: 'parent' },
          'Private/Hidden.md': { content: 'hidden' },
        },
        excludePatterns: ['Private/**'],
        resolvedLinks: {
          'Notes/Hub.md': {
            'Notes/Child.md': 1,
            'Private/Hidden.md': 1,
          },
          'Notes/Parent.md': {
            'Notes/Hub.md': 2,
          },
          'Private/Hidden.md': {
            'Notes/Hub.md': 1,
          },
        },
        unresolvedLinks: {
          'Notes/Hub.md': {
            'Missing Note': 1,
            'Private/Draft': 1,
          },
        },
      })

      const res = await manager.callTool({
        name: 'vault_get_links',
        args: JSON.stringify({ path: 'Notes/Hub.md' }),
        id: 'links-1',
      })
      expect(res.status).toBe(Status.Success)
      if (res.status === Status.Success) {
        const data = JSON.parse(res.data.text) as {
          outgoingLinks: string[]
          backlinks: string[]
          unresolvedLinks: string[]
        }
        expect(data.outgoingLinks).toEqual(['Notes/Child.md'])
        expect(data.backlinks).toEqual(['Notes/Parent.md'])
        expect(data.unresolvedLinks).toEqual(['Missing Note'])
      }

      const excludedRes = await manager.callTool({
        name: 'vault_get_links',
        args: JSON.stringify({ path: 'Private/Hidden.md' }),
        id: 'links-excluded',
      })
      expect(excludedRes.status).toBe(Status.Error)
      if (excludedRes.status === Status.Error) {
        expect(excludedRes.error).toMatch(/access denied|excluded/i)
      }
    })
  })

  describe('vault_propose_edit', () => {
    it('opens ApplyView with originalContent, originalMtime, and newContent without modifying disk', async () => {
      const { manager, files, setViewStateMock, modifyMock } = createFixture({
        files: {
          'Notes/Doc.md': { content: 'Old content', mtime: 123456789 },
        },
      })

      const res = await manager.callTool({
        name: 'vault_propose_edit',
        args: JSON.stringify({
          path: 'Notes/Doc.md',
          newContent: 'Updated content',
        }),
        id: 'edit-1',
      })
      expect(res.status).toBe(Status.Success)
      expect(modifyMock).not.toHaveBeenCalled()
      expect(setViewStateMock).toHaveBeenCalledTimes(1)
      expect(setViewStateMock).toHaveBeenCalledWith({
        type: APPLY_VIEW_TYPE,
        active: true,
        state: {
          file: files.get('Notes/Doc.md')?.file,
          originalContent: 'Old content',
          originalMtime: 123456789,
          newContent: 'Updated content',
        },
      })
    })

    it('rejects excluded paths on direct edit attempts', async () => {
      const { manager, setViewStateMock } = createFixture({
        files: {
          'Private/Doc.md': { content: 'Secret' },
        },
        excludePatterns: ['Private/**'],
      })

      const res = await manager.callTool({
        name: 'vault_propose_edit',
        args: JSON.stringify({
          path: 'Private/Doc.md',
          newContent: 'Changed',
        }),
        id: 'edit-excluded',
      })
      expect(res.status).toBe(Status.Error)
      if (res.status === Status.Error) {
        expect(res.error).toMatch(/access denied|excluded/i)
      }
      expect(setViewStateMock).not.toHaveBeenCalled()
    })
  })

  describe('vault_create_note', () => {
    it('creates parent folders and empty placeholder file, then opens ApplyView with proposed content', async () => {
      const { manager, createMock, createFolderMock, setViewStateMock } =
        createFixture()

      const res = await manager.callTool({
        name: 'vault_create_note',
        args: JSON.stringify({
          path: 'Summaries/2026/Overview',
          content: '# Overview\n\nSummary text',
        }),
        id: 'create-1',
      })
      expect(res.status).toBe(Status.Success)
      expect(createFolderMock).toHaveBeenCalledWith('Summaries')
      expect(createFolderMock).toHaveBeenCalledWith('Summaries/2026')
      expect(createMock).toHaveBeenCalledWith('Summaries/2026/Overview.md', '')
      expect(setViewStateMock).toHaveBeenCalledWith({
        type: APPLY_VIEW_TYPE,
        active: true,
        state: expect.objectContaining({
          originalContent: '',
          originalMtime: 2000,
          newContent: '# Overview\n\nSummary text',
        }),
      })
    })

    it('refuses to overwrite existing notes, non-markdown extensions, or excluded paths', async () => {
      const { manager, createMock } = createFixture({
        files: {
          'Notes/Existing.md': { content: 'existing' },
        },
        excludePatterns: ['Private/*.md'],
      })

      const existingRes = await manager.callTool({
        name: 'vault_create_note',
        args: JSON.stringify({ path: 'Notes/Existing.md', content: 'new' }),
        id: 'create-existing',
      })
      expect(existingRes.status).toBe(Status.Error)
      if (existingRes.status === Status.Error) {
        expect(existingRes.error).toMatch(/already exists/i)
      }

      const nonMdRes = await manager.callTool({
        name: 'vault_create_note',
        args: JSON.stringify({ path: 'Scripts/run.js', content: 'alert(1)' }),
        id: 'create-js',
      })
      expect(nonMdRes.status).toBe(Status.Error)
      if (nonMdRes.status === Status.Error) {
        expect(nonMdRes.error).toMatch(/markdown/i)
      }

      const excludedRes = await manager.callTool({
        name: 'vault_create_note',
        args: JSON.stringify({ path: 'Private/Secret', content: 'x' }),
        id: 'create-excluded',
      })
      expect(excludedRes.status).toBe(Status.Error)
      if (excludedRes.status === Status.Error) {
        expect(excludedRes.error).toMatch(/access denied|excluded/i)
      }

      expect(createMock).not.toHaveBeenCalled()
    })
  })
})
