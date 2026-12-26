import { App } from 'obsidian'

import { SerializedChatMessage } from '../../../types/chat'

import { ChatManager } from './ChatManager'

// Match the bundler's default import for this CommonJS module.
jest.mock('path-browserify', () => ({
  __esModule: true,
  default: jest.requireActual('path-browserify'),
}))

// Vault adapter over a map of file paths to contents. Every call yields, so
// calls that are not queued interleave.
const createMemoryApp = () => {
  const files = new Map<string, string>()
  const adapter = {
    exists: async (filePath: string) => files.has(filePath),
    mkdir: async () => {},
    read: async (filePath: string) => files.get(filePath) ?? '',
    write: async (filePath: string, content: string) => {
      files.set(filePath, content)
    },
    remove: async (filePath: string) => {
      files.delete(filePath)
    },
    list: async () => ({ files: [...files.keys()], folders: [] }),
  }
  return { app: { vault: { adapter } } as unknown as App, files }
}

const message: SerializedChatMessage = {
  role: 'assistant',
  content: 'Hello',
  id: 'message-1',
}

it('keeps both changes when two views save and rename the same chat', async () => {
  const { app, files } = createMemoryApp()
  const first = new ChatManager(app)
  const second = new ChatManager(app)
  const { id } = await first.createChat({ title: 'Chat' })
  const title = '오늘 / 🔥'.repeat(30)
  const [, , saved] = await Promise.all([
    first.updateChat(id, { title }),
    second.updateChat(id, { messages: [message] }),
    first.findById(id),
  ])

  const [metadata] = await second.listChats()
  expect(files.size).toBe(1)
  expect([...files.keys()][0].split('/').pop()?.length).toBeLessThan(256)
  expect(metadata.title).toMatch(/^오늘 \/ 🔥/)
  expect(saved).toMatchObject({ title: metadata.title, messages: [message] })
})

it('keeps just the latest messages when the first two saves overlap', async () => {
  const { app, files } = createMemoryApp()
  const manager = new ChatManager(app)
  const id = '123e4567-e89b-12d3-a456-426614174000'

  await Promise.all([
    manager.createChat({ id, title: 'Chat' }),
    manager.createChat({ id, title: 'Updated chat', messages: [message] }),
  ])

  expect(files.size).toBe(1)
  expect((await manager.findById(id))?.messages).toEqual([message])
})

it('does not recreate a deleted chat on a late save', async () => {
  const { app, files } = createMemoryApp()
  const manager = new ChatManager(app)
  const { id } = await manager.createChat({ title: 'Chat' })

  await Promise.all([
    manager.deleteChat(id),
    manager.updateChat(id, { messages: [message] }),
  ])

  expect(files.size).toBe(0)
})

it('preserves v1 filenames for legacy chats and round-trips pinned/archived flags', async () => {
  const { app, files } = createMemoryApp()
  const legacyId = '11111111-1111-1111-1111-111111111111'
  const legacyPath = `.smtcmp_json_db/chats/v1_Legacy%20Chat_1000_${legacyId}.json`
  files.set(
    legacyPath,
    JSON.stringify({
      id: legacyId,
      title: 'Legacy Chat',
      messages: [],
      createdAt: 1000,
      updatedAt: 1000,
      schemaVersion: 1,
    }),
  )

  const manager = new ChatManager(app)
  const newer = await manager.createChat({ title: 'Newer Chat' })

  const initialList = await manager.listChats()
  expect(initialList.map((c) => c.id)).toEqual([newer.id, legacyId])
  expect(initialList[1].pinned).toBeUndefined()
  expect(initialList[1].archived).toBeUndefined()

  await manager.updateChat(legacyId, { pinned: true })
  const pinnedList = await manager.listChats()
  expect(pinnedList.map((c) => c.id)).toEqual([legacyId, newer.id])
  expect(pinnedList[0]).toMatchObject({
    id: legacyId,
    pinned: true,
    updatedAt: 1000,
  })
  expect(files.size).toBe(2)

  await manager.updateChat(legacyId, { archived: true })
  const archivedList = await manager.listChats()
  expect(archivedList.map((c) => c.id)).toEqual([newer.id, legacyId])
  expect(archivedList[1]).toMatchObject({
    id: legacyId,
    pinned: true,
    archived: true,
  })
  expect((await manager.findById(legacyId))?.archived).toBe(true)
})

it('sorts active chats ahead of archived chats while preserving pinned and updatedAt order within each group', async () => {
  const { app, files } = createMemoryApp()
  const seedChat = (
    id: string,
    title: string,
    updatedAt: number,
    flags: '' | 'p' | 'a' | 'pa' = '',
  ) => {
    const flagSegment = flags ? `_${flags}` : ''
    const filePath = `.smtcmp_json_db/chats/v1_${encodeURIComponent(title)}_${updatedAt}${flagSegment}_${id}.json`
    files.set(
      filePath,
      JSON.stringify({
        id,
        title,
        messages: [],
        createdAt: updatedAt,
        updatedAt,
        schemaVersion: 1,
        ...(flags.includes('p') ? { pinned: true } : {}),
        ...(flags.includes('a') ? { archived: true } : {}),
      }),
    )
  }

  seedChat('00000000-0000-0000-0000-000000000001', 'Active old', 100)
  seedChat('00000000-0000-0000-0000-000000000002', 'Active new', 200)
  seedChat('00000000-0000-0000-0000-000000000003', 'Active pinned old', 50, 'p')
  seedChat(
    '00000000-0000-0000-0000-000000000004',
    'Active pinned new',
    150,
    'p',
  )
  seedChat('00000000-0000-0000-0000-000000000005', 'Archived new', 500, 'a')
  seedChat('00000000-0000-0000-0000-000000000006', 'Archived old', 300, 'a')
  seedChat('00000000-0000-0000-0000-000000000007', 'Archived pinned', 400, 'pa')

  const manager = new ChatManager(app)
  const list = await manager.listChats()

  expect(list.map((chat) => chat.title)).toEqual([
    'Active pinned new',
    'Active pinned old',
    'Active new',
    'Active old',
    'Archived pinned',
    'Archived new',
    'Archived old',
  ])
})
