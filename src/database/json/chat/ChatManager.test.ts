import { SerializedEditorState } from 'lexical'
import { App } from 'obsidian'

import { SerializedChatMessage } from '../../../types/chat'
import { ToolCallResponseStatus } from '../../../types/tool-call.types'

import {
  ChatManager,
  extractBodyMatchSnippet,
  extractConversationBodyText,
} from './ChatManager'

// Match the bundler's default import for this CommonJS module.
jest.mock('path-browserify', () => ({
  __esModule: true,
  default: jest.requireActual('path-browserify'),
}))

// Vault adapter over a map of file paths to contents. Every call yields, so
// calls that are not queued interleave.
const createMemoryApp = () => {
  const files = new Map<string, string>()
  const readSpy = jest.fn(async (filePath: string) => files.get(filePath) ?? '')
  const adapter = {
    exists: async (filePath: string) => files.has(filePath),
    mkdir: async () => {},
    read: readSpy,
    write: async (filePath: string, content: string) => {
      files.set(filePath, content)
    },
    remove: async (filePath: string) => {
      files.delete(filePath)
    },
    list: async () => ({ files: [...files.keys()], folders: [] }),
  }
  return { app: { vault: { adapter } } as unknown as App, files, readSpy }
}

const createLexicalState = (text: string): SerializedEditorState =>
  ({
    root: {
      type: 'root',
      version: 1,
      children: [
        {
          type: 'paragraph',
          version: 1,
          children: [
            {
              type: 'text',
              version: 1,
              text,
            },
          ],
        },
      ],
    },
  }) as unknown as SerializedEditorState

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

describe('ChatManager lazy body search index and batch operations', () => {
  it('extracts user Lexical text and assistant prose while excluding tool metadata and base64 blobs', () => {
    const body = extractConversationBodyText([
      {
        role: 'user',
        id: 'u1',
        content: createLexicalState('Discuss quarterly budget forecasts'),
        promptContent: 'huge injected prompt noise',
        mentionables: [],
      },
      {
        role: 'assistant',
        id: 'a1',
        content:
          '<think>internal reasoning</think>\nHere is the <smtcmp_block filename="a.md">projection</smtcmp_block> data:image/png;base64,AAAA1234== end',
      },
      {
        role: 'tool',
        id: 't1',
        toolCalls: [
          {
            request: {
              id: 'call-1',
              name: 'secret_tool_name',
              arguments: '{"internal_token":"do-not-index"}',
            },
            response: {
              status: ToolCallResponseStatus.Success,
              data: { type: 'text', text: 'raw tool payload' },
            },
          },
        ],
      },
    ])

    expect(body).toContain('Discuss quarterly budget forecasts')
    expect(body).toContain('projection')
    expect(body).not.toContain('smtcmp_block')
    expect(body).not.toContain('data:image/png;base64')
    expect(body).not.toContain('secret_tool_name')
    expect(body).not.toContain('do-not-index')
    expect(body).not.toContain('huge injected prompt noise')
  })

  it('builds concise snippets around body matches', () => {
    const text =
      'This is a long conversation about architecture decisions and eventually mentions quantum cryptography in detail for later reference.'
    const snippet = extractBodyMatchSnippet(
      text,
      text.toLowerCase(),
      'quantum cryptography',
      50,
    )
    expect(snippet).toBeTruthy()
    expect(snippet).toContain('quantum cryptography')
    expect(snippet?.startsWith('…')).toBe(true)
    expect(snippet?.endsWith('…')).toBe(true)
  })

  it('performs zero body reads on construction, listChats, or empty search query, then caches lazily', async () => {
    const { app, files, readSpy } = createMemoryApp()
    const id1 = '11111111-1111-1111-1111-111111111111'
    const id2 = '22222222-2222-2222-2222-222222222222'
    files.set(
      `.smtcmp_json_db/chats/v1_Short%20Title_1000_${id1}.json`,
      JSON.stringify({
        id: id1,
        title: 'Short Title',
        createdAt: 1000,
        updatedAt: 1000,
        schemaVersion: 1,
        messages: [
          {
            role: 'user',
            id: 'u1',
            content: createLexicalState('First question'),
            promptContent: null,
            mentionables: [],
          },
          {
            role: 'assistant',
            id: 'a1',
            content: 'Follow-up answer explaining GraphQL federation patterns.',
          },
        ],
      }),
    )
    files.set(
      `.smtcmp_json_db/chats/v1_Another%20Chat_2000_${id2}.json`,
      JSON.stringify({
        id: id2,
        title: 'Another Chat',
        createdAt: 2000,
        updatedAt: 2000,
        schemaVersion: 1,
        messages: [
          {
            role: 'user',
            id: 'u2',
            content: createLexicalState('Later turn about PostgreSQL vacuum'),
            promptContent: null,
            mentionables: [],
          },
        ],
      }),
    )

    const manager = new ChatManager(app)
    await manager.listChats()
    await manager.searchChatBodies('   ')
    expect(readSpy).not.toHaveBeenCalled()

    const firstResults = await manager.searchChatBodies('federation')
    expect(readSpy).toHaveBeenCalledTimes(2)
    expect([...firstResults.keys()]).toEqual([id1])
    expect(firstResults.get(id1)?.snippet).toContain('federation')

    // Second query reuses the in-memory index with zero additional file reads
    readSpy.mockClear()
    const secondResults = await manager.searchChatBodies('postgresql')
    expect(readSpy).not.toHaveBeenCalled()
    expect([...secondResults.keys()]).toEqual([id2])
    expect(secondResults.get(id2)?.snippet).toContain('PostgreSQL')
  })

  it('updates and evicts index entries on createChat, updateChat, and deleteChat', async () => {
    const { app, readSpy } = createMemoryApp()
    const manager = new ChatManager(app)

    const created = await manager.createChat({
      title: 'Initial',
      messages: [
        {
          role: 'user',
          id: 'u1',
          content: createLexicalState('Initial keyword alpha'),
          promptContent: null,
          mentionables: [],
        },
      ],
    })

    readSpy.mockClear()
    const initialMatches = await manager.searchChatBodies('alpha')
    expect(readSpy).not.toHaveBeenCalled()
    expect(initialMatches.has(created.id)).toBe(true)

    await manager.updateChat(created.id, {
      messages: [
        {
          role: 'assistant',
          id: 'a1',
          content: 'Updated keyword omega',
        },
      ],
    })
    readSpy.mockClear()
    expect((await manager.searchChatBodies('alpha')).size).toBe(0)
    expect((await manager.searchChatBodies('omega')).has(created.id)).toBe(true)
    expect(readSpy).not.toHaveBeenCalled()

    await manager.deleteChat(created.id)
    expect((await manager.searchChatBodies('omega')).size).toBe(0)
  })

  it('stops reading remaining batches when AbortSignal is aborted', async () => {
    const files = new Map<string, string>()
    const controller = new AbortController()
    let reads = 0
    const adapter = {
      exists: async (filePath: string) => files.has(filePath),
      mkdir: async () => {},
      read: async (filePath: string) => {
        reads += 1
        if (reads >= 2) {
          controller.abort()
        }
        return files.get(filePath) ?? ''
      },
      write: async (filePath: string, content: string) => {
        files.set(filePath, content)
      },
      remove: async (filePath: string) => {
        files.delete(filePath)
      },
      list: async () => ({ files: [...files.keys()], folders: [] }),
    }
    const app = { vault: { adapter } } as unknown as App

    for (let i = 0; i < 8; i++) {
      const id = `00000000-0000-0000-0000-00000000000${i}`
      files.set(
        `.smtcmp_json_db/chats/v1_Chat%20${i}_${1000 + i}_${id}.json`,
        JSON.stringify({
          id,
          title: `Chat ${i}`,
          createdAt: 1000 + i,
          updatedAt: 1000 + i,
          schemaVersion: 1,
          messages: [{ role: 'assistant', id: `a-${i}`, content: 'needle' }],
        }),
      )
    }

    const manager = new ChatManager(app)
    const results = await manager.searchChatBodies('needle', {
      signal: controller.signal,
      batchSize: 2,
    })

    expect(results.size).toBe(0)
    expect(reads).toBeLessThan(8)
  })

  it('archives, unarchives, and deletes multiple chats in batches', async () => {
    const { app, files } = createMemoryApp()
    const manager = new ChatManager(app)
    const c1 = await manager.createChat({ title: 'Chat 1' })
    const c2 = await manager.createChat({ title: 'Chat 2' })
    const c3 = await manager.createChat({ title: 'Chat 3' })

    const archivedIds = await manager.setArchivedChats([c1.id, c2.id], true)
    expect(archivedIds).toEqual([c1.id, c2.id])
    const afterArchive = await manager.listChats()
    expect(afterArchive.find((c) => c.id === c1.id)?.archived).toBe(true)
    expect(afterArchive.find((c) => c.id === c2.id)?.archived).toBe(true)
    expect(afterArchive.find((c) => c.id === c3.id)?.archived).toBeUndefined()

    const unarchivedIds = await manager.setArchivedChats([c1.id], false)
    expect(unarchivedIds).toEqual([c1.id])
    const afterUnarchive = await manager.listChats()
    expect(afterUnarchive.find((c) => c.id === c1.id)?.archived).toBeUndefined()
    expect(afterUnarchive.find((c) => c.id === c2.id)?.archived).toBe(true)

    const deletedIds = await manager.deleteChats([c1.id, c2.id, 'missing-id'])
    expect(deletedIds).toEqual([c1.id, c2.id])
    expect(files.size).toBe(1)
    expect((await manager.listChats()).map((c) => c.id)).toEqual([c3.id])
  })
})
