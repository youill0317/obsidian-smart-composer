import { App } from 'obsidian'

import { PGLITE_DB_PATH } from '../../constants'
import type { DatabaseManager } from '../DatabaseManager'

import { INITIAL_MIGRATION_MARKER, ROOT_DIR, TEMPLATE_DIR } from './constants'
import { migrateToJsonDatabase } from './migrateToJsonDatabase'

jest.mock('path-browserify', () => ({
  __esModule: true,
  default:
    jest.requireActual<typeof import('path-browserify')>('path-browserify'),
}))

type MockVault = {
  app: App
  files: Map<string, string>
  binaryFiles: Map<string, ArrayBuffer>
  dirs: Set<string>
}

function createMockVault(options?: {
  legacyArchiveBytes?: Uint8Array
  textFiles?: Record<string, string>
}): MockVault {
  const files = new Map<string, string>(
    Object.entries(options?.textFiles ?? {}),
  )
  const binaryFiles = new Map<string, ArrayBuffer>()
  const dirs = new Set<string>()

  if (options?.legacyArchiveBytes) {
    const copy = options.legacyArchiveBytes.slice()
    binaryFiles.set(PGLITE_DB_PATH, copy.buffer)
  }

  const adapter = {
    exists: jest.fn(
      async (p: string) => dirs.has(p) || files.has(p) || binaryFiles.has(p),
    ),
    mkdir: jest.fn(async (p: string) => {
      dirs.add(p)
    }),
    write: jest.fn(async (p: string, content: string) => {
      const parent = p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : ''
      if (parent && !dirs.has(parent)) {
        throw new Error(`Parent directory does not exist: ${parent}`)
      }
      files.set(p, content)
    }),
    read: jest.fn(async (p: string) => {
      const content = files.get(p)
      if (content === undefined) {
        throw new Error(`File not found: ${p}`)
      }
      return content
    }),
    readBinary: jest.fn(async (p: string) => {
      const data = binaryFiles.get(p)
      if (!data) {
        throw new Error(`Binary file not found: ${p}`)
      }
      return data.slice(0)
    }),
    list: jest.fn(async (dir: string) => ({
      files: [...files.keys()].filter((p) => p.startsWith(`${dir}/`)),
      folders: [],
    })),
    remove: jest.fn(async (p: string) => {
      files.delete(p)
      binaryFiles.delete(p)
    }),
  }

  return {
    app: { vault: { adapter } } as unknown as App,
    files,
    binaryFiles,
    dirs,
  }
}

describe('migrateToJsonDatabase', () => {
  beforeEach(() => {
    jest.clearAllMocks()
  })

  it('writes the completion marker on a fresh vault without opening the legacy database', async () => {
    const vault = createMockVault()
    const getDbManager = jest.fn(async () => null)
    const onComplete = jest.fn()

    await migrateToJsonDatabase(vault.app, getDbManager, onComplete)

    expect(getDbManager).not.toHaveBeenCalled()
    expect(vault.dirs.has(ROOT_DIR)).toBe(true)
    expect(vault.files.has(`${ROOT_DIR}/${INITIAL_MIGRATION_MARKER}`)).toBe(
      true,
    )
    expect(onComplete).toHaveBeenCalledTimes(1)

    // Subsequent launch is a no-op
    await migrateToJsonDatabase(vault.app, getDbManager, onComplete)
    expect(getDbManager).not.toHaveBeenCalled()
    expect(onComplete).toHaveBeenCalledTimes(1)
  })

  it('migrates legacy JSON chat history when the PGlite archive is absent', async () => {
    const legacyChat = {
      schemaVersion: 3,
      id: '11111111-1111-1111-1111-111111111111',
      title: 'Legacy chat',
      createdAt: 1700000000000,
      updatedAt: 1700000001000,
      messages: [],
    }
    const vault = createMockVault({
      textFiles: {
        '.smtcmp_chat_histories/chat_list.json': JSON.stringify([
          {
            schemaVersion: legacyChat.schemaVersion,
            id: legacyChat.id,
            title: legacyChat.title,
            createdAt: legacyChat.createdAt,
            updatedAt: legacyChat.updatedAt,
          },
        ]),
        [`.smtcmp_chat_histories/${legacyChat.id}.json`]:
          JSON.stringify(legacyChat),
      },
    })
    vault.dirs.add('.smtcmp_chat_histories')
    vault.dirs.add(`${ROOT_DIR}/chats`)
    const getDbManager = jest.fn(async () => null)

    await migrateToJsonDatabase(vault.app, getDbManager)

    expect(getDbManager).not.toHaveBeenCalled()
    const migratedChats = [...vault.files.keys()].filter((p) =>
      p.startsWith(`${ROOT_DIR}/chats/`),
    )
    expect(migratedChats).toHaveLength(1)
    expect(vault.files.has(`${ROOT_DIR}/${INITIAL_MIGRATION_MARKER}`)).toBe(
      true,
    )
  })

  it('automatically migrates legacy templates from the PGlite archive into JSON storage', async () => {
    const archiveBytes = new Uint8Array([0x1f, 0x8b, 0x08, 0x00])
    const vault = createMockVault({ legacyArchiveBytes: archiveBytes })
    vault.dirs.add(`${ROOT_DIR}/${TEMPLATE_DIR}`)

    const deleteTemplate = jest.fn(async () => true)
    const findAllTemplates = jest.fn(async () => [
      {
        id: 'tpl-1',
        name: 'Daily Review',
        content: { nodes: [] },
        createdAt: new Date(1700000000000),
        updatedAt: new Date(1700000000000),
      },
    ])
    const fakeDbManager = {
      getTemplateManager: () => ({
        findAllTemplates,
        deleteTemplate,
      }),
    } as unknown as DatabaseManager
    const getDbManager = jest.fn(async () => fakeDbManager)
    const onComplete = jest.fn()

    await migrateToJsonDatabase(vault.app, getDbManager, onComplete)

    expect(getDbManager).toHaveBeenCalledTimes(1)
    expect(findAllTemplates).toHaveBeenCalledTimes(1)
    expect(deleteTemplate).toHaveBeenCalledWith('tpl-1')
    const migratedTemplates = [...vault.files.keys()].filter((p) =>
      p.startsWith(`${ROOT_DIR}/${TEMPLATE_DIR}/`),
    )
    expect(migratedTemplates).toHaveLength(1)
    expect(vault.files.has(`${ROOT_DIR}/${INITIAL_MIGRATION_MARKER}`)).toBe(
      true,
    )
    expect(onComplete).toHaveBeenCalledTimes(1)
    // Legacy archive remains untouched on disk
    const storedArchive = vault.binaryFiles.get(PGLITE_DB_PATH)
    expect(new Uint8Array(storedArchive ?? new ArrayBuffer(0))).toEqual(
      archiveBytes,
    )
  })

  it('skips opening the legacy database when initial migration marker already exists', async () => {
    const archiveBytes = new Uint8Array([0x1f, 0x8b, 0x08, 0x00])
    const vault = createMockVault({
      legacyArchiveBytes: archiveBytes,
      textFiles: {
        [`${ROOT_DIR}/${INITIAL_MIGRATION_MARKER}`]: 'completed',
      },
    })
    const getDbManager = jest.fn(async () => null)
    const onComplete = jest.fn()

    await migrateToJsonDatabase(vault.app, getDbManager, onComplete)

    expect(getDbManager).not.toHaveBeenCalled()
    expect(onComplete).not.toHaveBeenCalled()
  })
})
