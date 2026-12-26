import { App, TFile } from 'obsidian'

import {
  LLMAPIKeyInvalidException,
  LLMAPIKeyNotSetException,
  LLMBaseUrlNotSetException,
  LLMRateLimitExceededException,
} from '../../../core/llm/exception'
import { RAGException, RAGSetupException } from '../../../core/rag/ragErrors'
import { EmbeddingModelClient } from '../../../types/embedding'

import { FILE_READ_CONCURRENCY, VectorManager } from './VectorManager'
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

describe('VectorManager single-pass bounded vault reads', () => {
  it('reads each unindexed note once, caps concurrency at FILE_READ_CONCURRENCY, and preserves chunk order', async () => {
    const noteCount = 64
    const files: TFile[] = Array.from(
      { length: noteCount },
      (_, idx) =>
        ({
          path: `notes/doc-${String(idx).padStart(3, '0')}.md`,
          stat: { mtime: 2000 + idx, size: 32 },
        }) as unknown as TFile,
    )
    const fileMap = new Map(files.map((file) => [file.path, file]))
    const readCountByPath = new Map<string, number>()
    let inFlight = 0
    let peakInFlight = 0

    const cachedRead = jest.fn(async (file: TFile) => {
      inFlight += 1
      peakInFlight = Math.max(peakInFlight, inFlight)
      readCountByPath.set(file.path, (readCountByPath.get(file.path) ?? 0) + 1)
      await new Promise((resolve) => setTimeout(resolve, 1))
      inFlight -= 1
      return `Content for ${file.path}`
    })

    const app = {
      vault: {
        getMarkdownFiles: () => files,
        getAbstractFileByPath: (path: string) => fileMap.get(path) ?? null,
        cachedRead,
      },
    } as unknown as App

    const embeddedTexts: string[] = []
    const model = createModel({
      getEmbeddings: jest.fn(async (texts: string[]) => {
        embeddedTexts.push(...texts)
        return texts.map(() => [1, 0, 0])
      }),
    })

    const store = new VectorStore(memoryAdapter())
    const manager = new VectorManager(app, store)

    const result = await manager.updateVaultIndex(model, {
      chunkSize: 1000,
      excludePatterns: [],
      includePatterns: [],
    })

    expect(result.indexedFiles).toBe(noteCount)
    expect(result.failedFiles).toEqual([])
    expect(cachedRead).toHaveBeenCalledTimes(noteCount)
    for (const file of files) {
      expect(readCountByPath.get(file.path)).toBe(1)
    }
    expect(peakInFlight).toBeGreaterThan(1)
    expect(peakInFlight).toBeLessThanOrEqual(FILE_READ_CONCURRENCY)
    expect(embeddedTexts).toEqual(
      files.map((file) => `Content for ${file.path}`),
    )
  })

  it('triggers zero cachedRead calls for 0-byte notes during both incremental and full reindex', async () => {
    const files: TFile[] = [
      {
        path: 'notes/empty-a.md',
        stat: { mtime: 1001, size: 0 },
      } as unknown as TFile,
      {
        path: 'notes/empty-b.md',
        stat: { mtime: 1002, size: 0 },
      } as unknown as TFile,
    ]
    const fileMap = new Map(files.map((file) => [file.path, file]))
    const cachedRead = jest.fn(async () => '')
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

    const incremental = await manager.updateVaultIndex(model, {
      chunkSize: 1000,
      excludePatterns: [],
      includePatterns: [],
    })
    expect(incremental).toEqual({ indexedFiles: 0, failedFiles: [] })
    expect(cachedRead).not.toHaveBeenCalled()

    const full = await manager.updateVaultIndex(model, {
      chunkSize: 1000,
      excludePatterns: [],
      includePatterns: [],
      reindexAll: true,
    })
    expect(full).toEqual({ indexedFiles: 0, failedFiles: [] })
    expect(cachedRead).not.toHaveBeenCalled()
  })

  it('returns cleanly when all candidate notes have undefined stat.size or whitespace-only content and tracks non-empty totalFiles in progress', async () => {
    const fileContents: Record<string, string> = {
      'notes/empty-undefined-size.md': '',
      'notes/whitespace-only.md': '   \n\t\n  ',
    }
    const files: TFile[] = [
      {
        path: 'notes/empty-undefined-size.md',
        stat: { mtime: 1001 },
      } as unknown as TFile,
      {
        path: 'notes/whitespace-only.md',
        stat: { mtime: 1002, size: 8 },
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
    const validateReady = jest.fn()
    const model = createModel({ validateReady })

    const emptyResult = await manager.updateVaultIndex(model, {
      chunkSize: 1000,
      excludePatterns: [],
      includePatterns: [],
    })
    expect(emptyResult).toEqual({ indexedFiles: 0, failedFiles: [] })
    expect(validateReady).toHaveBeenCalledTimes(1)
    expect(cachedRead).toHaveBeenCalledTimes(2)

    // Adding one non-empty note should report totalFiles = 1 in progress updates
    fileContents['notes/real-note.md'] = 'Real indexable text'
    const realFile = {
      path: 'notes/real-note.md',
      stat: { mtime: 1003, size: 19 },
    } as unknown as TFile
    files.push(realFile)
    fileMap.set(realFile.path, realFile)

    const reportedTotalFiles: number[] = []
    const mixedResult = await manager.updateVaultIndex(
      model,
      {
        chunkSize: 1000,
        excludePatterns: [],
        includePatterns: [],
      },
      (progress) => {
        reportedTotalFiles.push(progress.totalFiles)
      },
    )
    expect(mixedResult).toEqual({ indexedFiles: 1, failedFiles: [] })
    expect(reportedTotalFiles.length).toBeGreaterThan(0)
    expect(reportedTotalFiles.every((count) => count === 1)).toBe(true)
  })

  it('removes and persists stale vectors when a previously indexed file is emptied to 0 bytes without calling cachedRead', async () => {
    const adapter = memoryAdapter()
    const fileContents: Record<string, string> = {
      'notes/shrinking.md': 'Original indexed content',
    }
    const shrinkingFile = {
      path: 'notes/shrinking.md',
      stat: { mtime: 1000, size: 24 },
    } as unknown as TFile
    const files: TFile[] = [shrinkingFile]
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

    const store = new VectorStore(adapter)
    const manager = new VectorManager(app, store)
    const model = createModel()

    const initial = await manager.updateVaultIndex(model, {
      chunkSize: 1000,
      excludePatterns: [],
      includePatterns: [],
    })
    expect(initial).toEqual({ indexedFiles: 1, failedFiles: [] })
    const index = await store.getIndex(model)
    expect(index.paths()).toEqual(['notes/shrinking.md'])

    // Empty the file and bump mtime
    fileContents['notes/shrinking.md'] = ''
    shrinkingFile.stat = { mtime: 2000, size: 0, ctime: 1000 }
    cachedRead.mockClear()

    const afterEmpty = await manager.updateVaultIndex(model, {
      chunkSize: 1000,
      excludePatterns: [],
      includePatterns: [],
    })
    expect(afterEmpty).toEqual({ indexedFiles: 0, failedFiles: [] })
    expect(cachedRead).not.toHaveBeenCalled()
    expect(index.paths()).toEqual([])
    expect(
      await manager.performSimilaritySearch([0.1, 0.2, 0.3], model, {
        minSimilarity: 0,
        limit: 5,
      }),
    ).toEqual([])

    // Reload from persisted storage to verify deletion was flushed
    const reloadedStore = new VectorStore(adapter)
    const reloadedIndex = await reloadedStore.getIndex(model)
    expect(reloadedIndex.paths()).toEqual([])
  })

  it('removes and persists stale vectors for 0-byte files even when mtime does not advance, and for whitespace-only edits', async () => {
    const adapter = memoryAdapter()
    const fileContents: Record<string, string> = {
      'notes/same-mtime-empty.md': 'First indexed note',
      'notes/whitespace-cleared.md': 'Second indexed note',
    }
    const sameMtimeFile = {
      path: 'notes/same-mtime-empty.md',
      stat: { mtime: 1000, size: 18 },
    } as unknown as TFile
    const whitespaceFile = {
      path: 'notes/whitespace-cleared.md',
      stat: { mtime: 1000, size: 19 },
    } as unknown as TFile
    const files: TFile[] = [sameMtimeFile, whitespaceFile]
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

    const store = new VectorStore(adapter)
    const manager = new VectorManager(app, store)
    const model = createModel()

    const initial = await manager.updateVaultIndex(model, {
      chunkSize: 1000,
      excludePatterns: [],
      includePatterns: [],
    })
    expect(initial).toEqual({ indexedFiles: 2, failedFiles: [] })

    // Truncate first file to 0 bytes without advancing mtime; clear second file to whitespace with bumped mtime
    fileContents['notes/same-mtime-empty.md'] = ''
    sameMtimeFile.stat = { mtime: 1000, size: 0, ctime: 1000 }
    fileContents['notes/whitespace-cleared.md'] = '   \n\t  '
    whitespaceFile.stat = { mtime: 2000, size: 7, ctime: 1000 }
    cachedRead.mockClear()

    const afterClear = await manager.updateVaultIndex(model, {
      chunkSize: 1000,
      excludePatterns: [],
      includePatterns: [],
    })
    expect(afterClear).toEqual({ indexedFiles: 0, failedFiles: [] })
    expect(cachedRead).not.toHaveBeenCalledWith(
      expect.objectContaining({ path: 'notes/same-mtime-empty.md' }),
    )
    expect(cachedRead).toHaveBeenCalledTimes(1)

    const index = await store.getIndex(model)
    expect(index.paths()).toEqual([])
    expect(
      await manager.performSimilaritySearch([0.1, 0.2, 0.3], model, {
        minSimilarity: 0,
        limit: 5,
      }),
    ).toEqual([])

    const reloadedStore = new VectorStore(adapter)
    const reloadedIndex = await reloadedStore.getIndex(model)
    expect(reloadedIndex.paths()).toEqual([])
  })

  it('isolates per-file read failures and throws RAGException if all candidate reads fail', async () => {
    const files: TFile[] = [
      {
        path: 'notes/broken-read.md',
        stat: { mtime: 1001, size: 10 },
      } as unknown as TFile,
      {
        path: 'notes/healthy.md',
        stat: { mtime: 1002, size: 12 },
      } as unknown as TFile,
    ]
    const fileMap = new Map(files.map((file) => [file.path, file]))
    const cachedRead = jest.fn(async (file: TFile) => {
      if (file.path === 'notes/broken-read.md') {
        throw new Error('EACCES: permission denied')
      }
      return 'Healthy note'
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
    const model = createModel()

    const partial = await manager.updateVaultIndex(model, {
      chunkSize: 1000,
      excludePatterns: [],
      includePatterns: [],
    })
    expect(partial.indexedFiles).toBe(1)
    expect(partial.failedFiles).toEqual([
      { path: 'notes/broken-read.md', error: 'EACCES: permission denied' },
    ])

    // On next run, only broken-read.md remains unindexed and fails -> throws RAGException
    await expect(
      manager.updateVaultIndex(model, {
        chunkSize: 1000,
        excludePatterns: [],
        includePatterns: [],
      }),
    ).rejects.toThrow(RAGException)
  })
})
