import { PGlite } from '@electric-sql/pglite'
import { PgliteDatabase, drizzle } from 'drizzle-orm/pglite'
import { App, normalizePath, requestUrl } from 'obsidian'

import { PGLITE_DB_PATH } from '../constants'

import { DatabaseException, PGLiteAbortedException } from './exception'
import migrations from './migrations.json'
import { LegacyTemplateManager } from './modules/template/TemplateManager'

// Keep in sync with `@electric-sql/pglite` in package.json; update these
// digests whenever the package version changes.
export const PGLITE_VERSION = '0.2.12'
export const PGLITE_ASSET_SHA256 = {
  'postgres.data':
    '8bbecccbe044329462c8fd5148019ba0f82daa95e7f7737e2e71f9ce1f8c9528',
  'postgres.wasm':
    '6999f4a272f2c7a3ec9be4268f5c184dec973145ff0a3735b0f459a1a906e451',
  'vector.tar.gz':
    'd04da95473fd2706f2fe6147c260e2ed087fbe282791d0301a19ae89dcc5d5e1',
} as const

async function verifySha256(
  buffer: ArrayBuffer,
  expectedHex: string,
  assetName: string,
): Promise<void> {
  if (!globalThis.crypto?.subtle) {
    throw new Error(
      `Web Crypto API is unavailable; cannot verify SHA-256 digest for ${assetName}`,
    )
  }
  const digestBuffer = await globalThis.crypto.subtle.digest('SHA-256', buffer)
  const actualHex = Array.from(new Uint8Array(digestBuffer))
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('')
  if (actualHex !== expectedHex) {
    throw new Error(
      `SHA-256 mismatch for PGlite asset ${assetName}: expected ${expectedHex}, got ${actualHex}`,
    )
  }
}

export class DatabaseManager {
  private app: App
  private dbPath: string
  private pgClient: PGlite | null = null
  private db: PgliteDatabase | null = null
  // WeakMap to prevent circular references
  private static managers = new WeakMap<
    DatabaseManager,
    {
      templateManager?: LegacyTemplateManager
    }
  >()

  constructor(app: App, dbPath: string) {
    this.app = app
    this.dbPath = dbPath
  }

  static async create(app: App): Promise<DatabaseManager | null> {
    const dbManager = new DatabaseManager(app, normalizePath(PGLITE_DB_PATH))
    dbManager.db = await dbManager.loadExistingDatabase()
    if (!dbManager.db) {
      return null
    }
    await dbManager.migrateDatabase()

    // WeakMap setup
    const managers = {
      templateManager: new LegacyTemplateManager(app, dbManager.db),
    }

    // vacuum callback setup
    const vacuumCallback = dbManager.vacuum.bind(
      dbManager,
    ) as () => Promise<void>

    managers.templateManager.setVacuumCallback(vacuumCallback)

    DatabaseManager.managers.set(dbManager, managers)

    console.log('Smart composer database initialized.', dbManager)

    return dbManager
  }

  getDb() {
    return this.db
  }

  getTemplateManager(): LegacyTemplateManager {
    const managers = DatabaseManager.managers.get(this) ?? {}
    if (!managers.templateManager) {
      if (this.db) {
        managers.templateManager = new LegacyTemplateManager(this.app, this.db)
        DatabaseManager.managers.set(this, managers)
      } else {
        throw new Error('Database is not initialized')
      }
    }
    return managers.templateManager
  }

  // vacuum the database to release unused space
  async vacuum() {
    if (!this.pgClient) {
      return
    }
    await this.pgClient.query('VACUUM FULL;')
  }

  private async loadExistingDatabase(): Promise<PgliteDatabase | null> {
    const databaseFileExists = await this.app.vault.adapter.exists(this.dbPath)
    if (!databaseFileExists) {
      return null
    }
    const fileBuffer = await this.app.vault.adapter.readBinary(this.dbPath)
    const fileBlob = new Blob([fileBuffer], { type: 'application/x-gzip' })
    const { fsBundle, wasmModule, vectorExtensionBundlePath } =
      await this.loadPGliteResources()
    try {
      this.pgClient = await PGlite.create({
        loadDataDir: fileBlob,
        fsBundle: fsBundle,
        wasmModule: wasmModule,
        extensions: {
          vector: vectorExtensionBundlePath,
        },
      })
      return drizzle(this.pgClient)
    } catch (error) {
      console.error('loadExistingDatabase error', error)
      if (
        error instanceof Error &&
        error.message.includes(
          'Aborted(). Build with -sASSERTIONS for more info.',
        )
      ) {
        // This error occurs when using an outdated Obsidian installer version
        throw new PGLiteAbortedException()
      }
      // The archive cannot be read. Leave it untouched on disk and report the failure.
      const reason = error instanceof Error ? error.message : String(error)
      throw new DatabaseException(
        `Failed to open legacy database archive "${this.dbPath}": ${reason}`,
      )
    } finally {
      URL.revokeObjectURL(vectorExtensionBundlePath.href)
    }
  }

  private async migrateDatabase(): Promise<void> {
    try {
      // Workaround for running Drizzle migrations in a browser environment
      // This method uses an undocumented API to perform migrations
      // See: https://github.com/drizzle-team/drizzle-orm/discussions/2532#discussioncomment-10780523
      // eslint-disable-next-line @typescript-eslint/ban-ts-comment
      // @ts-expect-error
      await this.db.dialect.migrate(migrations, this.db.session, {
        migrationsTable: 'drizzle_migrations',
      })
    } catch (error) {
      console.error('Error migrating database:', error)
      throw error
    }
  }

  async cleanup() {
    // WeakMap cleanup
    DatabaseManager.managers.delete(this)
    await this.pgClient?.close()
    this.pgClient = null
    this.db = null
  }

  // TODO: This function is a temporary workaround chosen due to the difficulty of bundling postgres.wasm and postgres.data from node_modules into a single JS file. The ultimate goal is to bundle everything into one JS file in the future.
  private async loadPGliteResources(): Promise<{
    fsBundle: Blob
    wasmModule: WebAssembly.Module
    vectorExtensionBundlePath: URL
  }> {
    try {
      const baseUrl = `https://unpkg.com/@electric-sql/pglite@${PGLITE_VERSION}/dist`
      const [fsBundleResponse, wasmResponse, vectorResponse] =
        await Promise.all([
          requestUrl(`${baseUrl}/postgres.data`),
          requestUrl(`${baseUrl}/postgres.wasm`),
          requestUrl(`${baseUrl}/vector.tar.gz`),
        ])

      await Promise.all([
        verifySha256(
          fsBundleResponse.arrayBuffer,
          PGLITE_ASSET_SHA256['postgres.data'],
          'postgres.data',
        ),
        verifySha256(
          wasmResponse.arrayBuffer,
          PGLITE_ASSET_SHA256['postgres.wasm'],
          'postgres.wasm',
        ),
        verifySha256(
          vectorResponse.arrayBuffer,
          PGLITE_ASSET_SHA256['vector.tar.gz'],
          'vector.tar.gz',
        ),
      ])

      const wasmModule = await WebAssembly.compile(wasmResponse.arrayBuffer)
      const fsBundle = new Blob([fsBundleResponse.arrayBuffer], {
        type: 'application/octet-stream',
      })
      const vectorBundle = new Blob([vectorResponse.arrayBuffer], {
        type: 'application/gzip',
      })
      const vectorExtensionBundlePath = new URL(
        URL.createObjectURL(vectorBundle),
      )

      return { fsBundle, wasmModule, vectorExtensionBundlePath }
    } catch (error) {
      console.error('Error loading PGlite resources:', error)
      throw error
    }
  }
}
