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

jest.mock('exponential-backoff', () => ({
  backOff: async <T>(
    request: () => Promise<T>,
    options?: {
      numOfAttempts?: number
      retry?: (e: unknown, attemptNumber: number) => boolean
    },
  ): Promise<T> => {
    const maxAttempts = options?.numOfAttempts ?? 1
    let attempt = 1
    for (;;) {
      try {
        return await request()
      } catch (error) {
        if (attempt >= maxAttempts || !options?.retry?.(error, attempt)) {
          throw error
        }
        attempt += 1
      }
    }
  },
}))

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

describe('VectorManager per-model serialization and AbortSignal propagation', () => {
  it('deduplicates concurrent manual rebuild and RAG query into 4 batches and a single shard flush', async () => {
    const fileContents: Record<string, string> = {}
    for (let i = 0; i < 360; i++) {
      fileContents[`notes/doc-${i}.md`] = `Vault note content ${i}`
    }

    const app = createMockApp(fileContents)
    const store = new VectorStore(memoryAdapter())
    const manager = new VectorManager(app, store)

    let releaseFirstBatch!: () => void
    const firstBatchGate = new Promise<void>((resolve) => {
      releaseFirstBatch = resolve
    })
    let firstBatchStarted!: () => void
    const firstBatchStartedPromise = new Promise<void>((resolve) => {
      firstBatchStarted = resolve
    })

    let batchCalls = 0
    const getEmbeddingsMock = jest.fn(async (texts: string[]) => {
      batchCalls += 1
      if (batchCalls === 1) {
        firstBatchStarted()
        await firstBatchGate
      }
      return texts.map(() => [0.1, 0.2, 0.3])
    })

    const model = createModel({
      id: 'openai/text-embedding-3-small',
      getEmbeddings: getEmbeddingsMock,
    })

    const index = await store.getIndex(model)
    const flushSpy = jest.spyOn(index, 'flush')
    const clearSpy = jest.spyOn(index, 'clear')
    const deleteFilesSpy = jest.spyOn(index, 'deleteFiles')

    const rebuildProgress: number[] = []
    const queryProgress: number[] = []

    const rebuildPromise = manager.updateVaultIndex(
      model,
      {
        chunkSize: 1000,
        excludePatterns: [],
        includePatterns: [],
        reindexAll: true,
      },
      (p) => rebuildProgress.push(p.completedChunks),
    )

    await firstBatchStartedPromise

    // Start overlapping RAG chat query (incremental) on the same model while rebuild is active
    const queryPromise = manager.updateVaultIndex(
      model,
      {
        chunkSize: 1000,
        excludePatterns: [],
        includePatterns: [],
        reindexAll: false,
      },
      (p) => queryProgress.push(p.completedChunks),
    )

    releaseFirstBatch()

    const [rebuildResult, queryResult] = await Promise.all([
      rebuildPromise,
      queryPromise,
    ])

    expect(getEmbeddingsMock).toHaveBeenCalledTimes(4)
    expect(flushSpy).toHaveBeenCalledTimes(1)
    expect(clearSpy).not.toHaveBeenCalled()
    expect(deleteFilesSpy).not.toHaveBeenCalled()
    expect(rebuildResult).toEqual({ indexedFiles: 360, failedFiles: [] })
    expect(queryResult).toEqual({ indexedFiles: 360, failedFiles: [] })
    expect(rebuildProgress[rebuildProgress.length - 1]).toBe(360)
    expect(queryProgress[queryProgress.length - 1]).toBe(360)
  })

  it('deduplicates two overlapping incremental runs on 50 modified notes into 1 embedding batch', async () => {
    const fileContents: Record<string, string> = {}
    for (let i = 0; i < 50; i++) {
      fileContents[`notes/mod-${i}.md`] = `Modified note ${i}`
    }

    const app = createMockApp(fileContents)
    const store = new VectorStore(memoryAdapter())
    const manager = new VectorManager(app, store)

    let releaseBatch!: () => void
    const batchGate = new Promise<void>((resolve) => {
      releaseBatch = resolve
    })
    let batchStarted!: () => void
    const batchStartedPromise = new Promise<void>((resolve) => {
      batchStarted = resolve
    })

    const getEmbeddingsMock = jest.fn(async (texts: string[]) => {
      batchStarted()
      await batchGate
      return texts.map(() => [0.5, 0.5, 0.5])
    })

    const model = createModel({
      id: 'openai/incremental-model',
      getEmbeddings: getEmbeddingsMock,
    })

    const run1 = manager.updateVaultIndex(model, {
      chunkSize: 1000,
      excludePatterns: [],
      includePatterns: [],
      reindexAll: false,
    })

    await batchStartedPromise

    const run2 = manager.updateVaultIndex(model, {
      chunkSize: 1000,
      excludePatterns: [],
      includePatterns: [],
      reindexAll: false,
    })

    releaseBatch()

    const [res1, res2] = await Promise.all([run1, run2])
    expect(getEmbeddingsMock).toHaveBeenCalledTimes(1)
    expect(res1.indexedFiles).toBe(50)
    expect(res2.indexedFiles).toBe(50)
  })

  it('queues incompatible runs (reindexAll, clearAllVectors, wider scope) for the same model without overlapping execution', async () => {
    const app = createMockApp({
      'notes/a/1.md': 'Note A1',
      'notes/b/1.md': 'Note B1',
    })
    const store = new VectorStore(memoryAdapter())
    const manager = new VectorManager(app, store)

    const events: string[] = []
    let releaseFirst!: () => void
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve
    })
    let firstStarted!: () => void
    const firstStartedPromise = new Promise<void>((resolve) => {
      firstStarted = resolve
    })

    let callIndex = 0
    const getEmbeddingsMock = jest.fn(async (texts: string[]) => {
      const idx = ++callIndex
      events.push(`embed-start-${idx}`)
      if (idx === 1) {
        firstStarted()
        await firstGate
      }
      events.push(`embed-end-${idx}`)
      return texts.map(() => [1, 0, 0])
    })

    const model = createModel({
      id: 'openai/queue-model',
      getEmbeddings: getEmbeddingsMock,
    })

    const index = await store.getIndex(model)
    const origClear = index.clear.bind(index)
    jest.spyOn(index, 'clear').mockImplementation(() => {
      events.push('index-clear')
      origClear()
    })

    // 1. Narrow scoped incremental run
    const narrowRun = manager.updateVaultIndex(model, {
      chunkSize: 1000,
      excludePatterns: [],
      includePatterns: [],
      scope: { files: [], folders: ['notes/a'] },
    })

    await firstStartedPromise

    // 2. Wider scope (full vault) must queue behind narrowRun
    const widerRun = manager.updateVaultIndex(model, {
      chunkSize: 1000,
      excludePatterns: [],
      includePatterns: [],
    })

    // 3. reindexAll must queue behind widerRun
    const rebuildRun = manager.updateVaultIndex(model, {
      chunkSize: 1000,
      excludePatterns: [],
      includePatterns: [],
      reindexAll: true,
    })

    // 4. clearAllVectors must queue behind rebuildRun
    const clearRun = manager.clearAllVectors(model)

    expect(events).toEqual(['embed-start-1'])

    releaseFirst()

    await Promise.all([narrowRun, widerRun, rebuildRun, clearRun])

    // Every operation ran strictly sequentially
    expect(events).toEqual([
      'embed-start-1',
      'embed-end-1',
      'embed-start-2',
      'embed-end-2',
      'embed-start-3',
      'embed-end-3',
      'index-clear',
    ])
    expect(index.paths()).toEqual([])
  })

  it('does not block indexing for a different embeddingModel.id', async () => {
    const app = createMockApp({ 'notes/a.md': 'Note A' })
    const store = new VectorStore(memoryAdapter())
    const manager = new VectorManager(app, store)

    let releaseModelA!: () => void
    const modelAGate = new Promise<void>((resolve) => {
      releaseModelA = resolve
    })
    let modelAStarted!: () => void
    const modelAStartedPromise = new Promise<void>((resolve) => {
      modelAStarted = resolve
    })

    const modelA = createModel({
      id: 'openai/model-a',
      getEmbeddings: jest.fn(async (texts: string[]) => {
        modelAStarted()
        await modelAGate
        return texts.map(() => [1, 0, 0])
      }),
    })
    const modelB = createModel({
      id: 'openai/model-b',
      getEmbeddings: jest.fn(async (texts: string[]) =>
        texts.map(() => [0, 1, 0]),
      ),
    })

    const runA = manager.updateVaultIndex(modelA, {
      chunkSize: 1000,
      excludePatterns: [],
      includePatterns: [],
    })

    await modelAStartedPromise

    // modelB must complete while modelA is still blocked
    const resultB = await manager.updateVaultIndex(modelB, {
      chunkSize: 1000,
      excludePatterns: [],
      includePatterns: [],
    })
    expect(resultB.indexedFiles).toBe(1)

    releaseModelA()
    const resultA = await runA
    expect(resultA.indexedFiles).toBe(1)
  })

  it('stops dispatching subsequent batches and rate-limit retries on single-caller abort, and skips requestSave when no dirty shards exist', async () => {
    const fileContents: Record<string, string> = {}
    for (let i = 0; i < 500; i++) {
      fileContents[`notes/doc-${i}.md`] = `Note ${i}`
    }

    const app = createMockApp(fileContents)
    const store = new VectorStore(memoryAdapter())
    const manager = new VectorManager(app, store)

    const controller = new AbortController()
    let batchCount = 0
    const getEmbeddingsMock = jest.fn(async () => {
      batchCount += 1
      if (batchCount === 1) {
        controller.abort()
        throw new LLMRateLimitExceededException('429 rate limited')
      }
      return []
    })

    const model = createModel({
      id: 'openai/abort-single',
      getEmbeddings: getEmbeddingsMock,
    })

    const index = await store.getIndex(model)
    const flushSpy = jest.spyOn(index, 'flush')

    await expect(
      manager.updateVaultIndex(
        model,
        {
          chunkSize: 1000,
          excludePatterns: [],
          includePatterns: [],
        },
        undefined,
        controller.signal,
      ),
    ).rejects.toMatchObject({ name: 'AbortError' })

    // Batch 1 aborted before retry; no retries or post-abort batches dispatched
    expect(getEmbeddingsMock).toHaveBeenCalledTimes(1)
    // No files were committed and no shards were dirty -> skip requestSave
    expect(flushSpy).not.toHaveBeenCalled()
  })

  it('preserves already-committed files when aborted between batches', async () => {
    const fileContents: Record<string, string> = {}
    for (let i = 0; i < 500; i++) {
      fileContents[`notes/partial-${i}.md`] = `Partial note ${i}`
    }

    const app = createMockApp(fileContents)
    const store = new VectorStore(memoryAdapter())
    const manager = new VectorManager(app, store)

    const controller = new AbortController()
    let startedBatches = 0
    const getEmbeddingsMock = jest.fn(async (texts: string[]) => {
      const current = ++startedBatches
      if (current === 1) {
        return texts.map(() => [0.1, 0.2, 0.3])
      }
      // Keep batches 2 and 3 in flight while batch 1 commits
      return await new Promise<number[][]>(() => {})
    })

    const model = createModel({
      id: 'openai/partial-abort',
      getEmbeddings: getEmbeddingsMock,
    })

    const index = await store.getIndex(model)
    const flushSpy = jest.spyOn(index, 'flush')
    const origSetFile = index.setFile.bind(index)
    let committedFiles = 0
    jest.spyOn(index, 'setFile').mockImplementation((path, mtime, chunks) => {
      origSetFile(path, mtime, chunks)
      committedFiles += 1
      if (committedFiles === 100) {
        controller.abort()
      }
    })

    await expect(
      manager.updateVaultIndex(
        model,
        {
          chunkSize: 1000,
          excludePatterns: [],
          includePatterns: [],
        },
        undefined,
        controller.signal,
      ),
    ).rejects.toMatchObject({ name: 'AbortError' })

    // Wait for the aborted run's finally block to flush already-committed shards
    await new Promise((resolve) => setImmediate(resolve))

    // Only the initial MAX_CONCURRENT_BATCHES (3) started; batches 4 and 5 never start
    expect(getEmbeddingsMock).toHaveBeenCalledTimes(3)
    // Batch 1 committed 100 files before abort -> flush preserved them
    expect(index.paths()).toHaveLength(100)
    expect(flushSpy).toHaveBeenCalledTimes(1)
  })

  it('detaches only the aborted joined chat query while letting an active manual rebuild finish', async () => {
    const fileContents: Record<string, string> = {}
    for (let i = 0; i < 200; i++) {
      fileContents[`notes/shared-${i}.md`] = `Shared note ${i}`
    }

    const app = createMockApp(fileContents)
    const store = new VectorStore(memoryAdapter())
    const manager = new VectorManager(app, store)

    let releaseBatch!: () => void
    const batchGate = new Promise<void>((resolve) => {
      releaseBatch = resolve
    })
    let firstBatchStarted!: () => void
    const firstBatchStartedPromise = new Promise<void>((resolve) => {
      firstBatchStarted = resolve
    })

    let calls = 0
    const getEmbeddingsMock = jest.fn(async (texts: string[]) => {
      calls += 1
      if (calls === 1) {
        firstBatchStarted()
        await batchGate
      }
      return texts.map(() => [0.2, 0.3, 0.4])
    })

    const model = createModel({
      id: 'openai/shared-detach',
      getEmbeddings: getEmbeddingsMock,
    })

    const manualProgress: number[] = []
    const chatProgress: number[] = []
    const chatController = new AbortController()

    const manualRebuildPromise = manager.updateVaultIndex(
      model,
      {
        chunkSize: 1000,
        excludePatterns: [],
        includePatterns: [],
        reindexAll: true,
      },
      (p) => manualProgress.push(p.completedChunks),
    )

    await firstBatchStartedPromise

    const chatQueryPromise = manager.updateVaultIndex(
      model,
      {
        chunkSize: 1000,
        excludePatterns: [],
        includePatterns: [],
        reindexAll: false,
      },
      (p) => chatProgress.push(p.completedChunks),
      chatController.signal,
    )

    // Abort only the joined chat query
    chatController.abort()
    await expect(chatQueryPromise).rejects.toMatchObject({ name: 'AbortError' })

    const chatProgressCountAtAbort = chatProgress.length

    // Release the rebuild and verify it completes normally
    releaseBatch()
    const rebuildResult = await manualRebuildPromise

    expect(rebuildResult).toEqual({ indexedFiles: 200, failedFiles: [] })
    expect(getEmbeddingsMock).toHaveBeenCalledTimes(2)
    expect(manualProgress[manualProgress.length - 1]).toBe(200)
    // Detached chat query must not receive progress updates after abort
    expect(chatProgress.length).toBe(chatProgressCountAtAbort)
  })

  it('aborts the underlying run only when all shared callers abort', async () => {
    const fileContents: Record<string, string> = {}
    for (let i = 0; i < 400; i++) {
      fileContents[`notes/multi-${i}.md`] = `Multi note ${i}`
    }

    const app = createMockApp(fileContents)
    const store = new VectorStore(memoryAdapter())
    const manager = new VectorManager(app, store)

    let releaseFirstBatch!: () => void
    const firstBatchGate = new Promise<void>((resolve) => {
      releaseFirstBatch = resolve
    })
    let firstBatchStarted!: () => void
    const firstBatchStartedPromise = new Promise<void>((resolve) => {
      firstBatchStarted = resolve
    })

    let calls = 0
    const getEmbeddingsMock = jest.fn(async (texts: string[]) => {
      calls += 1
      if (calls === 1) {
        firstBatchStarted()
        await firstBatchGate
      }
      return texts.map(() => [0.1, 0.2, 0.3])
    })

    const model = createModel({
      id: 'openai/multi-abort',
      getEmbeddings: getEmbeddingsMock,
    })

    const controller1 = new AbortController()
    const controller2 = new AbortController()

    const run1 = manager.updateVaultIndex(
      model,
      { chunkSize: 1000, excludePatterns: [], includePatterns: [] },
      undefined,
      controller1.signal,
    )

    await firstBatchStartedPromise

    const run2 = manager.updateVaultIndex(
      model,
      { chunkSize: 1000, excludePatterns: [], includePatterns: [] },
      undefined,
      controller2.signal,
    )

    controller1.abort()
    await expect(run1).rejects.toMatchObject({ name: 'AbortError' })

    // Now abort the last remaining caller -> underlying run aborts immediately
    controller2.abort()
    await expect(run2).rejects.toMatchObject({ name: 'AbortError' })

    releaseFirstBatch()
    await Promise.resolve()

    // No 4th batch dispatched after all callers aborted
    expect(getEmbeddingsMock.mock.calls.length).toBeLessThan(4)
  })

  it('aborts active indexing runs, rate-limit retries, and queued callers immediately on cleanup()', async () => {
    const fileContents: Record<string, string> = {}
    for (let i = 0; i < 400; i++) {
      fileContents[`notes/unload-${i}.md`] = `Unload note ${i}`
    }

    const app = createMockApp(fileContents)
    const store = new VectorStore(memoryAdapter())
    const manager = new VectorManager(app, store)

    let firstBatchStarted!: () => void
    const firstBatchStartedPromise = new Promise<void>((resolve) => {
      firstBatchStarted = resolve
    })

    const getEmbeddingsMock = jest.fn(async () => {
      firstBatchStarted()
      // Never resolves on its own (simulates in-flight request or retry wait)
      return await new Promise<number[][]>(() => {})
    })

    const model = createModel({
      id: 'openai/unload-model',
      getEmbeddings: getEmbeddingsMock,
    })

    const activeRun = manager.updateVaultIndex(model, {
      chunkSize: 1000,
      excludePatterns: [],
      includePatterns: [],
    })

    await firstBatchStartedPromise

    const queuedRebuild = manager.updateVaultIndex(model, {
      chunkSize: 1000,
      excludePatterns: [],
      includePatterns: [],
      reindexAll: true,
    })

    manager.cleanup()

    await expect(activeRun).rejects.toMatchObject({ name: 'AbortError' })
    await expect(queuedRebuild).rejects.toMatchObject({ name: 'AbortError' })
    // Subsequent calls after cleanup reject immediately
    await expect(
      manager.updateVaultIndex(model, {
        chunkSize: 1000,
        excludePatterns: [],
        includePatterns: [],
      }),
    ).rejects.toMatchObject({ name: 'AbortError' })
  })

  it('preserves the entire previous index in memory and on disk when reindexAll is aborted before any file completes', async () => {
    const fileContents: Record<string, string> = {}
    for (let i = 0; i < 200; i++) {
      fileContents[`notes/existing-${i}.md`] = `Existing note ${i}`
    }

    const app = createMockApp(fileContents)
    const store = new VectorStore(memoryAdapter())
    const manager = new VectorManager(app, store)

    const initialModel = createModel({
      id: 'openai/rebuild-abort-early',
      getEmbeddings: jest.fn(async (texts: string[]) =>
        texts.map(() => [1, 0, 0]),
      ),
    })

    // Seed initial searchable index on memory and disk
    await manager.updateVaultIndex(initialModel, {
      chunkSize: 1000,
      excludePatterns: [],
      includePatterns: [],
    })

    const index = await store.getIndex(initialModel)
    expect(index.paths()).toHaveLength(200)

    const flushSpy = jest.spyOn(index, 'flush')
    const controller = new AbortController()
    const rebuildModel = createModel({
      id: 'openai/rebuild-abort-early',
      getEmbeddings: jest.fn(async () => {
        controller.abort()
        return await new Promise<number[][]>(() => {})
      }),
    })

    await expect(
      manager.updateVaultIndex(
        rebuildModel,
        {
          chunkSize: 1000,
          excludePatterns: [],
          includePatterns: [],
          reindexAll: true,
        },
        undefined,
        controller.signal,
      ),
    ).rejects.toMatchObject({ name: 'AbortError' })

    // No shards flushed and all 200 previously indexed notes remain searchable
    expect(flushSpy).not.toHaveBeenCalled()
    expect(index.paths()).toHaveLength(200)
    const diskIndex = await store.readFromDisk(rebuildModel)
    expect(diskIndex.paths()).toHaveLength(200)
    const searchResults = diskIndex.search([1, 0, 0], {
      minSimilarity: 0.9,
      limit: 5,
    })
    expect(searchResults).toHaveLength(5)
  })

  it('preserves unreplaced notes and saves only completed replacements when reindexAll is aborted mid-rebuild', async () => {
    const fileContents: Record<string, string> = {}
    for (let i = 0; i < 300; i++) {
      fileContents[`notes/rebuild-${i}.md`] = `Rebuild note ${i}`
    }

    const app = createMockApp(fileContents)
    const store = new VectorStore(memoryAdapter())
    const manager = new VectorManager(app, store)

    const initialModel = createModel({
      id: 'openai/rebuild-abort-mid',
      getEmbeddings: jest.fn(async (texts: string[]) =>
        texts.map(() => [1, 0, 0]),
      ),
    })

    // Seed all 300 notes with old embedding [1, 0, 0]
    await manager.updateVaultIndex(initialModel, {
      chunkSize: 1000,
      excludePatterns: [],
      includePatterns: [],
    })

    const index = await store.getIndex(initialModel)
    expect(index.paths()).toHaveLength(300)

    const controller = new AbortController()
    let startedBatches = 0
    const rebuildModel = createModel({
      id: 'openai/rebuild-abort-mid',
      getEmbeddings: jest.fn(async (texts: string[]) => {
        const current = ++startedBatches
        if (current === 1) {
          // Batch 1 replaces 100 notes with new embedding [0, 1, 0]
          return texts.map(() => [0, 1, 0])
        }
        return await new Promise<number[][]>(() => {})
      }),
    })

    const origSetFile = index.setFile.bind(index)
    let replacedCount = 0
    jest.spyOn(index, 'setFile').mockImplementation((path, mtime, chunks) => {
      origSetFile(path, mtime, chunks)
      replacedCount += 1
      if (replacedCount === 100) {
        controller.abort()
      }
    })

    await expect(
      manager.updateVaultIndex(
        rebuildModel,
        {
          chunkSize: 1000,
          excludePatterns: [],
          includePatterns: [],
          reindexAll: true,
        },
        undefined,
        controller.signal,
      ),
    ).rejects.toMatchObject({ name: 'AbortError' })

    // Wait for finally flush to settle
    await new Promise((resolve) => setImmediate(resolve))

    // All 300 notes must still exist in memory AND on disk (zero missing notes)
    expect(index.paths()).toHaveLength(300)
    const diskIndex = await store.readFromDisk(rebuildModel)
    expect(diskIndex.paths()).toHaveLength(300)

    // The 100 completed replacements have new embedding [0, 1, 0]
    const newMatches = diskIndex.search([0, 1, 0], {
      minSimilarity: 0.9,
      limit: 300,
    })
    expect(newMatches).toHaveLength(100)

    // The 200 unreplaced notes keep their previous embedding [1, 0, 0]
    const oldMatches = diskIndex.search([1, 0, 0], {
      minSimilarity: 0.9,
      limit: 300,
    })
    expect(oldMatches).toHaveLength(200)
  })

  it('preserves previous vectors for modified notes when an incremental update is aborted mid-run', async () => {
    const fileContents: Record<string, string> = {}
    const files: TFile[] = []
    for (let i = 0; i < 200; i++) {
      const path = `notes/inc-${i}.md`
      fileContents[path] = `Original note ${i}`
      files.push({ path, stat: { mtime: 1000 } } as unknown as TFile)
    }
    const fileMap = new Map(files.map((file) => [file.path, file]))
    const app = {
      vault: {
        getMarkdownFiles: () => files,
        getAbstractFileByPath: (path: string) => fileMap.get(path) ?? null,
        cachedRead: async (file: TFile) => fileContents[file.path] ?? '',
      },
    } as unknown as App

    const store = new VectorStore(memoryAdapter())
    const manager = new VectorManager(app, store)

    const initialModel = createModel({
      id: 'openai/inc-abort-preserve',
      getEmbeddings: jest.fn(async (texts: string[]) =>
        texts.map(() => [1, 0, 0]),
      ),
    })

    await manager.updateVaultIndex(initialModel, {
      chunkSize: 1000,
      excludePatterns: [],
      includePatterns: [],
    })

    // Modify all 200 notes
    for (const file of files) {
      file.stat.mtime = 2000
      fileContents[file.path] = `Updated ${file.path}`
    }

    const index = await store.getIndex(initialModel)
    const controller = new AbortController()
    let startedBatches = 0
    const updateModel = createModel({
      id: 'openai/inc-abort-preserve',
      getEmbeddings: jest.fn(async (texts: string[]) => {
        const current = ++startedBatches
        if (current === 1) {
          return texts.map(() => [0, 1, 0])
        }
        return await new Promise<number[][]>(() => {})
      }),
    })

    const origSetFile = index.setFile.bind(index)
    let replacedCount = 0
    jest.spyOn(index, 'setFile').mockImplementation((path, mtime, chunks) => {
      origSetFile(path, mtime, chunks)
      replacedCount += 1
      if (replacedCount === 100) {
        controller.abort()
      }
    })

    await expect(
      manager.updateVaultIndex(
        updateModel,
        {
          chunkSize: 1000,
          excludePatterns: [],
          includePatterns: [],
          reindexAll: false,
        },
        undefined,
        controller.signal,
      ),
    ).rejects.toMatchObject({ name: 'AbortError' })

    await new Promise((resolve) => setImmediate(resolve))

    // All 200 notes remain searchable on disk: 100 updated, 100 preserved at old mtime
    const diskIndex = await store.readFromDisk(updateModel)
    expect(diskIndex.paths()).toHaveLength(200)
    expect(
      diskIndex.search([0, 1, 0], { minSimilarity: 0.9, limit: 200 }),
    ).toHaveLength(100)
    expect(
      diskIndex.search([1, 0, 0], { minSimilarity: 0.9, limit: 200 }),
    ).toHaveLength(100)
  })

  it('removes stale and newly-empty files only after reindexAll completes without abort', async () => {
    const fileContents: Record<string, string> = {
      'notes/keep.md': 'Keep note',
      'notes/deleted.md': 'Will be deleted',
      'notes/emptied.md': 'Will become empty',
    }
    let files: TFile[] = Object.keys(fileContents).map(
      (path, idx) =>
        ({
          path,
          stat: { mtime: 1000 + idx },
        }) as unknown as TFile,
    )
    const app = {
      vault: {
        getMarkdownFiles: () => files,
        getAbstractFileByPath: (path: string) =>
          files.find((f) => f.path === path) ?? null,
        cachedRead: async (file: TFile) => fileContents[file.path] ?? '',
      },
    } as unknown as App

    const store = new VectorStore(memoryAdapter())
    const manager = new VectorManager(app, store)
    const model = createModel({
      id: 'openai/rebuild-stale-cleanup',
      getEmbeddings: jest.fn(async (texts: string[]) =>
        texts.map(() => [0.5, 0.5, 0.5]),
      ),
    })

    await manager.updateVaultIndex(model, {
      chunkSize: 1000,
      excludePatterns: [],
      includePatterns: [],
    })

    // Delete one note and empty another
    files = files.filter((f) => f.path !== 'notes/deleted.md')
    fileContents['notes/emptied.md'] = ''

    await manager.updateVaultIndex(model, {
      chunkSize: 1000,
      excludePatterns: [],
      includePatterns: [],
      reindexAll: true,
    })

    const diskIndex = await store.readFromDisk(model)
    expect(diskIndex.paths()).toEqual(['notes/keep.md'])
  })
})
