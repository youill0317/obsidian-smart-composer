import { App, normalizePath, requestUrl } from 'obsidian'

import { PGLITE_DB_PATH } from '../constants'

import { DatabaseException, PGLiteAbortedException } from './exception'
import * as migrationsJson from './migrations.json'
import { LegacyTemplateManager } from './modules/template/TemplateManager'

// Pinned `@electric-sql/pglite` release loaded on demand only when an
// unmigrated legacy `.smtcmp_vector_db.tar.gz` archive is present.
export const PGLITE_VERSION = '0.2.12'
export const PGLITE_ASSET_SHA256 = {
  'index.cjs':
    'dba72096af736d6a3399e2052ea3ee46d99c87b2fd8a88f5d9cfa4bed9a51910',
  'postgres.cjs':
    'dc60317e4601577db9f4a9646d058d27c2fbedff1e9a15aeabb24d7d4ead6027',
  'postgres.data':
    '8bbecccbe044329462c8fd5148019ba0f82daa95e7f7737e2e71f9ce1f8c9528',
  'postgres.wasm':
    '6999f4a272f2c7a3ec9be4268f5c184dec973145ff0a3735b0f459a1a906e451',
  'vector.tar.gz':
    'd04da95473fd2706f2fe6147c260e2ed087fbe282791d0301a19ae89dcc5d5e1',
} as const

export type LegacyPgliteClient = {
  query: <T = Record<string, unknown>>(
    query: string,
    params?: unknown[],
  ) => Promise<{ rows: T[] }>
  exec: (query: string) => Promise<unknown>
  close: () => Promise<void>
}

export type LegacyPgliteConstructor = {
  create: (options: {
    loadDataDir: Blob
    fsBundle: Blob
    wasmModule: WebAssembly.Module
    extensions: { vector: URL }
  }) => Promise<LegacyPgliteClient>
}

export type MigrationEntry = {
  sql: string[]
  bps: boolean
  folderMillis: number
  hash: string
}

export const LEGACY_MIGRATIONS: MigrationEntry[] = Array.isArray(migrationsJson)
  ? (migrationsJson as unknown as MigrationEntry[])
  : (migrationsJson as unknown as { default: MigrationEntry[] }).default

export async function verifySha256(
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

function evaluateCjsModule(
  source: string,
  customRequire: (id: string) => unknown,
): Record<string, unknown> {
  const moduleObj: { exports: Record<string, unknown> } = { exports: {} }
  // Evaluates SHA-256-verified PGlite CJS bundles with an empty `process`
  // object so PGlite's IN_NODE check evaluates to false in Electron/Obsidian.
  // eslint-disable-next-line @typescript-eslint/no-implied-eval
  const evaluator = new Function(
    'exports',
    'require',
    'module',
    '__filename',
    '__dirname',
    'process',
    source,
  ) as (
    exports: Record<string, unknown>,
    require: (id: string) => unknown,
    module: { exports: Record<string, unknown> },
    filename: string,
    dirname: string,
    processObj: Record<string, never>,
  ) => void
  evaluator(moduleObj.exports, customRequire, moduleObj, '', '', {})
  return moduleObj.exports
}

export function loadPGliteConstructor(
  indexCjsSource: string,
  postgresCjsSource: string,
): LegacyPgliteConstructor {
  const postgresModule = evaluateCjsModule(postgresCjsSource, (id) => {
    throw new Error(`Unexpected require("${id}") in PGlite postgres.cjs`)
  })
  const indexModule = evaluateCjsModule(indexCjsSource, (id) => {
    if (id === './postgres.cjs') {
      return postgresModule
    }
    throw new Error(`Unexpected require("${id}") in PGlite index.cjs`)
  })
  const pgliteCtor = indexModule.PGlite as LegacyPgliteConstructor | undefined
  if (!pgliteCtor || typeof pgliteCtor.create !== 'function') {
    throw new Error('Loaded PGlite module does not export PGlite.create')
  }
  return pgliteCtor
}

export class DatabaseManager {
  private app: App
  private dbPath: string
  private pgClient: LegacyPgliteClient | null = null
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
    dbManager.pgClient = await dbManager.loadExistingDatabase()
    if (!dbManager.pgClient) {
      return null
    }
    await dbManager.migrateDatabase()

    // WeakMap setup
    const managers = {
      templateManager: new LegacyTemplateManager(dbManager.pgClient),
    }

    DatabaseManager.managers.set(dbManager, managers)

    console.log('Smart composer legacy database initialized.', dbManager)

    return dbManager
  }

  getDb(): LegacyPgliteClient | null {
    return this.pgClient
  }

  getTemplateManager(): LegacyTemplateManager {
    const managers = DatabaseManager.managers.get(this) ?? {}
    if (!managers.templateManager) {
      if (this.pgClient) {
        managers.templateManager = new LegacyTemplateManager(this.pgClient)
        DatabaseManager.managers.set(this, managers)
      } else {
        throw new Error('Database is not initialized')
      }
    }
    return managers.templateManager
  }

  private async loadExistingDatabase(): Promise<LegacyPgliteClient | null> {
    const databaseFileExists = await this.app.vault.adapter.exists(this.dbPath)
    if (!databaseFileExists) {
      return null
    }
    const fileBuffer = await this.app.vault.adapter.readBinary(this.dbPath)
    const fileBlob = new Blob([fileBuffer], { type: 'application/x-gzip' })
    const { pgliteCtor, fsBundle, wasmModule, vectorExtensionBundlePath } =
      await this.loadPGliteResources()
    try {
      return await pgliteCtor.create({
        loadDataDir: fileBlob,
        fsBundle: fsBundle,
        wasmModule: wasmModule,
        extensions: {
          vector: vectorExtensionBundlePath,
        },
      })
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
    if (!this.pgClient) {
      throw new Error('Database is not initialized')
    }
    try {
      await this.pgClient.exec('CREATE SCHEMA IF NOT EXISTS "drizzle";')
      await this.pgClient.exec(
        `CREATE TABLE IF NOT EXISTS "drizzle"."drizzle_migrations" (
          id SERIAL PRIMARY KEY,
          hash text NOT NULL,
          created_at bigint
        );`,
      )
      const { rows: dbMigrations } = await this.pgClient.query<{
        id: number
        hash: string
        created_at: string | number
      }>(
        'SELECT id, hash, created_at FROM "drizzle"."drizzle_migrations" ORDER BY created_at DESC LIMIT 1',
      )
      const lastDbMigration = dbMigrations[0]

      await this.pgClient.exec('BEGIN;')
      try {
        for (const migration of LEGACY_MIGRATIONS) {
          if (
            !lastDbMigration ||
            Number(lastDbMigration.created_at) < migration.folderMillis
          ) {
            for (const stmt of migration.sql) {
              if (stmt.trim().length > 0) {
                await this.pgClient.exec(stmt)
              }
            }
            await this.pgClient.query(
              'INSERT INTO "drizzle"."drizzle_migrations" ("hash", "created_at") VALUES ($1, $2)',
              [migration.hash, migration.folderMillis],
            )
          }
        }
        await this.pgClient.exec('COMMIT;')
      } catch (error) {
        try {
          await this.pgClient.exec('ROLLBACK;')
        } catch {
          // Ignore rollback failures so the original error is rethrown.
        }
        throw error
      }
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
  }

  private async loadPGliteResources(): Promise<{
    pgliteCtor: LegacyPgliteConstructor
    fsBundle: Blob
    wasmModule: WebAssembly.Module
    vectorExtensionBundlePath: URL
  }> {
    try {
      const baseUrl = `https://unpkg.com/@electric-sql/pglite@${PGLITE_VERSION}/dist`
      const [
        indexJsResponse,
        postgresJsResponse,
        fsBundleResponse,
        wasmResponse,
        vectorResponse,
      ] = await Promise.all([
        requestUrl(`${baseUrl}/index.cjs`),
        requestUrl(`${baseUrl}/postgres.cjs`),
        requestUrl(`${baseUrl}/postgres.data`),
        requestUrl(`${baseUrl}/postgres.wasm`),
        requestUrl(`${baseUrl}/vector.tar.gz`),
      ])

      await Promise.all([
        verifySha256(
          indexJsResponse.arrayBuffer,
          PGLITE_ASSET_SHA256['index.cjs'],
          'index.cjs',
        ),
        verifySha256(
          postgresJsResponse.arrayBuffer,
          PGLITE_ASSET_SHA256['postgres.cjs'],
          'postgres.cjs',
        ),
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

      const decoder = new TextDecoder()
      const pgliteCtor = loadPGliteConstructor(
        decoder.decode(indexJsResponse.arrayBuffer),
        decoder.decode(postgresJsResponse.arrayBuffer),
      )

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

      return { pgliteCtor, fsBundle, wasmModule, vectorExtensionBundlePath }
    } catch (error) {
      console.error('Error loading PGlite resources:', error)
      throw error
    }
  }
}
