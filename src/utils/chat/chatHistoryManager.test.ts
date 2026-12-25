import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'

import { App } from 'obsidian'

import {
  CHAT_DIR,
  INITIAL_MIGRATION_MARKER,
  ROOT_DIR,
} from '../../database/json/constants'
import { migrateToJsonDatabase } from '../../database/json/migrateToJsonDatabase'
import { ChatConversation } from '../../types/chat'

import { ChatConversationManager } from './chatHistoryManager'

jest.mock('path-browserify', () => ({
  __esModule: true,
  default:
    jest.requireActual<typeof import('path-browserify')>('path-browserify'),
}))

type MockAdapter = {
  exists: jest.Mock<Promise<boolean>, [string]>
  mkdir: jest.Mock<Promise<void>, [string]>
  read: jest.Mock<Promise<string>, [string]>
  write: jest.Mock<Promise<void>, [string, string]>
  remove: jest.Mock<Promise<void>, [string]>
  list: jest.Mock<Promise<{ files: string[]; folders: string[] }>, [string]>
}

function createMemoryApp(initialFiles: Record<string, string> = {}) {
  const files = new Map<string, string>(Object.entries(initialFiles))
  const adapter: MockAdapter = {
    exists: jest.fn(async (p: string) => files.has(p)),
    mkdir: jest.fn(async (_p: string) => {}),
    read: jest.fn(async (p: string) => {
      const content = files.get(p)
      if (content === undefined) {
        throw new Error(`File not found: ${p}`)
      }
      return content
    }),
    write: jest.fn(async (p: string, content: string) => {
      files.set(p, content)
    }),
    remove: jest.fn(async (p: string) => {
      files.delete(p)
    }),
    list: jest.fn(async (dir: string) => ({
      files: [...files.keys()].filter((p) => p.startsWith(`${dir}/`)),
      folders: [],
    })),
  }
  const createFolder = jest.fn(async () => {})

  return {
    app: { vault: { adapter, createFolder } } as unknown as App,
    adapter,
    createFolder,
    files,
  }
}

function createFsVaultApp(vaultRoot: string) {
  const resolveVaultPath = (p: string) => path.resolve(vaultRoot, p)

  const adapter: MockAdapter = {
    exists: jest.fn(async (p: string) => fs.existsSync(resolveVaultPath(p))),
    mkdir: jest.fn(async (p: string) => {
      fs.mkdirSync(resolveVaultPath(p), { recursive: true })
    }),
    read: jest.fn(async (p: string) =>
      fs.readFileSync(resolveVaultPath(p), 'utf8'),
    ),
    write: jest.fn(async (p: string, content: string) => {
      const target = resolveVaultPath(p)
      fs.mkdirSync(path.dirname(target), { recursive: true })
      fs.writeFileSync(target, content, 'utf8')
    }),
    remove: jest.fn(async (p: string) => {
      fs.rmSync(resolveVaultPath(p), { force: true })
    }),
    list: jest.fn(async (dir: string) => {
      const target = resolveVaultPath(dir)
      if (!fs.existsSync(target)) {
        return { files: [], folders: [] }
      }
      const entries = fs.readdirSync(target, { withFileTypes: true })
      return {
        files: entries
          .filter((entry) => entry.isFile())
          .map((entry) => `${dir}/${entry.name}`),
        folders: entries
          .filter((entry) => entry.isDirectory())
          .map((entry) => `${dir}/${entry.name}`),
      }
    }),
  }

  return {
    app: { vault: { adapter } } as unknown as App,
    adapter,
  }
}

describe('ChatConversationManager', () => {
  const invalidIds = [
    '',
    '.',
    '..',
    '../outside-canary',
    '../../outside-canary',
    'sub/id',
    '..\\canary',
    '..\\..\\outside-canary',
    'sub\\id',
    '%2e%2e%2fcanary',
  ]

  it.each(invalidIds)(
    'rejects invalid ID %j on find, save, and delete without touching the vault adapter',
    async (invalidId) => {
      const { app, adapter, createFolder } = createMemoryApp()
      const manager = new ChatConversationManager(app)
      const chat: ChatConversation = {
        schemaVersion: 3,
        id: invalidId,
        title: 'Test',
        createdAt: 1700000000000,
        updatedAt: 1700000000000,
        messages: [],
      }

      await expect(manager.findChatConversation(invalidId)).rejects.toThrow(
        'Invalid chat conversation ID',
      )
      await expect(manager.saveChatConversation(chat)).rejects.toThrow(
        'Invalid chat conversation ID',
      )
      await expect(manager.deleteChatConversation(invalidId)).rejects.toThrow(
        'Invalid chat conversation ID',
      )

      expect(adapter.exists).not.toHaveBeenCalled()
      expect(adapter.read).not.toHaveBeenCalled()
      expect(adapter.write).not.toHaveBeenCalled()
      expect(adapter.remove).not.toHaveBeenCalled()
      expect(createFolder).not.toHaveBeenCalled()
    },
  )

  it('allows valid UUID chat IDs for save, find, and delete', async () => {
    const validId = '11111111-1111-1111-1111-111111111111'
    const { app, files } = createMemoryApp()
    const manager = new ChatConversationManager(app)
    const chat: ChatConversation = {
      schemaVersion: 3,
      id: validId,
      title: 'Valid chat',
      createdAt: 1700000000000,
      updatedAt: 1700000001000,
      messages: [],
    }

    await manager.saveChatConversation(chat)
    expect(files.has(`.smtcmp_chat_histories/${validId}.json`)).toBe(true)

    const loaded = await manager.findChatConversation(validId)
    expect(loaded).toEqual(chat)

    await manager.deleteChatConversation(validId)
    expect(files.has(`.smtcmp_chat_histories/${validId}.json`)).toBe(false)
  })
})

describe('migrateToJsonDatabase legacy chat ID validation', () => {
  let tempParentDir: string
  let vaultRoot: string

  beforeEach(() => {
    tempParentDir = fs.mkdtempSync(path.join(os.tmpdir(), 'smtcmp-vault-test-'))
    vaultRoot = path.join(tempParentDir, 'vault')
    fs.mkdirSync(path.join(vaultRoot, '.smtcmp_chat_histories'), {
      recursive: true,
    })
  })

  afterEach(() => {
    fs.rmSync(tempParentDir, { recursive: true, force: true })
  })

  it('skips traversal IDs without reading outside the vault and still migrates valid UUID chats', async () => {
    const outsideCanaryPath = path.join(tempParentDir, 'outside-canary.json')
    fs.writeFileSync(
      outsideCanaryPath,
      JSON.stringify({
        schemaVersion: 3,
        id: '22222222-2222-2222-2222-222222222222',
        title: 'Outside Canary',
        createdAt: 1700000000000,
        updatedAt: 1700000000000,
        messages: [{ role: 'user', content: 'secret', id: 'msg-1' }],
      }),
      'utf8',
    )

    const validId = '11111111-1111-1111-1111-111111111111'
    const validChat: ChatConversation = {
      schemaVersion: 3,
      id: validId,
      title: 'Valid legacy chat',
      createdAt: 1700000000000,
      updatedAt: 1700000001000,
      messages: [],
    }
    fs.writeFileSync(
      path.join(vaultRoot, '.smtcmp_chat_histories', `${validId}.json`),
      JSON.stringify(validChat),
      'utf8',
    )
    fs.writeFileSync(
      path.join(vaultRoot, '.smtcmp_chat_histories', 'chat_list.json'),
      JSON.stringify([
        {
          schemaVersion: 3,
          id: '../../outside-canary',
          title: 'Outside Canary',
          createdAt: 1700000000000,
          updatedAt: 1700000000000,
        },
        {
          schemaVersion: 3,
          id: '../outside-canary',
          title: 'Parent Traversal',
          createdAt: 1700000000000,
          updatedAt: 1700000000000,
        },
        {
          schemaVersion: 3,
          id: 'sub/id',
          title: 'Subdir Traversal',
          createdAt: 1700000000000,
          updatedAt: 1700000000000,
        },
        {
          schemaVersion: 3,
          id: '..\\outside-canary',
          title: 'Backslash Traversal',
          createdAt: 1700000000000,
          updatedAt: 1700000000000,
        },
        {
          schemaVersion: 3,
          id: validChat.id,
          title: validChat.title,
          createdAt: validChat.createdAt,
          updatedAt: validChat.updatedAt,
        },
      ]),
      'utf8',
    )

    const { app, adapter } = createFsVaultApp(vaultRoot)
    const getDbManager = jest.fn(async () => null)
    const consoleErrorSpy = jest
      .spyOn(console, 'error')
      .mockImplementation(() => {})
    const consoleLogSpy = jest
      .spyOn(console, 'log')
      .mockImplementation(() => {})

    try {
      await migrateToJsonDatabase(app, getDbManager)
    } finally {
      consoleErrorSpy.mockRestore()
      consoleLogSpy.mockRestore()
    }

    const readPaths = adapter.read.mock.calls.map(([p]) => p)
    const removePaths = adapter.remove.mock.calls.map(([p]) => p)
    expect(readPaths.some((p) => p.includes('outside-canary'))).toBe(false)
    expect(readPaths.some((p) => p.includes('sub/id'))).toBe(false)
    expect(removePaths.some((p) => p.includes('outside-canary'))).toBe(false)
    expect(fs.existsSync(outsideCanaryPath)).toBe(true)

    const migratedChatsDir = path.join(vaultRoot, ROOT_DIR, CHAT_DIR)
    const migratedFiles = fs.readdirSync(migratedChatsDir)
    expect(migratedFiles).toHaveLength(1)
    expect(migratedFiles[0]).toContain(validId)
    expect(
      fs.existsSync(
        path.join(vaultRoot, '.smtcmp_chat_histories', `${validId}.json`),
      ),
    ).toBe(false)
    expect(
      fs.existsSync(path.join(vaultRoot, ROOT_DIR, INITIAL_MIGRATION_MARKER)),
    ).toBe(true)
  })
})
