import { App, TFile } from 'obsidian'

import {
  LLMAPIKeyInvalidException,
  LLMAPIKeyNotSetException,
  LLMBaseUrlNotSetException,
  LLMRateLimitExceededException,
} from '../../../core/llm/exception'
import { RAGException, RAGSetupException } from '../../../core/rag/ragErrors'
import { EmbeddingModelClient } from '../../../types/embedding'

import { VectorManager } from './VectorManager'
import { VectorStorageAdapter, VectorStore } from './VectorStore'

jest.mock('../../../utils/common/retry-with-backoff', () => {
  const actual = jest.requireActual<
    typeof import('../../../utils/common/retry-with-backoff')
  >('../../../utils/common/retry-with-backoff')
  return {
    ...actual,
    retryWithBackoff: <T>(
      request: () => Promise<T>,
      options?: Parameters<typeof actual.retryWithBackoff<T>>[1],
    ): Promise<T> =>
      actual.retryWithBackoff(request, {
        ...options,
        startingDelay: 0,
        maxDelay: 0,
      }),
  }
})

function memoryAdapter(options?: {
  failWrite?: boolean
}): VectorStorageAdapter {
  const files = new Map<string, ArrayBuffer>()
  const folders = new Set<string>()
  return {
    exists: async (path) => folders.has(path) || files.has(path),
    mkdir: async (path) => {
      folders.add(path)
    },
    list: async (dir) => ({
      files: [...files.keys()].filter((path) => path.startsWith(`${dir}/`)),
      folders: [],
    }),
    writeBinary: async (path, data) => {
      if (options?.failWrite) {
        throw new Error('Disk full')
      }
      files.set(path, data.slice(0))
    },
    readBinary: async (path) => {
      const data = files.get(path)
      if (!data) throw new Error(path)
      return data.slice(0)
    },
    remove: async (path) => {
      files.delete(path)
    },
  }
}

function createMockApp(fileContents: Record<string, string>): App {
  const files = Object.keys(fileContents).map(
    (path, idx) =>
      ({
        path,
        stat: { mtime: 1000 + idx },
      }) as unknown as TFile,
  )
  const fileMap = new Map(files.map((file) => [file.path, file]))
  return {
    vault: {
      getMarkdownFiles: () => files,
      getAbstractFileByPath: (path: string) => fileMap.get(path) ?? null,
      cachedRead: async (file: TFile) => fileContents[file.path] ?? '',
    },
  } as unknown as App
}

function createModel(
  overrides: Partial<EmbeddingModelClient> = {},
): EmbeddingModelClient {
  return {
    id: 'openai/text-embedding-3-small',
    dimension: 3,
    providerId: 'openai',
    providerLabel: 'OpenAI',
    getEmbedding: async () => [0.1, 0.2, 0.3],
    ...overrides,
  }
}

describe('VectorManager.updateVaultIndex', () => {
  it('uses batched getEmbeddings instead of per-chunk getEmbedding for 500 chunks', async () => {
    const fileContents: Record<string, string> = {}
    for (let i = 0; i < 500; i++) {
      fileContents[`notes/doc-${i}.md`] = `Chunk content number ${i}`
    }

    const app = createMockApp(fileContents)
    const store = new VectorStore(memoryAdapter())
    const manager = new VectorManager(app, store)

    const getEmbeddingMock = jest.fn()
    const getEmbeddingsMock = jest.fn(async (texts: string[]) =>
      texts.map((text) => {
        const match = /(\d+)$/.exec(text)
        const id = match ? Number(match[1]) : 0
        return [id, id + 1, 1]
      }),
    )

    const model: EmbeddingModelClient = {
      id: 'openai/test-model',
      dimension: 3,
      getEmbedding: getEmbeddingMock,
      getEmbeddings: getEmbeddingsMock,
    }

    const progressUpdates: number[] = []
    const result = await manager.updateVaultIndex(
      model,
      {
        chunkSize: 1000,
        excludePatterns: [],
        includePatterns: [],
      },
      (progress) => {
        progressUpdates.push(progress.completedChunks)
      },
    )

    // Regression guard: 500 chunks must be sent in 5 batch calls, never 500 single calls
    expect(getEmbeddingsMock).toHaveBeenCalledTimes(5)
    expect(getEmbeddingMock).not.toHaveBeenCalled()
    expect(progressUpdates[0]).toBe(0)
    expect(progressUpdates[progressUpdates.length - 1]).toBe(500)
    expect(result.indexedFiles).toBe(500)
    expect(result.failedFiles).toEqual([])

    const index = await store.getIndex(model)
    expect(index.paths()).toHaveLength(500)
    expect(index.getMtime('notes/doc-499.md')).toBe(1499)
  })

  it('falls back to per-chunk calls on non-fatal batch failure, isolating only the broken chunk', async () => {
    const fileContents: Record<string, string> = {
      'notes/good-1.md': 'Healthy note one',
      'notes/bad.md': 'Broken chunk payload',
      'notes/good-2.md': 'Healthy note two',
    }

    const app = createMockApp(fileContents)
    const store = new VectorStore(memoryAdapter())
    const manager = new VectorManager(app, store)

    const getEmbeddingsMock = jest
      .fn()
      .mockRejectedValue(new Error('400 Bad Request: array input rejected'))
    const getEmbeddingMock = jest.fn(async (text: string) => {
      if (text.includes('Broken chunk payload')) {
        throw new Error('Invalid chunk input')
      }
      return [1, 0, 0]
    })

    const model: EmbeddingModelClient = {
      id: 'custom/test-model',
      dimension: 3,
      getEmbedding: getEmbeddingMock,
      getEmbeddings: getEmbeddingsMock,
    }

    const result = await manager.updateVaultIndex(model, {
      chunkSize: 1000,
      excludePatterns: [],
      includePatterns: [],
    })

    expect(getEmbeddingsMock).toHaveBeenCalledTimes(1)
    expect(getEmbeddingMock).toHaveBeenCalledTimes(3)
    expect(result.indexedFiles).toBe(2)
    expect(result.failedFiles).toHaveLength(1)
    expect(result.failedFiles[0].path).toBe('notes/bad.md')

    const index = await store.getIndex(model)
    expect(index.paths().sort()).toEqual(['notes/good-1.md', 'notes/good-2.md'])
    expect(index.getMtime('notes/bad.md')).toBeUndefined()
  })

  it('aborts immediately on fatal credential errors without falling back to per-chunk calls', async () => {
    const app = createMockApp({
      'notes/a.md': 'Note A',
      'notes/b.md': 'Note B',
    })
    const store = new VectorStore(memoryAdapter())
    const manager = new VectorManager(app, store)

    const getEmbeddingMock = jest.fn()
    const getEmbeddingsMock = jest
      .fn()
      .mockRejectedValue(new LLMAPIKeyInvalidException('Invalid API key'))

    const model: EmbeddingModelClient = {
      id: 'openai/test-model',
      dimension: 3,
      getEmbedding: getEmbeddingMock,
      getEmbeddings: getEmbeddingsMock,
    }

    await expect(
      manager.updateVaultIndex(model, {
        chunkSize: 1000,
        excludePatterns: [],
        includePatterns: [],
      }),
    ).rejects.toThrow(LLMAPIKeyInvalidException)

    expect(getEmbeddingsMock).toHaveBeenCalledTimes(1)
    expect(getEmbeddingMock).not.toHaveBeenCalled()
  })

  it('does not fall back to per-chunk calls when rate-limit retries are exhausted', async () => {
    const app = createMockApp({
      'notes/a.md': 'Note A',
      'notes/b.md': 'Note B',
    })
    const store = new VectorStore(memoryAdapter())
    const manager = new VectorManager(app, store)

    const getEmbeddingMock = jest.fn()
    const getEmbeddingsMock = jest
      .fn()
      .mockRejectedValue(new LLMRateLimitExceededException('Rate limited'))

    const model: EmbeddingModelClient = {
      id: 'openai/test-model',
      dimension: 3,
      providerId: 'openai',
      providerLabel: 'OpenAI',
      getEmbedding: getEmbeddingMock,
      getEmbeddings: getEmbeddingsMock,
    }

    let caught: unknown
    try {
      await manager.updateVaultIndex(model, {
        chunkSize: 1000,
        excludePatterns: [],
        includePatterns: [],
      })
    } catch (error) {
      caught = error
    }

    expect(caught).toBeInstanceOf(RAGException)
    expect((caught as RAGException).summary.code).toBe('rate-limit')
    expect((caught as RAGException).summary.failedFileCount).toBe(2)
    // 8 attempts via backOff, zero fallback calls to getEmbedding
    expect(getEmbeddingsMock).toHaveBeenCalledTimes(8)
    expect(getEmbeddingMock).not.toHaveBeenCalled()
  })

  it('stops dispatching new batches on fatal error and waits for active batch workers to settle before saving', async () => {
    const fileContents: Record<string, string> = {}
    for (let i = 0; i < 500; i++) {
      fileContents[`notes/doc-${i}.md`] = `Batch chunk ${i}`
    }

    const app = createMockApp(fileContents)
    const baseAdapter = memoryAdapter()
    const events: string[] = []
    const adapter: VectorStorageAdapter = {
      ...baseAdapter,
      writeBinary: async (path, data) => {
        events.push('save')
        return baseAdapter.writeBinary(path, data)
      },
    }
    const store = new VectorStore(adapter)
    const manager = new VectorManager(app, store)

    const firstErr = new LLMAPIKeyInvalidException('Invalid API key')
    let batchCallIndex = 0
    const getEmbeddingsMock = jest.fn(async (texts: string[]) => {
      const currentBatch = batchCallIndex++
      events.push(`start-${currentBatch}`)
      if (currentBatch === 0) {
        await new Promise((resolve) => setTimeout(resolve, 5))
        events.push(`fail-${currentBatch}`)
        throw firstErr
      }
      await new Promise((resolve) => setTimeout(resolve, 25))
      events.push(`settle-${currentBatch}`)
      return texts.map(() => [0.1, 0.2, 0.3])
    })

    const model: EmbeddingModelClient = {
      id: 'openai/test-model',
      dimension: 3,
      getEmbedding: jest.fn(),
      getEmbeddings: getEmbeddingsMock,
    }

    await expect(
      manager.updateVaultIndex(model, {
        chunkSize: 1000,
        excludePatterns: [],
        includePatterns: [],
      }),
    ).rejects.toThrow(firstErr)

    // Only MAX_CONCURRENT_BATCHES (3) batches should have been dispatched; batches 3 and 4 never start
    expect(getEmbeddingsMock).toHaveBeenCalledTimes(3)
    const saveIndex = events.indexOf('save')
    expect(saveIndex).toBeGreaterThan(-1)
    expect(events.indexOf('settle-1')).toBeGreaterThan(-1)
    expect(events.indexOf('settle-2')).toBeGreaterThan(-1)
    expect(events.indexOf('settle-1')).toBeLessThan(saveIndex)
    expect(events.indexOf('settle-2')).toBeLessThan(saveIndex)
  })

  it('stops dispatching per-chunk fallback work on fatal error and waits for active fallback workers to settle before saving', async () => {
    const fileContents: Record<string, string> = {}
    for (let i = 0; i < 8; i++) {
      fileContents[`notes/fallback-${i}.md`] = `Fallback chunk ${i}`
    }

    const app = createMockApp(fileContents)
    const store = new VectorStore(memoryAdapter())
    const manager = new VectorManager(app, store)

    const firstErr = new LLMAPIKeyInvalidException('Invalid API key')
    const secondErr = new LLMAPIKeyNotSetException('Secondary error')
    const events: string[] = []
    let chunkCallIndex = 0

    const getEmbeddingMock = jest.fn(async () => {
      const currentChunk = chunkCallIndex++
      events.push(`start-${currentChunk}`)
      if (currentChunk === 0) {
        await new Promise((resolve) => setTimeout(resolve, 5))
        events.push(`fail-${currentChunk}`)
        throw firstErr
      }
      if (currentChunk === 1) {
        await new Promise((resolve) => setTimeout(resolve, 25))
        events.push(`settle-${currentChunk}`)
        throw secondErr
      }
      await new Promise((resolve) => setTimeout(resolve, 20))
      events.push(`settle-${currentChunk}`)
      return [0.1, 0.2, 0.3]
    })

    const model = createModel({
      getEmbedding: getEmbeddingMock,
    })

    const index = await store.getIndex(model)
    const flushSpy = jest.spyOn(index, 'flush').mockImplementation(async () => {
      events.push('flush')
    })

    try {
      await expect(
        manager.updateVaultIndex(model, {
          chunkSize: 1000,
          excludePatterns: [],
          includePatterns: [],
        }),
      ).rejects.toThrow(firstErr)

      // Only FALLBACK_EMBEDDING_CONCURRENCY (4) chunks should have started
      expect(getEmbeddingMock).toHaveBeenCalledTimes(4)
      const flushIndex = events.indexOf('flush')
      expect(flushIndex).toBeGreaterThan(-1)
      expect(events.indexOf('settle-1')).toBeGreaterThan(-1)
      expect(events.indexOf('settle-2')).toBeGreaterThan(-1)
      expect(events.indexOf('settle-3')).toBeGreaterThan(-1)
      expect(events.indexOf('settle-1')).toBeLessThan(flushIndex)
      expect(events.indexOf('settle-2')).toBeLessThan(flushIndex)
      expect(events.indexOf('settle-3')).toBeLessThan(flushIndex)
    } finally {
      flushSpy.mockRestore()
    }
  })
})

describe('VectorManager error propagation and classification', () => {
  it('validates provider readiness even when filesToIndex is empty', async () => {
    const app = createMockApp({})
    const store = new VectorStore(memoryAdapter())
    const manager = new VectorManager(app, store)
    const model = createModel({
      validateReady: () => {
        throw new RAGSetupException({
          code: 'provider-not-configured',
          title: 'Embedding provider not configured',
          message: 'Voyage AI API key is missing.',
          providerId: 'voyage',
          providerLabel: 'Voyage AI',
          modelId: 'voyage/voyage-4',
          canOpenSettings: true,
          canRetry: true,
        })
      },
    })

    await expect(
      manager.updateVaultIndex(model, {
        chunkSize: 1000,
        excludePatterns: [],
        includePatterns: [],
      }),
    ).rejects.toThrow(RAGSetupException)
  })

  it.each([
    [
      'LLMAPIKeyNotSetException',
      new LLMAPIKeyNotSetException('API key missing'),
      LLMAPIKeyNotSetException,
    ],
    [
      'LLMAPIKeyInvalidException',
      new LLMAPIKeyInvalidException('API key invalid'),
      LLMAPIKeyInvalidException,
    ],
    [
      'LLMBaseUrlNotSetException',
      new LLMBaseUrlNotSetException('Base URL missing'),
      LLMBaseUrlNotSetException,
    ],
  ])(
    're-throws %s instead of swallowing it',
    async (_name, error, ErrorCls) => {
      const app = createMockApp({ 'note.md': 'Hello world' })
      const store = new VectorStore(memoryAdapter())
      const manager = new VectorManager(app, store)
      const model = createModel({
        getEmbedding: async () => {
          throw error
        },
      })

      await expect(
        manager.updateVaultIndex(model, {
          chunkSize: 1000,
          excludePatterns: [],
          includePatterns: [],
        }),
      ).rejects.toThrow(ErrorCls)
    },
  )

  it('classifies total-batch rate-limit failures with provider, status 429, and affected file count', async () => {
    const app = createMockApp({
      'a.md': 'First note content',
      'b.md': 'Second note content',
    })
    const store = new VectorStore(memoryAdapter())
    const manager = new VectorManager(app, store)
    const progressEvents: { waitingForRateLimit?: boolean }[] = []
    const model = createModel({
      providerId: 'voyage',
      providerLabel: 'Voyage AI',
      getEmbedding: async () => {
        throw new LLMRateLimitExceededException('Rate limit exceeded')
      },
    })

    let caught: unknown
    try {
      await manager.updateVaultIndex(
        model,
        {
          chunkSize: 1000,
          excludePatterns: [],
          includePatterns: [],
        },
        (progress) => progressEvents.push(progress),
      )
    } catch (error) {
      caught = error
    }

    expect(caught).toBeInstanceOf(RAGException)
    const summary = (caught as RAGException).summary
    expect(summary.code).toBe('rate-limit')
    expect(summary.providerLabel).toBe('Voyage AI')
    expect(summary.httpStatus).toBe(429)
    expect(summary.failedFileCount).toBe(2)
    expect(progressEvents.some((e) => e.waitingForRateLimit)).toBe(true)
  })

  it('returns structured partial failure summary while saving succeeded files', async () => {
    const app = createMockApp({
      'ok.md': 'Valid note',
      'bad.md': 'Failing note',
    })
    const store = new VectorStore(memoryAdapter())
    const manager = new VectorManager(app, store)
    const model = createModel({
      getEmbedding: async (text) => {
        if (text.includes('Failing')) {
          const err = new Error('Upstream server error') as Error & {
            status?: number
          }
          err.status = 500
          throw err
        }
        return [1, 0, 0]
      },
    })

    const result = await manager.updateVaultIndex(model, {
      chunkSize: 1000,
      excludePatterns: [],
      includePatterns: [],
    })

    expect(result.indexedFiles).toBe(1)
    expect(result.failedFiles).toHaveLength(1)
    expect(result.failedFiles[0].path).toBe('bad.md')
    expect(result.errorSummary).toBeDefined()
    expect(result.errorSummary?.providerLabel).toBe('OpenAI')
    expect(result.errorSummary?.httpStatus).toBe(500)
    expect(result.errorSummary?.failedFileCount).toBe(1)
  })

  it('throws structured RAGException when vector index save fails', async () => {
    const app = createMockApp({ 'a.md': 'Hello world' })
    const store = new VectorStore(memoryAdapter({ failWrite: true }))
    const manager = new VectorManager(app, store)
    const model = createModel()

    let caught: unknown
    try {
      await manager.updateVaultIndex(model, {
        chunkSize: 1000,
        excludePatterns: [],
        includePatterns: [],
      })
    } catch (error) {
      caught = error
    }

    expect(caught).toBeInstanceOf(RAGException)
    const summary = (caught as RAGException).summary
    expect(summary.code).toBe('save-failed')
    expect(summary.reason).toContain('Disk full')
  })
})

describe('VectorManager pattern compilation and scope-first filtering', () => {
  it('applies include/exclude patterns and removes newly excluded files when patterns change', async () => {
    const app = createMockApp({
      'notes/keep.md': 'Keep this note',
      'notes/archive/old.md': 'Archive note',
      'templates/daily.md': 'Template note',
      'projects/alpha.md': 'Project note',
    })
    const store = new VectorStore(memoryAdapter())
    const manager = new VectorManager(app, store)
    const model = createModel()

    await manager.updateVaultIndex(model, {
      chunkSize: 1000,
      excludePatterns: ['{notes/archive,templates}/**'],
      includePatterns: ['# active roots', '{notes,projects}/**/*.md'],
    })

    const index = await store.getIndex(model)
    expect(index.paths().sort()).toEqual(['notes/keep.md', 'projects/alpha.md'])

    // Narrow includePatterns on the next call; changes must apply immediately
    // with no stale cache and deleteStaleVectors must remove newly excluded paths.
    await manager.updateVaultIndex(model, {
      chunkSize: 1000,
      excludePatterns: ['{notes/archive,templates}/**'],
      includePatterns: ['notes/**/*.md'],
    })

    expect(index.paths().sort()).toEqual(['notes/keep.md'])
  })

  it('filters by scope before evaluating compiled glob patterns in getFilesToIndex', async () => {
    const fileContents: Record<string, string> = {}
    for (let i = 0; i < 50; i++) {
      fileContents[`notes/doc-${i}.md`] = `Note content ${i}`
    }

    const app = createMockApp(fileContents)
    const store = new VectorStore(memoryAdapter())
    const manager = new VectorManager(app, store)
    const model = createModel()

    const { Minimatch } = await import('minimatch')
    const matchSpy = jest.spyOn(Minimatch.prototype, 'match')

    try {
      const result = await manager.updateVaultIndex(model, {
        chunkSize: 1000,
        excludePatterns: ['archive/**', 'templates/**'],
        includePatterns: ['notes/**/*.md', 'projects/**/*.md'],
        scope: {
          files: ['notes/doc-1.md', 'notes/doc-2.md'],
          folders: [],
        },
      })

      expect(result.indexedFiles).toBe(2)
      // Index started empty (0 stale checks), and only the 2 in-scope files
      // should reach glob matching (2 exclude checks + 1 matching include check each = 6).
      expect(matchSpy).toHaveBeenCalledTimes(6)

      const index = await store.getIndex(model)
      expect(index.paths().sort()).toEqual(['notes/doc-1.md', 'notes/doc-2.md'])
    } finally {
      matchSpy.mockRestore()
    }
  })
})

describe('VectorManager empty-file handling in getFilesToIndex', () => {
  it('skips unindexed files with stat.size === 0 without calling cachedRead, while preserving fallback when stat.size is undefined', async () => {
    const fileContents: Record<string, string> = {
      'notes/empty-with-size.md': '',
      'notes/empty-without-size.md': '',
      'notes/non-empty-without-size.md': 'Content without stat.size',
      'notes/non-empty-with-size.md': 'Content with stat.size',
    }
    const files: TFile[] = [
      {
        path: 'notes/empty-with-size.md',
        stat: { mtime: 1001, size: 0 },
      } as unknown as TFile,
      {
        path: 'notes/empty-without-size.md',
        stat: { mtime: 1002 },
      } as unknown as TFile,
      {
        path: 'notes/non-empty-without-size.md',
        stat: { mtime: 1003 },
      } as unknown as TFile,
      {
        path: 'notes/non-empty-with-size.md',
        stat: { mtime: 1004, size: 22 },
      } as unknown as TFile,
    ]
    const fileMap = new Map(files.map((file) => [file.path, file]))
    const cachedRead = jest.fn(
      async (file: TFile) => fileContents[file.path] ?? '',
    )
    const app = {
      vault: {
        getMarkdownFiles: () => files,
        getAbstractFileByPath: (path: string) => fileMap.get(path) ?? null,
        cachedRead,
      },
    } as unknown as App

    const store = new VectorStore(memoryAdapter())
    const manager = new VectorManager(app, store)
    const model = createModel()

    const result = await manager.updateVaultIndex(model, {
      chunkSize: 1000,
      excludePatterns: [],
      includePatterns: [],
    })

    expect(result.indexedFiles).toBe(2)
    expect(result.failedFiles).toEqual([])
    expect(cachedRead).not.toHaveBeenCalledWith(
      expect.objectContaining({ path: 'notes/empty-with-size.md' }),
    )
    expect(cachedRead).toHaveBeenCalledWith(
      expect.objectContaining({ path: 'notes/empty-without-size.md' }),
    )

    const index = await store.getIndex(model)
    expect(index.paths().sort()).toEqual([
      'notes/non-empty-with-size.md',
      'notes/non-empty-without-size.md',
    ])

    // On a repeated warm query, 0-byte files with stat.size === 0 still trigger zero cachedRead calls.
    cachedRead.mockClear()
    const warmResult = await manager.updateVaultIndex(model, {
      chunkSize: 1000,
      excludePatterns: [],
      includePatterns: [],
    })
    expect(warmResult.indexedFiles).toBe(0)
    expect(cachedRead).not.toHaveBeenCalledWith(
      expect.objectContaining({ path: 'notes/empty-with-size.md' }),
    )
    expect(cachedRead).toHaveBeenCalledTimes(1)
    expect(cachedRead).toHaveBeenCalledWith(
      expect.objectContaining({ path: 'notes/empty-without-size.md' }),
    )
  })
})

describe('VectorManager ephemeral scoped retrieval for excluded mentions', () => {
  it('embeds excluded explicit mentions in memory without writing to ModelVectorIndex or on-disk shards, and keeps unscoped search isolated', async () => {
    const adapter = memoryAdapter()
    const writeBinarySpy = jest.spyOn(adapter, 'writeBinary')
    const app = createMockApp({
      'notes/active.md': 'Active project roadmap',
      'Archive/annual-review.md': 'Annual review 2025 strategic outcomes',
      'Archive/2025/q4.md': 'Q4 quarterly archive notes',
    })
    const store = new VectorStore(adapter)
    const manager = new VectorManager(app, store)
    const model = createModel({
      getEmbedding: jest.fn(async (text: string) =>
        text.includes('Annual review') ? [1, 0, 0] : [0, 1, 0],
      ),
    })

    const scope = {
      files: ['Archive/annual-review.md'],
      folders: [],
    }

    // Persistent indexing stays strictly bound to excludePatterns
    const indexResult = await manager.updateVaultIndex(model, {
      chunkSize: 1000,
      excludePatterns: ['Archive/**'],
      includePatterns: [],
      scope,
    })
    expect(indexResult.indexedFiles).toBe(0)

    const progressUpdates: {
      completedChunks: number
      totalChunks: number
      totalFiles: number
    }[] = []
    const ephemeralFiles = await manager.prepareEphemeralScope(
      model,
      {
        chunkSize: 1000,
        excludePatterns: ['Archive/**'],
        includePatterns: [],
        scope,
      },
      (progress) => progressUpdates.push(progress),
    )

    expect(ephemeralFiles).toHaveLength(1)
    expect(ephemeralFiles[0].path).toBe('Archive/annual-review.md')
    expect(progressUpdates.length).toBeGreaterThanOrEqual(2)
    expect(progressUpdates[0]).toEqual({
      completedChunks: 0,
      totalChunks: 1,
      totalFiles: 1,
    })
    expect(progressUpdates[progressUpdates.length - 1]).toEqual({
      completedChunks: 1,
      totalChunks: 1,
      totalFiles: 1,
    })

    const scopedResults = await manager.performSimilaritySearch(
      [1, 0, 0],
      model,
      {
        minSimilarity: 0.5,
        limit: 5,
        scope,
        ephemeralFiles,
      },
    )
    expect(scopedResults).toHaveLength(1)
    expect(scopedResults[0].path).toBe('Archive/annual-review.md')
    expect(scopedResults[0].content).toContain('Annual review 2025')
    expect(scopedResults[0].similarity).toBeCloseTo(1, 5)

    // Persistent index and on-disk shards contain zero vectors for excluded paths
    const persistentIndex = await store.getIndex(model)
    expect(persistentIndex.paths()).toEqual([])
    const diskIndex = await store.readFromDisk(model)
    expect(diskIndex.paths()).toEqual([])
    expect(writeBinarySpy).not.toHaveBeenCalled()

    // Unscoped search afterward returns zero chunks from excluded paths
    const unscopedResults = await manager.performSimilaritySearch(
      [1, 0, 0],
      model,
      {
        minSimilarity: 0.0,
        limit: 10,
      },
    )
    expect(unscopedResults).toEqual([])

    // Even if ephemeralFiles are mistakenly passed without a scope, unscoped search ignores them
    const guardedUnscopedResults = await manager.performSimilaritySearch(
      [1, 0, 0],
      model,
      {
        minSimilarity: 0.0,
        limit: 10,
        ephemeralFiles,
      },
    )
    expect(guardedUnscopedResults).toEqual([])
  })

  it('merges and ranks persistent and ephemeral results for mixed scopes up to limit', async () => {
    const app = createMockApp({
      'Projects/roadmap/plan.md': 'Roadmap high relevance',
      'Projects/roadmap/notes.md': 'Roadmap low relevance',
      'Archive/2025/retro.md': 'Archive medium relevance',
      'Archive/2025/deep.md': 'Archive top relevance',
    })
    const store = new VectorStore(memoryAdapter())
    const manager = new VectorManager(app, store)
    const model = createModel({
      getEmbedding: jest.fn(async (text: string) => {
        if (text.includes('Archive top')) return [1, 0, 0] // sim = 1.0
        if (text.includes('Roadmap high')) return [0.9, 0.436, 0] // sim ~ 0.9
        if (text.includes('Archive medium')) return [0.7, 0.714, 0] // sim ~ 0.7
        return [0.2, 0.98, 0] // sim ~ 0.2
      }),
    })

    const scope = {
      files: [],
      folders: ['Projects/roadmap', 'Archive/2025'],
    }
    const excludePatterns = ['Archive/**']
    const includePatterns = ['Projects/**']

    await manager.updateVaultIndex(model, {
      chunkSize: 1000,
      excludePatterns,
      includePatterns,
      scope,
    })
    const ephemeralFiles = await manager.prepareEphemeralScope(model, {
      chunkSize: 1000,
      excludePatterns,
      includePatterns,
      scope,
    })

    const persistentIndex = await store.getIndex(model)
    expect(persistentIndex.paths().sort()).toEqual([
      'Projects/roadmap/notes.md',
      'Projects/roadmap/plan.md',
    ])

    const merged = await manager.performSimilaritySearch([1, 0, 0], model, {
      minSimilarity: 0.1,
      limit: 3,
      scope,
      ephemeralFiles,
    })

    expect(merged.map((r) => r.path)).toEqual([
      'Archive/2025/deep.md',
      'Projects/roadmap/plan.md',
      'Archive/2025/retro.md',
    ])
    expect(merged[0].similarity).toBeGreaterThan(merged[1].similarity)
    expect(merged[1].similarity).toBeGreaterThan(merged[2].similarity)
  })

  it('reuses bounded ephemeral cache for unmodified files, invalidates on mtime/chunkSize/clear, and evicts LRU entries', async () => {
    const files: TFile[] = [
      {
        path: 'Archive/a.md',
        stat: { mtime: 100, size: 10 },
      } as unknown as TFile,
      {
        path: 'Archive/b.md',
        stat: { mtime: 100, size: 10 },
      } as unknown as TFile,
      {
        path: 'Archive/c.md',
        stat: { mtime: 100, size: 10 },
      } as unknown as TFile,
    ]
    const contents: Record<string, string> = {
      'Archive/a.md': 'Alpha note content',
      'Archive/b.md': 'Beta note content',
      'Archive/c.md': 'Gamma note content',
    }
    const fileMap = new Map(files.map((f) => [f.path, f]))
    const app = {
      vault: {
        getMarkdownFiles: () => files,
        getAbstractFileByPath: (path: string) => fileMap.get(path) ?? null,
        cachedRead: async (file: TFile) => contents[file.path] ?? '',
      },
    } as unknown as App

    const getEmbedding = jest.fn(async () => [1, 0, 0])
    const model = createModel({ getEmbedding })
    // Bound cache to 2 chunks so inserting a 3rd 1-chunk file evicts the LRU entry.
    const manager = new VectorManager(app, new VectorStore(memoryAdapter()), {
      ephemeralCache: { maxChunks: 2 },
    })

    // 1. First query embeds Archive/a.md
    await manager.prepareEphemeralScope(model, {
      chunkSize: 1000,
      excludePatterns: ['Archive/**'],
      includePatterns: [],
      scope: { files: ['Archive/a.md'], folders: [] },
    })
    expect(getEmbedding).toHaveBeenCalledTimes(1)

    // 2. Repeated query with same mtime hits cache (zero new embedding calls)
    await manager.prepareEphemeralScope(model, {
      chunkSize: 1000,
      excludePatterns: ['Archive/**'],
      includePatterns: [],
      scope: { files: ['Archive/a.md'], folders: [] },
    })
    expect(getEmbedding).toHaveBeenCalledTimes(1)

    // 3. Editing Archive/a.md (mtime changes) invalidates cache and re-embeds
    files[0].stat.mtime = 200
    contents['Archive/a.md'] = 'Updated alpha note content'
    await manager.prepareEphemeralScope(model, {
      chunkSize: 1000,
      excludePatterns: ['Archive/**'],
      includePatterns: [],
      scope: { files: ['Archive/a.md'], folders: [] },
    })
    expect(getEmbedding).toHaveBeenCalledTimes(2)

    // 4. Changing chunkSize misses cache and re-embeds
    await manager.prepareEphemeralScope(model, {
      chunkSize: 500,
      excludePatterns: ['Archive/**'],
      includePatterns: [],
      scope: { files: ['Archive/a.md'], folders: [] },
    })
    expect(getEmbedding).toHaveBeenCalledTimes(3)

    // 5. LRU eviction under maxChunks: 2 (cache currently holds a@1000 and a@500;
    //    inserting b and c evicts older entries so b remains cached and a@1000 is evicted)
    await manager.prepareEphemeralScope(model, {
      chunkSize: 1000,
      excludePatterns: ['Archive/**'],
      includePatterns: [],
      scope: { files: ['Archive/b.md'], folders: [] },
    })
    await manager.prepareEphemeralScope(model, {
      chunkSize: 1000,
      excludePatterns: ['Archive/**'],
      includePatterns: [],
      scope: { files: ['Archive/c.md'], folders: [] },
    })
    expect(getEmbedding).toHaveBeenCalledTimes(5)

    // b and c are in cache -> 0 new calls
    await manager.prepareEphemeralScope(model, {
      chunkSize: 1000,
      excludePatterns: ['Archive/**'],
      includePatterns: [],
      scope: { files: ['Archive/b.md', 'Archive/c.md'], folders: [] },
    })
    expect(getEmbedding).toHaveBeenCalledTimes(5)

    // a@1000 was evicted -> re-embeds
    await manager.prepareEphemeralScope(model, {
      chunkSize: 1000,
      excludePatterns: ['Archive/**'],
      includePatterns: [],
      scope: { files: ['Archive/a.md'], folders: [] },
    })
    expect(getEmbedding).toHaveBeenCalledTimes(6)

    // 6. clearEphemeralCache forces re-embedding
    manager.clearEphemeralCache()
    await manager.prepareEphemeralScope(model, {
      chunkSize: 1000,
      excludePatterns: ['Archive/**'],
      includePatterns: [],
      scope: { files: ['Archive/a.md'], folders: [] },
    })
    expect(getEmbedding).toHaveBeenCalledTimes(7)
  })
})
