import { App } from 'obsidian'

import { PGLITE_DB_PATH, VECTOR_STORE_DIR } from '../../../constants'
import type { LegacyPgliteClient } from '../../DatabaseManager'

import { migrateVectorsFromPglite } from './migrateFromPglite'
import { VectorStorageAdapter, VectorStore } from './VectorStore'

function createMemoryAdapter(options?: { legacyArchiveBytes?: Uint8Array }) {
  const binaryFiles = new Map<string, ArrayBuffer>()
  const textFiles = new Map<string, string>()
  const folders = new Set<string>()

  if (options?.legacyArchiveBytes) {
    binaryFiles.set(PGLITE_DB_PATH, options.legacyArchiveBytes.slice().buffer)
  }

  const adapter: VectorStorageAdapter & {
    write: (path: string, content: string) => Promise<void>
  } = {
    exists: async (p) =>
      folders.has(p) || binaryFiles.has(p) || textFiles.has(p),
    mkdir: async (p) => {
      folders.add(p)
    },
    list: async (dir) => ({
      files: [...binaryFiles.keys()].filter((p) => p.startsWith(`${dir}/`)),
      folders: [],
    }),
    writeBinary: async (p, data) => {
      binaryFiles.set(p, data.slice(0))
    },
    readBinary: async (p) => {
      const data = binaryFiles.get(p)
      if (!data) throw new Error(`Not found: ${p}`)
      return data.slice(0)
    },
    write: async (p, content) => {
      textFiles.set(p, content)
    },
    remove: async (p) => {
      binaryFiles.delete(p)
      textFiles.delete(p)
    },
  }

  return {
    app: { vault: { adapter } } as unknown as App,
    adapter,
    binaryFiles,
    textFiles,
  }
}

describe('migrateVectorsFromPglite', () => {
  beforeEach(() => {
    jest.useFakeTimers()
  })

  afterEach(() => {
    jest.runOnlyPendingTimers()
    jest.useRealTimers()
  })

  it('returns early without calling getDb when the legacy archive is absent', async () => {
    const { app, adapter } = createMemoryAdapter()
    const store = new VectorStore(adapter)
    const getDb = jest.fn(async () => null)

    await migrateVectorsFromPglite(app, store, getDb)

    expect(getDb).not.toHaveBeenCalled()
  })

  it('migrates embeddings into .smtcmp_vector_store when the legacy archive exists', async () => {
    const archiveBytes = new Uint8Array([0x1f, 0x8b, 0x08, 0x00])
    const { app, adapter, binaryFiles, textFiles } = createMemoryAdapter({
      legacyArchiveBytes: archiveBytes,
    })
    const store = new VectorStore(adapter)

    let calls = 0
    const fakeDb: LegacyPgliteClient = {
      exec: jest.fn(async () => {}),
      close: jest.fn(async () => {}),
      query: jest.fn(async () => {
        calls++
        if (calls === 1) {
          return {
            rows: [
              {
                id: 1,
                path: 'notes/hello.md',
                mtime: 12345,
                content: 'hello world',
                model: 'openai/text-embedding-3-small',
                dimension: 3,
                embedding: '[1, 0, 0]',
                metadata: { startLine: 1, endLine: 2 },
              },
            ],
          }
        }
        return { rows: [] }
      }) as LegacyPgliteClient['query'],
    }

    const getDb = jest.fn(async () => fakeDb)

    await migrateVectorsFromPglite(app, store, getDb)

    expect(getDb).toHaveBeenCalledTimes(1)
    expect(textFiles.has(`${VECTOR_STORE_DIR}/.migrated_from_pglite`)).toBe(
      true,
    )
    const index = await store.getIndex({
      id: 'openai/text-embedding-3-small',
      dimension: 3,
    })
    const results = index.search([1, 0, 0], { minSimilarity: 0.5, limit: 5 })
    expect(results).toMatchObject([
      { path: 'notes/hello.md', content: 'hello world' },
    ])
    // Legacy archive untouched
    const storedArchive = binaryFiles.get(PGLITE_DB_PATH)
    expect(new Uint8Array(storedArchive ?? new ArrayBuffer(0))).toEqual(
      archiveBytes,
    )
  })
})
