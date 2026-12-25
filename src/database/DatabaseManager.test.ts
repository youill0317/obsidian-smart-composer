import { PGlite } from '@electric-sql/pglite'
import { drizzle } from 'drizzle-orm/pglite'
import { App, requestUrl } from 'obsidian'

import { PGLITE_DB_PATH } from '../constants'

import { DatabaseManager } from './DatabaseManager'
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
  const consoleErrorSpy = jest
    .spyOn(console, 'error')
    .mockImplementation(() => {})
  const consoleLogSpy = jest.spyOn(console, 'log').mockImplementation(() => {})

  beforeEach(() => {
    jest.clearAllMocks()
    ;(requestUrl as jest.Mock).mockResolvedValue({
      arrayBuffer: new ArrayBuffer(8),
    })
    compileSpy.mockResolvedValue({} as WebAssembly.Module)
  })

  afterAll(() => {
    compileSpy.mockRestore()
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

  it('throws DatabaseException instead of creating an empty database when the archive is corrupt', async () => {
    const corruptArchive = new Uint8Array([1, 2, 3, 4])
    const { app, adapter, binaryFiles } = createMockApp(corruptArchive)
    mockPGliteCreate.mockRejectedValueOnce(new Error('invalid gzip data'))

    await expect(DatabaseManager.create(app)).rejects.toThrow(DatabaseException)

    expect(mockPGliteCreate).toHaveBeenCalledTimes(1)
    expect(requestUrl).toHaveBeenCalledTimes(2)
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
  })

  it('opens an existing valid legacy archive and runs migrations', async () => {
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
    expect(mockPGliteCreate).toHaveBeenCalledTimes(1)
    expect(mockPGliteCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        loadDataDir: expect.any(Blob),
      }),
    )
    expect(migrate).toHaveBeenCalledTimes(1)
    expect(manager?.getDb()).toBe(fakeDb)
  })
})
