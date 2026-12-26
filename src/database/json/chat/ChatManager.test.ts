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
const createMemoryApp = (options?: { throwOnMissingRead?: boolean }) => {
  const files = new Map<string, string>()
  const counts = {
    exists: 0,
    read: 0,
    write: 0,
    remove: 0,
    list: 0,
  }
  const resetCounts = () => {
    counts.exists = 0
    counts.read = 0
    counts.write = 0
    counts.remove = 0
    counts.list = 0
  }
  const adapter = {
    exists: async (filePath: string) => {
      counts.exists++
      return files.has(filePath)
    },
    mkdir: async () => {},
    read: async (filePath: string) => {
      counts.read++
      const content = files.get(filePath)
      if (content === undefined && options?.throwOnMissingRead) {
        throw new Error(`ENOENT: ${filePath}`)
      }
      return content ?? ''
    },
    write: async (filePath: string, content: string) => {
      counts.write++
      files.set(filePath, content)
    },
    remove: async (filePath: string) => {
      counts.remove++
      files.delete(filePath)
    },
    list: async () => {
      counts.list++
      return { files: [...files.keys()], folders: [] }
    },
  }
  return {
    app: { vault: { adapter } } as unknown as App,
    files,
    counts,
    resetCounts,
  }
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
  expect(archivedList[0]).toMatchObject({
    id: legacyId,
    pinned: true,
    archived: true,
  })
  expect((await manager.findById(legacyId))?.archived).toBe(true)
})

it('writes steady-state message updates in place with 1 write and 0 scans/reads/removes', async () => {
  const { app, files, counts, resetCounts } = createMemoryApp()
  const manager = new ChatManager(app)
  let now = 1000
  const nowSpy = jest.spyOn(Date, 'now').mockImplementation(() => {
    now += 1000
    return now
  })

  try {
    const other = await manager.createChat({ title: 'Other chat' })
    const active = await manager.createChat({ title: 'Active chat' })
    const initialFilePath = [...files.keys()].find((p) => p.includes(active.id))
    expect(initialFilePath).toBeDefined()

    await manager.listChats()
    resetCounts()

    const secondMessage: SerializedChatMessage = {
      role: 'assistant',
      content: 'Updated reply',
      id: 'message-2',
    }

    const firstUpdate = await manager.updateChat(active.id, {
      messages: [message],
    })
    const secondUpdate = await manager.updateChat(active.id, {
      messages: [message, secondMessage],
    })

    expect(counts).toEqual({
      exists: 0,
      read: 0,
      write: 2,
      remove: 0,
      list: 0,
    })
    expect(files.size).toBe(2)
    expect(files.has(initialFilePath ?? '')).toBe(true)
    expect(secondUpdate?.updatedAt).toBeGreaterThan(firstUpdate?.updatedAt ?? 0)

    const reconciledList = await manager.listChats()
    expect(counts.list).toBe(1)
    expect(reconciledList.map((c) => c.id)).toEqual([active.id, other.id])
    expect(reconciledList[0].updatedAt).toBe(secondUpdate?.updatedAt)

    // Unchanged files remain warm in the conversation cache after listChats().
    resetCounts()
    const thirdUpdate = await manager.updateChat(active.id, {
      messages: [message, secondMessage],
    })
    expect(thirdUpdate?.updatedAt).toBeGreaterThan(secondUpdate?.updatedAt ?? 0)
    expect(counts).toEqual({
      exists: 0,
      read: 0,
      write: 1,
      remove: 0,
      list: 0,
    })

    manager.invalidateCache()
    await manager.listChats()
    expect(counts.list).toBe(1)
  } finally {
    nowSpy.mockRestore()
  }
})

it('removes the original on-disk file when renaming after an in-place message update', async () => {
  const { app, files } = createMemoryApp()
  const manager = new ChatManager(app)
  const created = await manager.createChat({ title: 'Initial title' })

  const nowSpy = jest
    .spyOn(Date, 'now')
    .mockReturnValue(created.updatedAt + 5000)
  try {
    await manager.updateChat(created.id, { messages: [message] })
    expect(files.size).toBe(1)

    nowSpy.mockReturnValue(created.updatedAt + 10000)
    const renamed = await manager.updateChat(created.id, {
      title: 'Renamed title',
    })

    expect(renamed?.title).toBe('Renamed title')
    expect(files.size).toBe(1)
    expect([...files.keys()][0]).toContain('Renamed%20title')
  } finally {
    nowSpy.mockRestore()
  }
})

it('recovers from an external rename with a single fallback rescan', async () => {
  const { app, files, counts, resetCounts } = createMemoryApp({
    throwOnMissingRead: true,
  })
  const manager = new ChatManager(app)
  const created = await manager.createChat({ title: 'Original' })
  const oldPath = [...files.keys()][0]
  const raw = files.get(oldPath) ?? '{}'

  // Simulate another synced device renaming the file externally.
  files.delete(oldPath)
  const syncedPath = `.smtcmp_json_db/chats/v1_Synced%20Title_${created.updatedAt + 1000}_${created.id}.json`
  files.set(
    syncedPath,
    JSON.stringify({
      ...JSON.parse(raw),
      title: 'Synced Title',
      updatedAt: created.updatedAt + 1000,
    }),
  )

  resetCounts()
  const found = await manager.findById(created.id)
  expect(found?.title).toBe('Synced Title')
  expect(counts.list).toBe(1)
})

it('recovers from an external deletion without throwing or recreating the chat', async () => {
  const { app, files, counts, resetCounts } = createMemoryApp({
    throwOnMissingRead: true,
  })
  const chatId = '22222222-2222-2222-2222-222222222222'
  const filePath = `.smtcmp_json_db/chats/v1_Synced%20Chat_1000_${chatId}.json`
  files.set(
    filePath,
    JSON.stringify({
      id: chatId,
      title: 'Synced Chat',
      messages: [],
      createdAt: 1000,
      updatedAt: 1000,
      schemaVersion: 1,
    }),
  )

  const manager = new ChatManager(app)
  // Warm metadata cache without loading the conversation body.
  expect((await manager.listChats()).map((c) => c.id)).toEqual([chatId])

  // Simulate external deletion by another synced device.
  files.delete(filePath)
  resetCounts()

  const result = await manager.updateChat(chatId, { messages: [message] })
  expect(result).toBeNull()
  expect(counts.list).toBe(1)
  expect(files.size).toBe(0)
})

it('discovers an externally created chat file on cache miss with a single rescan', async () => {
  const { app, files, counts, resetCounts } = createMemoryApp()
  const manager = new ChatManager(app)
  await manager.listChats()

  const externalId = '33333333-3333-3333-3333-333333333333'
  const externalPath = `.smtcmp_json_db/chats/v1_Remote%20Chat_2000_${externalId}.json`
  files.set(
    externalPath,
    JSON.stringify({
      id: externalId,
      title: 'Remote Chat',
      messages: [message],
      createdAt: 2000,
      updatedAt: 2000,
      schemaVersion: 1,
    }),
  )

  resetCounts()
  const found = await manager.findById(externalId)
  expect(found?.title).toBe('Remote Chat')
  expect(found?.messages).toEqual([message])
  expect(counts.list).toBe(1)
})

it('reflects externally created, renamed, and deleted files in listChats() and evicts stale conversations', async () => {
  const { app, files } = createMemoryApp({ throwOnMissingRead: true })
  const manager = new ChatManager(app)

  const keep = await manager.createChat({ title: 'Keep' })
  const toRename = await manager.createChat({ title: 'Before Rename' })
  const toDelete = await manager.createChat({ title: 'To Delete' })

  // Warm cache.
  expect((await manager.listChats()).map((c) => c.id).sort()).toEqual(
    [keep.id, toRename.id, toDelete.id].sort(),
  )

  // Simulate another synced device creating a new chat, renaming one, and deleting one.
  const syncedNewId = '44444444-4444-4444-4444-444444444444'
  files.set(
    `.smtcmp_json_db/chats/v1_From%20Phone_${keep.updatedAt + 5000}_${syncedNewId}.json`,
    JSON.stringify({
      id: syncedNewId,
      title: 'From Phone',
      messages: [],
      createdAt: keep.updatedAt + 5000,
      updatedAt: keep.updatedAt + 5000,
      schemaVersion: 1,
    }),
  )

  const oldRenamePath = [...files.keys()].find((p) => p.includes(toRename.id))
  expect(oldRenamePath).toBeDefined()
  const renameBody = JSON.parse(files.get(oldRenamePath ?? '') ?? '{}')
  files.delete(oldRenamePath ?? '')
  const newRenamePath = `.smtcmp_json_db/chats/v1_After%20Sync_${toRename.updatedAt + 2000}_p_${toRename.id}.json`
  files.set(
    newRenamePath,
    JSON.stringify({
      ...renameBody,
      title: 'After Sync',
      pinned: true,
      updatedAt: toRename.updatedAt + 2000,
    }),
  )

  const deletePath = [...files.keys()].find((p) => p.includes(toDelete.id))
  expect(deletePath).toBeDefined()
  files.delete(deletePath ?? '')

  const updatedList = await manager.listChats()
  expect(updatedList.map((c) => c.id)).toEqual([
    toRename.id,
    syncedNewId,
    keep.id,
  ])
  expect(updatedList[0]).toMatchObject({
    id: toRename.id,
    title: 'After Sync',
    pinned: true,
  })
  expect(updatedList[1]).toMatchObject({
    id: syncedNewId,
    title: 'From Phone',
  })

  // Stale cached conversations were evicted: updating the renamed chat preserves
  // the synced title/pin, and updating the deleted chat returns null.
  const savedRenamed = await manager.updateChat(toRename.id, {
    messages: [message],
  })
  expect(savedRenamed).toMatchObject({
    id: toRename.id,
    title: 'After Sync',
    pinned: true,
    messages: [message],
  })
  expect(
    await manager.updateChat(toDelete.id, { messages: [message] }),
  ).toBeNull()
})
