import { App, TFile } from 'obsidian'

import { IndexProgress } from '../../../components/chat-view/QueryProgress'
import { getIndexProgressPercent } from '../../../components/settings/modals/embeddingDbProgress'
import {
  LLMAPIKeyInvalidException,
  LLMAPIKeyNotSetException,
  LLMBaseUrlNotSetException,
  LLMRateLimitExceededException,
} from '../../../core/llm/exception'
import { RAGException, RAGSetupException } from '../../../core/rag/ragErrors'
import { EmbeddingModelClient } from '../../../types/embedding'

import { MarkdownTextSplitter } from './markdownTextSplitter'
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

describe('VectorManager bounded file-window streaming and periodic checkpoints', () => {
  it('bounds peak concurrent cachedRead calls on a 250-file fixture for both incremental and reindexAll runs', async () => {
    const fileContents: Record<string, string> = {}
    const files: TFile[] = []
    for (let i = 0; i < 250; i++) {
      const path = `notes/doc-${String(i).padStart(3, '0')}.md`
      const content = `Document ${i} body text for bounded concurrency check.`
      fileContents[path] = content
      files.push({
        path,
        stat: { mtime: 2000 + i, size: content.length },
      } as unknown as TFile)
    }
    const fileMap = new Map(files.map((file) => [file.path, file]))

    let activeReads = 0
    let peakConcurrentReads = 0
    let totalReads = 0
    const cachedRead = jest.fn(async (file: TFile) => {
      activeReads += 1
      totalReads += 1
      peakConcurrentReads = Math.max(peakConcurrentReads, activeReads)
      await new Promise((resolve) => setTimeout(resolve, 1))
      activeReads -= 1
      return fileContents[file.path] ?? ''
    })

    const app = {
      vault: {
        getMarkdownFiles: () => files,
        getAbstractFileByPath: (path: string) => fileMap.get(path) ?? null,
        cachedRead,
      },
    } as unknown as App

    const store = new VectorStore(memoryAdapter())
    const manager = new VectorManager(app, store)
    const model = createModel({
      getEmbeddings: async (texts) => texts.map(() => [0.5, 0.5, 0.5]),
    })

    // First-time incremental run with stat.size > 0 skips redundant pre-reads in getFilesToIndex
    const incrementalResult = await manager.updateVaultIndex(model, {
      chunkSize: 1000,
      excludePatterns: [],
      includePatterns: [],
      fileWindowSize: 50,
      fileReadConcurrency: 8,
    })

    expect(incrementalResult.indexedFiles).toBe(250)
    expect(peakConcurrentReads).toBeLessThanOrEqual(8)
    expect(peakConcurrentReads).toBeGreaterThan(1)
    // Each file read once during window reading (no redundant pre-read in getFilesToIndex)
    expect(totalReads).toBe(250)

    // Full reindexAll run also stays within concurrency limit
    peakConcurrentReads = 0
    totalReads = 0
    const reindexResult = await manager.updateVaultIndex(model, {
      chunkSize: 1000,
      excludePatterns: [],
      includePatterns: [],
      reindexAll: true,
      fileWindowSize: 50,
      fileReadConcurrency: 6,
    })

    expect(reindexResult.indexedFiles).toBe(250)
    expect(peakConcurrentReads).toBeLessThanOrEqual(6)
    expect(totalReads).toBe(250)
  })

  it('emits updateProgress before all files are read and never produces NaN in EmbeddingDbManageModal', async () => {
    const fileContents: Record<string, string> = {}
    for (let i = 0; i < 120; i++) {
      fileContents[`notes/doc-${i}.md`] = `Note number ${i} content`
    }

    let readsCompleted = 0
    const files = Object.keys(fileContents).map(
      (path, idx) =>
        ({
          path,
          stat: { mtime: 1000 + idx, size: fileContents[path].length },
        }) as unknown as TFile,
    )
    const fileMap = new Map(files.map((file) => [file.path, file]))
    const app = {
      vault: {
        getMarkdownFiles: () => files,
        getAbstractFileByPath: (path: string) => fileMap.get(path) ?? null,
        cachedRead: async (file: TFile) => {
          readsCompleted += 1
          return fileContents[file.path] ?? ''
        },
      },
    } as unknown as App

    const store = new VectorStore(memoryAdapter())
    const manager = new VectorManager(app, store)
    const model = createModel({
      getEmbeddings: async (texts) => texts.map(() => [0.2, 0.3, 0.4]),
    })

    const progressEvents: {
      progress: IndexProgress
      readsAtEvent: number
      modalPercent: number
    }[] = []

    await manager.updateVaultIndex(
      model,
      {
        chunkSize: 1000,
        excludePatterns: [],
        includePatterns: [],
        reindexAll: true,
        fileWindowSize: 25,
      },
      (progress) => {
        progressEvents.push({
          progress,
          readsAtEvent: readsCompleted,
          modalPercent: getIndexProgressPercent(progress),
        })
      },
    )

    expect(progressEvents.length).toBeGreaterThan(2)
    // First progress callback fires immediately before any file is read
    expect(progressEvents[0].readsAtEvent).toBe(0)
    expect(progressEvents[0].progress).toEqual({
      completedChunks: 0,
      totalChunks: 0,
      totalFiles: 120,
    })
    // Window progress callbacks fire before all 120 files are read
    expect(
      progressEvents.some(
        (e) =>
          e.readsAtEvent > 0 &&
          e.readsAtEvent < 120 &&
          e.progress.totalChunks > 0,
      ),
    ).toBe(true)
    // EmbeddingDbManageModal percentage calculation never produces NaN
    for (const event of progressEvents) {
      expect(Number.isNaN(event.modalPercent)).toBe(false)
      expect(event.modalPercent).toBeGreaterThanOrEqual(0)
      expect(event.modalPercent).toBeLessThanOrEqual(100)
    }
    expect(progressEvents[progressEvents.length - 1].modalPercent).toBe(100)
  })

  it('preserves exact chunk contents, line metadata, and top-10 search results with null bytes, empty files, and partial failures', async () => {
    const fileContents: Record<string, string> = {
      'notes/empty.md': '',
      'notes/null-only.md': '\x00\x00\x00',
      'notes/partial-fail.md':
        '# Failing Doc\n\nParagraph one.\n\n' +
        'FAIL_TRIGGER '.repeat(40) +
        '\n\nParagraph two.',
    }
    for (let i = 0; i < 20; i++) {
      const hasNull = i % 3 === 0 ? '\x00' : ''
      fileContents[`notes/multi-${String(i).padStart(2, '0')}.md`] =
        `# Heading ${i}\n\nLine 3 intro ${hasNull}alpha-${i}.\n\n` +
        `## Section A\n\n${`Detailed body text for note ${i}. `.repeat(12)}\n\n` +
        `## Section B\n\n${`Closing summary for note ${i} topic-${i % 5}. `.repeat(12)}`
    }

    const deterministicVec = (text: string): number[] => {
      let h1 = 1
      let h2 = 2
      let h3 = 3
      for (let i = 0; i < text.length; i++) {
        const c = text.charCodeAt(i)
        h1 = (h1 * 31 + c) % 997
        h2 = (h2 * 37 + c) % 991
        h3 = (h3 * 41 + c) % 983
      }
      const norm = Math.hypot(h1, h2, h3) || 1
      return [h1 / norm, h2 / norm, h3 / norm]
    }

    const app = createMockApp(fileContents)
    const store = new VectorStore(memoryAdapter())
    const manager = new VectorManager(app, store)
    const model = createModel({
      getEmbeddings: async (texts) => {
        if (texts.some((t) => t.includes('FAIL_TRIGGER'))) {
          throw new Error('batch rejected')
        }
        return texts.map(deterministicVec)
      },
      getEmbedding: async (text) => {
        if (text.includes('FAIL_TRIGGER')) {
          throw new Error('bad chunk payload')
        }
        return deterministicVec(text)
      },
    })

    const result = await manager.updateVaultIndex(model, {
      chunkSize: 300,
      excludePatterns: [],
      includePatterns: [],
      reindexAll: true,
      fileWindowSize: 5,
    })

    expect(result.indexedFiles).toBe(20)
    expect(result.failedFiles).toHaveLength(1)
    expect(result.failedFiles[0].path).toBe('notes/partial-fail.md')

    // Build baseline reference directly with MarkdownTextSplitter
    const baselineStore = new VectorStore(memoryAdapter())
    const baselineIndex = await baselineStore.getIndex(model)
    const splitter = new MarkdownTextSplitter({ chunkSize: 300 })
    const allPaths = Object.keys(fileContents)
    for (let idx = 0; idx < allPaths.length; idx++) {
      const path = allPaths[idx]
      if (path === 'notes/partial-fail.md') continue
      // eslint-disable-next-line no-control-regex
      const sanitized = fileContents[path].replace(/\x00/g, '')
      const chunks = splitter.splitWithLines(sanitized)
      if (chunks.length === 0) continue
      baselineIndex.setFile(
        path,
        1000 + idx,
        chunks.map((c) => ({
          content: c.content,
          metadata: { startLine: c.startLine, endLine: c.endLine },
          embedding: deterministicVec(c.content),
        })),
      )
    }

    const actualIndex = await store.getIndex(model)
    expect(actualIndex.paths().sort()).toEqual(baselineIndex.paths().sort())
    expect(actualIndex.chunkCount).toBe(baselineIndex.chunkCount)
    expect(actualIndex.getMtime('notes/empty.md')).toBeUndefined()
    expect(actualIndex.getMtime('notes/null-only.md')).toBeUndefined()
    expect(actualIndex.getMtime('notes/partial-fail.md')).toBeUndefined()

    const query = deterministicVec('Closing summary topic-2')
    const actualTop10 = actualIndex.search(query, {
      minSimilarity: -1,
      limit: 10,
    })
    const baselineTop10 = baselineIndex.search(query, {
      minSimilarity: -1,
      limit: 10,
    })

    expect(
      actualTop10.map((r) => ({
        path: r.path,
        content: r.content,
        metadata: r.metadata,
      })),
    ).toEqual(
      baselineTop10.map((r) => ({
        path: r.path,
        content: r.content,
        metadata: r.metadata,
      })),
    )
  })

  it('checkpoints dirty shards mid-run and skips already-checkpointed files after an interruption', async () => {
    const fileContents: Record<string, string> = {}
    const files: TFile[] = []
    for (let i = 0; i < 650; i++) {
      const path = `notes/doc-${String(i).padStart(4, '0')}.md`
      const content = `Checkpointed note content ${i}`
      fileContents[path] = content
      files.push({
        path,
        stat: { mtime: 5000 + i, size: content.length },
      } as unknown as TFile)
    }
    const fileMap = new Map(files.map((file) => [file.path, file]))
    const app = {
      vault: {
        getMarkdownFiles: () => files,
        getAbstractFileByPath: (path: string) => fileMap.get(path) ?? null,
        cachedRead: async (file: TFile) => fileContents[file.path] ?? '',
      },
    } as unknown as App

    const baseAdapter = memoryAdapter()
    let checkpointFlushesObserved = 0
    let embeddingBatches = 0
    const adapter: VectorStorageAdapter = {
      ...baseAdapter,
      writeBinary: async (path, data) => {
        return baseAdapter.writeBinary(path, data)
      },
    }
    const store1 = new VectorStore(adapter)
    const manager1 = new VectorManager(app, store1)

    const index1 = await store1.getIndex({
      id: 'openai/text-embedding-3-small',
      dimension: 3,
    })
    const origFlush = index1.flush.bind(index1) as () => Promise<void>
    const flushSpy = jest
      .spyOn(index1, 'flush')
      .mockImplementation(async () => {
        checkpointFlushesObserved += 1
        await origFlush()
      })

    // Simulate interruption after 300 files (checkpoint fires at 300 files),
    // then fail fatally on batch 4 (files 300-399) while simulating a crash
    // where finally save does not even need to save the first 300 files because
    // they were already checkpointed mid-run.
    const interruptingModel = createModel({
      getEmbeddings: async (texts) => {
        embeddingBatches += 1
        if (embeddingBatches === 4) {
          throw new LLMAPIKeyInvalidException('Simulated mid-run interruption')
        }
        return texts.map(() => [0.3, 0.4, 0.5])
      },
    })

    await expect(
      manager1.updateVaultIndex(interruptingModel, {
        chunkSize: 1000,
        excludePatterns: [],
        includePatterns: [],
        reindexAll: true,
        fileWindowSize: 50,
        checkpointFileInterval: 300,
      }),
    ).rejects.toThrow(LLMAPIKeyInvalidException)

    flushSpy.mockRestore()
    // At least one mid-run checkpoint flush plus the final flush in finally
    expect(checkpointFlushesObserved).toBeGreaterThanOrEqual(2)

    // Reload from disk in a fresh VectorStore (simulating app restart after crash)
    const reloadedStore = new VectorStore(adapter)
    const reloadedIndex = await reloadedStore.getIndex(interruptingModel)
    const persistedCount = reloadedIndex.paths().length
    expect(persistedCount).toBeGreaterThanOrEqual(300)
    expect(persistedCount).toBeLessThan(650)

    // Resume with a non-reindexAll incremental update: must skip persisted files
    const resumedEmbeddedTexts: string[] = []
    const resumedModel = createModel({
      getEmbeddings: async (texts) => {
        resumedEmbeddedTexts.push(...texts)
        return texts.map(() => [0.3, 0.4, 0.5])
      },
    })
    const manager2 = new VectorManager(app, reloadedStore)
    const resumeResult = await manager2.updateVaultIndex(resumedModel, {
      chunkSize: 1000,
      excludePatterns: [],
      includePatterns: [],
      reindexAll: false,
      fileWindowSize: 50,
      checkpointFileInterval: 300,
    })

    expect(resumeResult.indexedFiles).toBe(650 - persistedCount)
    expect(resumedEmbeddedTexts.length).toBe(650 - persistedCount)

    const finalIndex = await new VectorStore(adapter).getIndex(resumedModel)
    expect(finalIndex.paths()).toHaveLength(650)
  })

  it('flushes previously completed files in finally when a later full-batch failure throws RAGException', async () => {
    const fileContents: Record<string, string> = {}
    for (let i = 0; i < 400; i++) {
      fileContents[`notes/doc-${i}.md`] = `Batch failure test note ${i}`
    }

    const app = createMockApp(fileContents)
    const adapter = memoryAdapter()
    const store = new VectorStore(adapter)
    const manager = new VectorManager(app, store)

    let batchCalls = 0
    const model = createModel({
      getEmbeddings: async (texts) => {
        batchCalls += 1
        if (batchCalls > 3) {
          throw new LLMRateLimitExceededException('Rate limit on later window')
        }
        return texts.map(() => [0.1, 0.2, 0.3])
      },
    })

    await expect(
      manager.updateVaultIndex(model, {
        chunkSize: 1000,
        excludePatterns: [],
        includePatterns: [],
        reindexAll: true,
        fileWindowSize: 50,
        checkpointFileInterval: 1000,
      }),
    ).rejects.toThrow(RAGException)

    // The first 300 files completed before batch 4 failed must be persisted by finally
    const reloaded = await new VectorStore(adapter).getIndex(model)
    expect(reloaded.paths()).toHaveLength(300)
  })

  it('preserves previous vectors of untouched notes on disk after a mid-run checkpoint crash during incremental updates', async () => {
    const fileContents: Record<string, string> = {}
    const files: TFile[] = []
    for (let i = 0; i < 650; i++) {
      const path = `notes/doc-${String(i).padStart(4, '0')}.md`
      const content = `Version 1 note content ${i}`
      fileContents[path] = content
      files.push({
        path,
        stat: { mtime: 1000 + i, size: content.length },
      } as unknown as TFile)
    }
    const fileMap = new Map(files.map((file) => [file.path, file]))
    const app = {
      vault: {
        getMarkdownFiles: () => files,
        getAbstractFileByPath: (path: string) => fileMap.get(path) ?? null,
        cachedRead: async (file: TFile) => fileContents[file.path] ?? '',
      },
    } as unknown as App

    const baseAdapter = memoryAdapter()
    let blockDiskWrites = false
    const crashableAdapter: VectorStorageAdapter = {
      ...baseAdapter,
      writeBinary: async (path, data) => {
        if (blockDiskWrites) {
          throw new Error('Process terminated')
        }
        return baseAdapter.writeBinary(path, data)
      },
      remove: async (path) => {
        if (blockDiskWrites) {
          throw new Error('Process terminated')
        }
        return baseAdapter.remove(path)
      },
    }

    const v1Model = createModel({
      getEmbeddings: async (texts) => texts.map(() => [1, 0, 0]),
    })
    const initialStore = new VectorStore(crashableAdapter)
    const initialManager = new VectorManager(app, initialStore)
    await initialManager.updateVaultIndex(v1Model, {
      chunkSize: 1000,
      excludePatterns: [],
      includePatterns: [],
      fileWindowSize: 50,
    })

    // Modify every note (mtime bumped)
    for (let i = 0; i < 650; i++) {
      const path = files[i].path
      const content = `Version 2 note content ${i}`
      fileContents[path] = content
      files[i].stat.mtime = 5000 + i
      files[i].stat.size = content.length
    }

    // Crash after checkpoint (300 files) and block finally writes to simulate hard kill
    let batchCalls = 0
    const crashingV2Model = createModel({
      getEmbeddings: async (texts) => {
        batchCalls += 1
        if (batchCalls === 4) {
          blockDiskWrites = true
          throw new LLMAPIKeyInvalidException('Simulated hard crash')
        }
        return texts.map(() => [0, 1, 0])
      },
    })

    await expect(
      initialManager.updateVaultIndex(crashingV2Model, {
        chunkSize: 1000,
        excludePatterns: [],
        includePatterns: [],
        reindexAll: false,
        fileWindowSize: 50,
        checkpointFileInterval: 300,
      }),
    ).rejects.toThrow(LLMAPIKeyInvalidException)

    // Reload from disk in a fresh store (simulating restart after hard kill)
    blockDiskWrites = false
    const reloadedStore = new VectorStore(crashableAdapter)
    const reloadedIndex = await reloadedStore.getIndex(v1Model)

    // All 650 notes must remain on disk: 300 replaced with v2, 350 preserving v1
    expect(reloadedIndex.paths()).toHaveLength(650)
    for (let i = 0; i < 300; i++) {
      expect(reloadedIndex.getMtime(files[i].path)).toBe(5000 + i)
    }
    for (let i = 300; i < 650; i++) {
      expect(reloadedIndex.getMtime(files[i].path)).toBe(1000 + i)
    }
    const v1Search = reloadedIndex.search([1, 0, 0], {
      minSimilarity: 0.9,
      limit: 5,
      scope: { files: ['notes/doc-0649.md'], folders: [] },
    })
    expect(v1Search).toHaveLength(1)
    expect(v1Search[0].content).toBe('Version 1 note content 649')

    // Resuming incremental update must skip the 300 already-replaced notes and update only the remaining 350
    const resumedEmbeddedTexts: string[] = []
    const resumedV2Model = createModel({
      getEmbeddings: async (texts) => {
        resumedEmbeddedTexts.push(...texts)
        return texts.map(() => [0, 1, 0])
      },
    })
    const resumedManager = new VectorManager(app, reloadedStore)
    const resumeResult = await resumedManager.updateVaultIndex(resumedV2Model, {
      chunkSize: 1000,
      excludePatterns: [],
      includePatterns: [],
      reindexAll: false,
      fileWindowSize: 50,
      checkpointFileInterval: 300,
    })

    expect(resumeResult.indexedFiles).toBe(350)
    expect(resumedEmbeddedTexts).toHaveLength(350)

    const finalIndex = await new VectorStore(crashableAdapter).getIndex(
      resumedV2Model,
    )
    expect(finalIndex.paths()).toHaveLength(650)
    expect(finalIndex.getMtime('notes/doc-0649.md')).toBe(5649)
  })

  it('preserves previous vectors of untouched notes on disk after a mid-run checkpoint crash during reindexAll while removing stale notes', async () => {
    const fileContents: Record<string, string> = {
      'notes/deleted.md': 'Soon to be deleted',
    }
    const files: TFile[] = [
      {
        path: 'notes/deleted.md',
        stat: { mtime: 900, size: 18 },
      } as unknown as TFile,
    ]
    for (let i = 0; i < 650; i++) {
      const path = `notes/doc-${String(i).padStart(4, '0')}.md`
      const content = `Old reindex content ${i}`
      fileContents[path] = content
      files.push({
        path,
        stat: { mtime: 1000 + i, size: content.length },
      } as unknown as TFile)
    }
    const activeFiles = [...files]
    const fileMap = new Map(activeFiles.map((file) => [file.path, file]))
    const app = {
      vault: {
        getMarkdownFiles: () => activeFiles,
        getAbstractFileByPath: (path: string) => fileMap.get(path) ?? null,
        cachedRead: async (file: TFile) => fileContents[file.path] ?? '',
      },
    } as unknown as App

    const baseAdapter = memoryAdapter()
    let blockDiskWrites = false
    const crashableAdapter: VectorStorageAdapter = {
      ...baseAdapter,
      writeBinary: async (path, data) => {
        if (blockDiskWrites) {
          throw new Error('Process terminated')
        }
        return baseAdapter.writeBinary(path, data)
      },
      remove: async (path) => {
        if (blockDiskWrites) {
          throw new Error('Process terminated')
        }
        return baseAdapter.remove(path)
      },
    }

    const v1Model = createModel({
      getEmbeddings: async (texts) => texts.map(() => [1, 0, 0]),
    })
    const store = new VectorStore(crashableAdapter)
    const manager = new VectorManager(app, store)
    await manager.updateVaultIndex(v1Model, {
      chunkSize: 1000,
      excludePatterns: [],
      includePatterns: [],
      fileWindowSize: 50,
    })

    // Remove notes/deleted.md from vault and update remaining notes' content
    activeFiles.shift()
    fileMap.delete('notes/deleted.md')
    for (let i = 0; i < 650; i++) {
      const path = activeFiles[i].path
      const content = `New reindex content ${i}`
      fileContents[path] = content
      activeFiles[i].stat.size = content.length
    }

    let batchCalls = 0
    const crashingV2Model = createModel({
      getEmbeddings: async (texts) => {
        batchCalls += 1
        if (batchCalls === 4) {
          blockDiskWrites = true
          throw new LLMAPIKeyInvalidException('Simulated hard crash')
        }
        return texts.map(() => [0, 1, 0])
      },
    })

    await expect(
      manager.updateVaultIndex(crashingV2Model, {
        chunkSize: 1000,
        excludePatterns: [],
        includePatterns: [],
        reindexAll: true,
        fileWindowSize: 50,
        checkpointFileInterval: 300,
      }),
    ).rejects.toThrow(LLMAPIKeyInvalidException)

    blockDiskWrites = false
    const reloadedIndex = await new VectorStore(crashableAdapter).getIndex(
      v1Model,
    )

    // Deleted note is removed; all 650 existing notes remain searchable on disk
    expect(reloadedIndex.getMtime('notes/deleted.md')).toBeUndefined()
    expect(reloadedIndex.paths()).toHaveLength(650)

    const replacedHit = reloadedIndex.search([0, 1, 0], {
      minSimilarity: 0.9,
      limit: 5,
      scope: { files: ['notes/doc-0000.md'], folders: [] },
    })
    expect(replacedHit).toHaveLength(1)
    expect(replacedHit[0].content).toBe('New reindex content 0')

    const untouchedHit = reloadedIndex.search([1, 0, 0], {
      minSimilarity: 0.9,
      limit: 5,
      scope: { files: ['notes/doc-0649.md'], folders: [] },
    })
    expect(untouchedHit).toHaveLength(1)
    expect(untouchedHit[0].content).toBe('Old reindex content 649')
  })

  it('keeps previous vectors for in-flight multi-chunk files across a checkpoint boundary and removes emptied files without dropping read failures', async () => {
    const fileContents: Record<string, string> = {}
    const files: TFile[] = []
    for (let i = 0; i < 300; i++) {
      const path = `notes/doc-${String(i).padStart(4, '0')}.md`
      const content = `Initial content ${i}`
      fileContents[path] = content
      files.push({
        path,
        stat: { mtime: 1000, size: content.length },
      } as unknown as TFile)
    }
    const fileMap = new Map(files.map((file) => [file.path, file]))
    let failReadPath: string | null = null
    const app = {
      vault: {
        getMarkdownFiles: () => files,
        getAbstractFileByPath: (path: string) => fileMap.get(path) ?? null,
        cachedRead: async (file: TFile) => {
          if (file.path === failReadPath) {
            throw new Error('EACCES: read failed')
          }
          return fileContents[file.path] ?? ''
        },
      },
    } as unknown as App

    const baseAdapter = memoryAdapter()
    let blockDiskWrites = false
    const crashableAdapter: VectorStorageAdapter = {
      ...baseAdapter,
      writeBinary: async (path, data) => {
        if (blockDiskWrites) {
          throw new Error('Process terminated')
        }
        return baseAdapter.writeBinary(path, data)
      },
      remove: async (path) => {
        if (blockDiskWrites) {
          throw new Error('Process terminated')
        }
        return baseAdapter.remove(path)
      },
    }

    const v1Model = createModel({
      getEmbeddings: async (texts) => texts.map(() => [1, 0, 0]),
    })
    const store = new VectorStore(crashableAdapter)
    const manager = new VectorManager(app, store)
    await manager.updateVaultIndex(v1Model, {
      chunkSize: 1000,
      excludePatterns: [],
      includePatterns: [],
      fileWindowSize: 50,
    })

    // Update all 300 notes, making doc-0299 a 2-chunk file so chunk 0 lands in
    // batch 3 (chunk #300) while chunk 1 remains buffered during the checkpoint.
    for (let i = 0; i < 300; i++) {
      const path = files[i].path
      const content =
        i === 299
          ? `${'Alpha paragraph '.repeat(20)}\n\n${'Beta paragraph '.repeat(20)}`
          : `Updated content ${i}`
      fileContents[path] = content
      files[i].stat.mtime = 2000
      files[i].stat.size = content.length
    }

    let batchCalls = 0
    const crashingV2Model = createModel({
      getEmbeddings: async (texts) => {
        batchCalls += 1
        if (batchCalls === 4) {
          blockDiskWrites = true
          throw new LLMAPIKeyInvalidException('Crash after checkpoint')
        }
        return texts.map(() => [0, 1, 0])
      },
    })

    await expect(
      manager.updateVaultIndex(crashingV2Model, {
        chunkSize: 300,
        excludePatterns: [],
        includePatterns: [],
        reindexAll: false,
        fileWindowSize: 50,
        checkpointFileInterval: 299,
      }),
    ).rejects.toThrow(LLMAPIKeyInvalidException)

    blockDiskWrites = false
    const reloadedAfterCrash = await new VectorStore(crashableAdapter).getIndex(
      v1Model,
    )
    expect(reloadedAfterCrash.paths()).toHaveLength(300)
    // Files 0..298 completed and were checkpointed with v2
    expect(reloadedAfterCrash.getMtime('notes/doc-0298.md')).toBe(2000)
    // In-flight multi-chunk file doc-0299 kept its previous v1 vectors and mtime
    expect(reloadedAfterCrash.getMtime('notes/doc-0299.md')).toBe(1000)

    // Now test emptied file vs failed read on a clean incremental update
    fileContents['notes/doc-0000.md'] = ''
    files[0].stat.mtime = 3000
    files[0].stat.size = 0
    files[1].stat.mtime = 3000
    failReadPath = 'notes/doc-0001.md'

    const reloadedStore2 = new VectorStore(crashableAdapter)
    const manager2 = new VectorManager(app, reloadedStore2)
    const result = await manager2.updateVaultIndex(
      createModel({
        getEmbeddings: async (texts) => texts.map(() => [0, 1, 0]),
      }),
      {
        chunkSize: 300,
        excludePatterns: [],
        includePatterns: [],
        reindexAll: false,
        fileWindowSize: 50,
      },
    )

    expect(result.failedFiles).toEqual([
      { path: 'notes/doc-0001.md', error: 'EACCES: read failed' },
    ])
    const finalIndex = await new VectorStore(crashableAdapter).getIndex(v1Model)
    // Emptied file is removed once processed
    expect(finalIndex.getMtime('notes/doc-0000.md')).toBeUndefined()
    // Read-failed file keeps its previous vectors
    expect(finalIndex.getMtime('notes/doc-0001.md')).toBe(2000)
    // Previously in-flight doc-0299 is now fully updated
    expect(finalIndex.getMtime('notes/doc-0299.md')).toBe(2000)
  })
})
