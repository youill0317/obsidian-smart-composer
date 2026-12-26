import { createHash } from 'crypto'

import { App, requestUrl } from 'obsidian'

import { PGLITE_DB_PATH } from '../constants'

import {
  DatabaseManager,
  LEGACY_MIGRATIONS,
  LegacyPgliteClient,
  PGLITE_ASSET_SHA256,
  PGLITE_VERSION,
  loadPGliteConstructor,
  verifySha256,
} from './DatabaseManager'
import { DatabaseException, PGLiteAbortedException } from './exception'

type PGliteAssetName = keyof typeof PGLITE_ASSET_SHA256

const INERT_TAMPERED_WASM = new Uint8Array([
  0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
])

function hexToArrayBuffer(hex: string): ArrayBuffer {
  const bytes = new Uint8Array(hex.length / 2)
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16)
  }
  return bytes.buffer
}

function stringToArrayBuffer(text: string): ArrayBuffer {
  const encoded = new TextEncoder().encode(text)
  return encoded.buffer.slice(
    encoded.byteOffset,
    encoded.byteOffset + encoded.byteLength,
  )
}

function createMockApp(archiveBytes?: Uint8Array) {
  const binaryFiles = new Map<string, ArrayBuffer>()
  if (archiveBytes) {
    binaryFiles.set(PGLITE_DB_PATH, archiveBytes.slice().buffer)
  }

  const adapter = {
    exists: jest.fn(async (p: string) => binaryFiles.has(p)),
    readBinary: jest.fn(async (p: string) => {
      const data = binaryFiles.get(p)
      if (!data) {
        throw new Error(`Not found: ${p}`)
      }
      return data.slice(0)
    }),
    writeBinary: jest.fn(),
    remove: jest.fn(),
  }

  return {
    app: { vault: { adapter } } as unknown as App,
    adapter,
    binaryFiles,
  }
}

describe('loadPGliteConstructor and verifySha256', () => {
  it('pins valid SHA-256 digests for all five on-demand PGlite assets', () => {
    expect(PGLITE_VERSION).toBe('0.2.12')
    const expectedAssets: PGliteAssetName[] = [
      'index.cjs',
      'postgres.cjs',
      'postgres.data',
      'postgres.wasm',
      'vector.tar.gz',
    ]
    expect(Object.keys(PGLITE_ASSET_SHA256).sort()).toEqual(
      expectedAssets.sort(),
    )
    for (const digest of Object.values(PGLITE_ASSET_SHA256)) {
      expect(digest).toMatch(/^[0-9a-f]{64}$/)
    }
  })

  it('verifies SHA-256 digests using Web Crypto', async () => {
    const payload = stringToArrayBuffer('verified-pglite-payload')
    const expectedHex = createHash('sha256')
      .update(Buffer.from(payload))
      .digest('hex')

    await expect(
      verifySha256(payload, expectedHex, 'test.bin'),
    ).resolves.toBeUndefined()
    await expect(
      verifySha256(payload, '0'.repeat(64), 'test.bin'),
    ).rejects.toThrow('SHA-256 mismatch for PGlite asset test.bin')
  })

  it('evaluates CJS bundles with non-Node process shim and resolves ./postgres.cjs', () => {
    const postgresSource = `
      const isNode =
        typeof process === 'object' &&
        typeof process.versions === 'object' &&
        typeof process.versions.node === 'string';
      module.exports = { isNode, tag: 'pg-runtime' };
    `
    const indexSource = `
      const pg = require('./postgres.cjs');
      exports.PGlite = {
        isNode: pg.isNode,
        tag: pg.tag,
        create: async () => ({ query: async () => ({ rows: [] }), exec: async () => {}, close: async () => {} }),
      };
    `

    const ctor = loadPGliteConstructor(indexSource, postgresSource) as {
      isNode?: boolean
      tag?: string
      create: unknown
    }
    expect(ctor.isNode).toBe(false)
    expect(ctor.tag).toBe('pg-runtime')
    expect(typeof ctor.create).toBe('function')
  })

  it('rejects unexpected require calls in dynamically loaded CJS bundles', () => {
    expect(() =>
      loadPGliteConstructor(`require('fs'); exports.PGlite = {};`, ''),
    ).toThrow('Unexpected require("fs") in PGlite index.cjs')
  })
})

describe('DatabaseManager.create', () => {
  const compileSpy = jest.spyOn(WebAssembly, 'compile')
  const revokeObjectUrlSpy = jest.spyOn(URL, 'revokeObjectURL')
  const consoleErrorSpy = jest
    .spyOn(console, 'error')
    .mockImplementation(() => {})
  const consoleLogSpy = jest.spyOn(console, 'log').mockImplementation(() => {})

  const mockPGliteCreate = jest.fn<Promise<LegacyPgliteClient>, unknown[]>()

  const syntheticPostgresCjs = stringToArrayBuffer(
    'module.exports = { runtime: true };',
  )
  const syntheticIndexCjs = stringToArrayBuffer(`
    require('./postgres.cjs');
    exports.PGlite = {
      create: (...args) => globalThis.__testMockPGliteCreate(...args),
    };
  `)
  const syntheticData = new Uint8Array([10, 20, 30]).buffer
  const syntheticWasm = new Uint8Array([0x00, 0x61, 0x73, 0x6d]).buffer
  const syntheticVector = new Uint8Array([0x1f, 0x8b, 0x08, 0x00]).buffer

  const syntheticAssets: Record<PGliteAssetName, ArrayBuffer> = {
    'index.cjs': syntheticIndexCjs,
    'postgres.cjs': syntheticPostgresCjs,
    'postgres.data': syntheticData,
    'postgres.wasm': syntheticWasm,
    'vector.tar.gz': syntheticVector,
  }

  function mockAssetResponses(
    overrides?: Partial<Record<PGliteAssetName, ArrayBuffer>>,
  ) {
    ;(requestUrl as jest.Mock).mockImplementation(async (url: string) => {
      for (const assetName of Object.keys(
        syntheticAssets,
      ) as PGliteAssetName[]) {
        if (url.endsWith(`/${assetName}`)) {
          return {
            arrayBuffer: overrides?.[assetName] ?? syntheticAssets[assetName],
          }
        }
      }
      throw new Error(`Unexpected requestUrl: ${url}`)
    })
  }

  function stubDigestForSyntheticAssets() {
    const bufferToDigest = new Map<ArrayBuffer, ArrayBuffer>([
      [
        syntheticAssets['index.cjs'],
        hexToArrayBuffer(PGLITE_ASSET_SHA256['index.cjs']),
      ],
      [
        syntheticAssets['postgres.cjs'],
        hexToArrayBuffer(PGLITE_ASSET_SHA256['postgres.cjs']),
      ],
      [
        syntheticAssets['postgres.data'],
        hexToArrayBuffer(PGLITE_ASSET_SHA256['postgres.data']),
      ],
      [
        syntheticAssets['postgres.wasm'],
        hexToArrayBuffer(PGLITE_ASSET_SHA256['postgres.wasm']),
      ],
      [
        syntheticAssets['vector.tar.gz'],
        hexToArrayBuffer(PGLITE_ASSET_SHA256['vector.tar.gz']),
      ],
    ])

    const originalDigest = globalThis.crypto.subtle.digest.bind(
      globalThis.crypto.subtle,
    ) as (
      algorithm: AlgorithmIdentifier,
      data: BufferSource,
    ) => Promise<ArrayBuffer>
    return jest
      .spyOn(globalThis.crypto.subtle, 'digest')
      .mockImplementation(async (algorithm, data) => {
        if (data instanceof ArrayBuffer) {
          const matched = bufferToDigest.get(data)
          if (matched) {
            return matched.slice(0)
          }
        }
        return await originalDigest(algorithm, data)
      })
  }

  let digestSpy: jest.SpyInstance | null = null

  beforeEach(() => {
    jest.clearAllMocks()
    ;(
      globalThis as unknown as {
        __testMockPGliteCreate?: typeof mockPGliteCreate
      }
    ).__testMockPGliteCreate = mockPGliteCreate
    mockAssetResponses()
    compileSpy.mockResolvedValue({} as WebAssembly.Module)
  })

  afterEach(() => {
    digestSpy?.mockRestore()
    digestSpy = null
    delete (
      globalThis as unknown as {
        __testMockPGliteCreate?: typeof mockPGliteCreate
      }
    ).__testMockPGliteCreate
  })

  afterAll(() => {
    compileSpy.mockRestore()
    revokeObjectUrlSpy.mockRestore()
    consoleErrorSpy.mockRestore()
    consoleLogSpy.mockRestore()
  })

  it('returns null without downloading PGlite assets when the legacy archive is absent', async () => {
    const { app } = createMockApp()

    const manager = await DatabaseManager.create(app)

    expect(manager).toBeNull()
    expect(requestUrl).not.toHaveBeenCalled()
    expect(mockPGliteCreate).not.toHaveBeenCalled()
  })

  it.each<[PGliteAssetName, ArrayBuffer]>([
    ['index.cjs', stringToArrayBuffer('exports.PGlite = {};')],
    ['postgres.cjs', stringToArrayBuffer('module.exports = {};')],
    ['postgres.wasm', INERT_TAMPERED_WASM.slice().buffer],
    ['postgres.data', new Uint8Array([1, 2, 3, 4]).buffer],
    ['vector.tar.gz', new Uint8Array([5, 6, 7, 8]).buffer],
  ])(
    'rejects tampered %s before compiling WebAssembly or creating PGlite',
    async (assetName, tamperedBuffer) => {
      digestSpy = stubDigestForSyntheticAssets()
      const { app } = createMockApp(new Uint8Array([0x1f, 0x8b, 0x08, 0x00]))
      mockAssetResponses({ [assetName]: tamperedBuffer })

      await expect(DatabaseManager.create(app)).rejects.toThrow(
        `SHA-256 mismatch for PGlite asset ${assetName}`,
      )

      expect(compileSpy).not.toHaveBeenCalled()
      expect(mockPGliteCreate).not.toHaveBeenCalled()
    },
  )

  it('throws DatabaseException instead of creating an empty database when the archive is corrupt', async () => {
    digestSpy = stubDigestForSyntheticAssets()
    const corruptArchive = new Uint8Array([1, 2, 3, 4])
    const { app, adapter, binaryFiles } = createMockApp(corruptArchive)
    mockPGliteCreate.mockRejectedValueOnce(new Error('invalid gzip data'))

    await expect(DatabaseManager.create(app)).rejects.toThrow(DatabaseException)

    expect(mockPGliteCreate).toHaveBeenCalledTimes(1)
    expect(requestUrl).toHaveBeenCalledTimes(5)
    expect(revokeObjectUrlSpy).toHaveBeenCalledTimes(1)
    expect(adapter.writeBinary).not.toHaveBeenCalled()
    expect(adapter.remove).not.toHaveBeenCalled()
    const stored = binaryFiles.get(PGLITE_DB_PATH)
    expect(stored).toBeDefined()
    expect(new Uint8Array(stored ?? new ArrayBuffer(0))).toEqual(corruptArchive)
  })

  it('throws PGLiteAbortedException when PGlite aborts on outdated installer', async () => {
    digestSpy = stubDigestForSyntheticAssets()
    const { app } = createMockApp(new Uint8Array([0x1f, 0x8b]))
    mockPGliteCreate.mockRejectedValueOnce(
      new Error('Aborted(). Build with -sASSERTIONS for more info.'),
    )

    await expect(DatabaseManager.create(app)).rejects.toThrow(
      PGLiteAbortedException,
    )
    expect(mockPGliteCreate).toHaveBeenCalledTimes(1)
    expect(revokeObjectUrlSpy).toHaveBeenCalledTimes(1)
  })

  it('opens an existing valid legacy archive with verified assets, revokes the vector blob URL, and skips already-applied migrations', async () => {
    digestSpy = stubDigestForSyntheticAssets()
    const archiveBytes = new Uint8Array([0x1f, 0x8b, 0x08, 0x00])
    const { app } = createMockApp(archiveBytes)
    const latestMigration = LEGACY_MIGRATIONS[LEGACY_MIGRATIONS.length - 1]
    const fakeClient: LegacyPgliteClient = {
      close: jest.fn(async () => {}),
      exec: jest.fn(async () => {}),
      query: jest.fn(async () => ({
        rows: [
          {
            id: LEGACY_MIGRATIONS.length,
            hash: latestMigration.hash,
            created_at: latestMigration.folderMillis,
          },
        ],
      })) as LegacyPgliteClient['query'],
    }
    mockPGliteCreate.mockResolvedValueOnce(fakeClient)

    const manager = await DatabaseManager.create(app)

    expect(manager).not.toBeNull()
    expect(compileSpy).toHaveBeenCalledTimes(1)
    expect(mockPGliteCreate).toHaveBeenCalledTimes(1)
    const createArg = mockPGliteCreate.mock.calls[0][0] as {
      loadDataDir: Blob
      extensions: { vector: URL }
    }
    expect(createArg.loadDataDir).toBeInstanceOf(Blob)
    expect(createArg.extensions.vector).toBeInstanceOf(URL)
    expect(createArg.extensions.vector.protocol).toBe('blob:')
    expect(revokeObjectUrlSpy).toHaveBeenCalledTimes(1)
    expect(revokeObjectUrlSpy).toHaveBeenCalledWith(
      createArg.extensions.vector.href,
    )
    expect(fakeClient.query).toHaveBeenCalledTimes(1)
    expect(manager?.getDb()).toBe(fakeClient)
  })

  it('applies only pending Drizzle migrations when opening an older legacy archive', async () => {
    digestSpy = stubDigestForSyntheticAssets()
    const archiveBytes = new Uint8Array([0x1f, 0x8b, 0x08, 0x00])
    const { app } = createMockApp(archiveBytes)
    const penultimateMigration = LEGACY_MIGRATIONS[LEGACY_MIGRATIONS.length - 2]
    const lastMigration = LEGACY_MIGRATIONS[LEGACY_MIGRATIONS.length - 1]
    const executedSql: string[] = []
    const insertedMigrations: unknown[][] = []

    const fakeClient: LegacyPgliteClient = {
      close: jest.fn(async () => {}),
      exec: jest.fn(async (sqlText: string) => {
        executedSql.push(sqlText)
      }),
      query: jest.fn(async (sqlText: string, params?: unknown[]) => {
        if (sqlText.startsWith('SELECT id, hash, created_at')) {
          return {
            rows: [
              {
                id: LEGACY_MIGRATIONS.length - 1,
                hash: penultimateMigration.hash,
                created_at: penultimateMigration.folderMillis,
              },
            ],
          }
        }
        if (sqlText.startsWith('INSERT INTO "drizzle"."drizzle_migrations"')) {
          insertedMigrations.push(params ?? [])
        }
        return { rows: [] }
      }) as LegacyPgliteClient['query'],
    }
    mockPGliteCreate.mockResolvedValueOnce(fakeClient)

    const manager = await DatabaseManager.create(app)

    expect(manager).not.toBeNull()
    expect(insertedMigrations).toEqual([
      [lastMigration.hash, lastMigration.folderMillis],
    ])
    expect(executedSql).toContain('BEGIN;')
    expect(executedSql).toContain('COMMIT;')
    expect(
      executedSql.some((s) => s.includes('embeddings_embedding_1792_index')),
    ).toBe(true)
  })
})
