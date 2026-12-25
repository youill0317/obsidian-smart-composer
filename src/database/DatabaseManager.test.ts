import { createHash } from 'crypto'
import { readFileSync } from 'fs'
import * as path from 'path'

import { PGlite } from '@electric-sql/pglite'
import { drizzle } from 'drizzle-orm/pglite'
import { App, requestUrl } from 'obsidian'

import { PGLITE_DB_PATH } from '../constants'

import {
  DatabaseManager,
  PGLITE_ASSET_SHA256,
  PGLITE_VERSION,
} from './DatabaseManager'
import { DatabaseException, PGLiteAbortedException } from './exception'

const mockPGliteCreate = jest.fn<Promise<PGlite>, unknown[]>()

jest.mock('@electric-sql/pglite', () => ({
  PGlite: {
    create: (...args: unknown[]) => mockPGliteCreate(...args),
  },
}))

jest.mock('drizzle-orm/pglite', () => ({
  drizzle: jest.fn(),
}))

const mockDrizzle = jest.mocked(drizzle)

const INERT_TAMPERED_WASM = new Uint8Array([
  0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
])

const PGLITE_DIST_DIR = path.resolve(
  __dirname,
  '../../node_modules/@electric-sql/pglite/dist',
)

type PGliteAssetName = keyof typeof PGLITE_ASSET_SHA256

function readDistAssetArrayBuffer(assetName: PGliteAssetName): ArrayBuffer {
  const buf = readFileSync(path.join(PGLITE_DIST_DIR, assetName))
  return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength)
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

describe('DatabaseManager.create', () => {
  const compileSpy = jest.spyOn(WebAssembly, 'compile')
  const revokeObjectUrlSpy = jest.spyOn(URL, 'revokeObjectURL')
  const consoleErrorSpy = jest
    .spyOn(console, 'error')
    .mockImplementation(() => {})
  const consoleLogSpy = jest.spyOn(console, 'log').mockImplementation(() => {})

  let authenticAssets: Record<PGliteAssetName, ArrayBuffer>

  function mockAssetResponses(
    overrides?: Partial<Record<PGliteAssetName, ArrayBuffer>>,
  ) {
    ;(requestUrl as jest.Mock).mockImplementation(async (url: string) => {
      if (url.endsWith('/postgres.data')) {
        return {
          arrayBuffer:
            overrides?.['postgres.data'] ?? authenticAssets['postgres.data'],
        }
      }
      if (url.endsWith('/postgres.wasm')) {
        return {
          arrayBuffer:
            overrides?.['postgres.wasm'] ?? authenticAssets['postgres.wasm'],
        }
      }
      if (url.endsWith('/vector.tar.gz')) {
        return {
          arrayBuffer:
            overrides?.['vector.tar.gz'] ?? authenticAssets['vector.tar.gz'],
        }
      }
      throw new Error(`Unexpected requestUrl: ${url}`)
    })
  }

  beforeAll(() => {
    authenticAssets = {
      'postgres.data': readDistAssetArrayBuffer('postgres.data'),
      'postgres.wasm': readDistAssetArrayBuffer('postgres.wasm'),
      'vector.tar.gz': readDistAssetArrayBuffer('vector.tar.gz'),
    }
  })

  beforeEach(() => {
    jest.clearAllMocks()
    mockAssetResponses()
    compileSpy.mockResolvedValue({} as WebAssembly.Module)
  })

  afterAll(() => {
    compileSpy.mockRestore()
    revokeObjectUrlSpy.mockRestore()
    consoleErrorSpy.mockRestore()
    consoleLogSpy.mockRestore()
  })

  it('pins PGLITE_VERSION and SHA-256 digests matching the installed @electric-sql/pglite package', () => {
    const pkg = JSON.parse(
      readFileSync(path.resolve(__dirname, '../../package.json'), 'utf8'),
    ) as { dependencies: Record<string, string> }
    expect(pkg.dependencies['@electric-sql/pglite']).toBe(PGLITE_VERSION)

    for (const [assetName, expectedHash] of Object.entries(
      PGLITE_ASSET_SHA256,
    ) as [PGliteAssetName, string][]) {
      const actualHash = createHash('sha256')
        .update(Buffer.from(authenticAssets[assetName]))
        .digest('hex')
      expect(actualHash).toBe(expectedHash)
    }
  })

  it('returns null without downloading PGlite assets when the legacy archive is absent', async () => {
    const { app } = createMockApp()

    const manager = await DatabaseManager.create(app)

    expect(manager).toBeNull()
    expect(requestUrl).not.toHaveBeenCalled()
    expect(mockPGliteCreate).not.toHaveBeenCalled()
  })

  it.each<[PGliteAssetName, ArrayBuffer]>([
    ['postgres.wasm', INERT_TAMPERED_WASM.slice().buffer],
    ['postgres.data', new Uint8Array([1, 2, 3, 4]).buffer],
    ['vector.tar.gz', new Uint8Array([5, 6, 7, 8]).buffer],
  ])(
    'rejects tampered %s before compiling WebAssembly or creating PGlite',
    async (assetName, tamperedBuffer) => {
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
    const corruptArchive = new Uint8Array([1, 2, 3, 4])
    const { app, adapter, binaryFiles } = createMockApp(corruptArchive)
    mockPGliteCreate.mockRejectedValueOnce(new Error('invalid gzip data'))

    await expect(DatabaseManager.create(app)).rejects.toThrow(DatabaseException)

    expect(mockPGliteCreate).toHaveBeenCalledTimes(1)
    expect(requestUrl).toHaveBeenCalledTimes(3)
    expect(revokeObjectUrlSpy).toHaveBeenCalledTimes(1)
    expect(adapter.writeBinary).not.toHaveBeenCalled()
    expect(adapter.remove).not.toHaveBeenCalled()
    const stored = binaryFiles.get(PGLITE_DB_PATH)
    expect(stored).toBeDefined()
    expect(new Uint8Array(stored ?? new ArrayBuffer(0))).toEqual(corruptArchive)
  })

  it('throws PGLiteAbortedException when PGlite aborts on outdated installer', async () => {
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

  it('opens an existing valid legacy archive with verified assets and revokes the vector blob URL', async () => {
    const archiveBytes = new Uint8Array([0x1f, 0x8b, 0x08, 0x00])
    const { app } = createMockApp(archiveBytes)
    const fakeClient = { close: jest.fn(), query: jest.fn() }
    const migrate = jest.fn(async () => {})
    const fakeDb = {
      dialect: { migrate },
      session: {},
    }
    mockPGliteCreate.mockResolvedValueOnce(fakeClient as unknown as PGlite)
    mockDrizzle.mockReturnValueOnce(
      fakeDb as unknown as ReturnType<typeof drizzle>,
    )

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
    expect(migrate).toHaveBeenCalledTimes(1)
    expect(manager?.getDb()).toBe(fakeDb)
  })
})
