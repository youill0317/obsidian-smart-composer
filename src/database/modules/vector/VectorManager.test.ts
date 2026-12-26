import { App, TFile } from 'obsidian'

import {
  LLMAPIKeyInvalidException,
  LLMAPIKeyNotSetException,
  LLMBaseUrlNotSetException,
  LLMRateLimitExceededException,
} from '../../../core/llm/exception'
import { RAGException, RAGSetupException } from '../../../core/rag/ragErrors'
import { EmbeddingModelClient } from '../../../types/embedding'
import * as abortUtils from '../../../utils/common/abort'
import { diagnosticsBuffer } from '../../../utils/diagnostics/diagnostics'

import { VectorManager } from './VectorManager'
import { VectorStorageAdapter, VectorStore } from './VectorStore'

const realWaitForAbortableDelay = abortUtils.waitForAbortableDelay

beforeEach(() => {
  jest
    .spyOn(abortUtils, 'waitForAbortableDelay')
    .mockImplementation(async (_delayMs, signal) => {
      if (signal?.aborted) {
        throw abortUtils.createAbortError()
      }
    })
})

afterEach(() => {
  jest.restoreAllMocks()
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

describe('VectorManager cancellation', () => {
  it('aborts pending batches, flushes completed files, and avoids diagnosticsBuffer error logs', async () => {
    const fileContents: Record<string, string> = {}
    for (let i = 0; i < 250; i++) {
      fileContents[`notes/doc-${i}.md`] = `Content for note ${i}`
    }
    const app = createMockApp(fileContents)
    const adapter = memoryAdapter()
    const store = new VectorStore(adapter)
    const manager = new VectorManager(app, store)
    const controller = new AbortController()
    const recordErrorSpy = jest.spyOn(diagnosticsBuffer, 'recordError')

    let batchCalls = 0
    const getEmbeddingsMock = jest.fn(
      async (texts: string[], options?: { signal?: AbortSignal }) => {
        batchCalls += 1
        if (batchCalls === 1) {
          return texts.map(() => [0.1, 0.2, 0.3])
        }
        return await new Promise<number[][]>((_resolve, reject) => {
          const onAbort = () => reject(abortUtils.createAbortError())
          if (options?.signal?.aborted) {
            onAbort()
            return
          }
          options?.signal?.addEventListener('abort', onAbort, { once: true })
          controller.abort()
        })
      },
    )

    const model = createModel({
      getEmbeddings: getEmbeddingsMock,
    })

    const result = await manager.updateVaultIndex(model, {
      chunkSize: 1000,
      excludePatterns: [],
      includePatterns: [],
      signal: controller.signal,
    })

    expect(result.cancelled).toBe(true)
    expect(result.errorSummary).toBeUndefined()
    expect(result.indexedFiles).toBe(100)
    expect(recordErrorSpy).not.toHaveBeenCalled()

    // Completed files must be flushed to storage.
    const reloadedStore = new VectorStore(adapter)
    const reloadedIndex = await reloadedStore.getIndex(model)
    expect(reloadedIndex.paths()).toHaveLength(100)
  })

  it('exits rate-limit backoff immediately when aborted without waiting for retry delay', async () => {
    jest
      .spyOn(abortUtils, 'waitForAbortableDelay')
      .mockImplementation((delayMs, signal) =>
        realWaitForAbortableDelay(delayMs, signal),
      )

    const app = createMockApp({ 'a.md': 'Rate limited note' })
    const store = new VectorStore(memoryAdapter())
    const manager = new VectorManager(app, store)
    const controller = new AbortController()
    const recordErrorSpy = jest.spyOn(diagnosticsBuffer, 'recordError')

    const getEmbeddingMock = jest.fn(async () => {
      throw new LLMRateLimitExceededException('Rate limit exceeded')
    })
    const model = createModel({ getEmbedding: getEmbeddingMock })

    const startTime = Date.now()
    const result = await manager.updateVaultIndex(
      model,
      {
        chunkSize: 1000,
        excludePatterns: [],
        includePatterns: [],
        signal: controller.signal,
      },
      (progress) => {
        if (progress.waitingForRateLimit) {
          setTimeout(() => controller.abort(), 15)
        }
      },
    )
    const elapsedMs = Date.now() - startTime

    expect(result.cancelled).toBe(true)
    expect(result.indexedFiles).toBe(0)
    expect(result.errorSummary).toBeUndefined()
    expect(getEmbeddingMock).toHaveBeenCalledTimes(1)
    expect(elapsedMs).toBeLessThan(1000)
    expect(recordErrorSpy).not.toHaveBeenCalled()
  })

  it('does not clear existing vectors if reindexAll is called with an already aborted signal', async () => {
    const app = createMockApp({ 'keep.md': 'Keep this note' })
    const store = new VectorStore(memoryAdapter())
    const manager = new VectorManager(app, store)
    const model = createModel()

    await manager.updateVaultIndex(model, {
      chunkSize: 1000,
      excludePatterns: [],
      includePatterns: [],
    })

    const controller = new AbortController()
    controller.abort()

    const result = await manager.updateVaultIndex(model, {
      chunkSize: 1000,
      excludePatterns: [],
      includePatterns: [],
      reindexAll: true,
      signal: controller.signal,
    })

    expect(result.cancelled).toBe(true)
    const index = await store.getIndex(model)
    expect(index.paths()).toEqual(['keep.md'])
  })

  it('leaves prior index intact in memory and on disk when reindexAll is cancelled during file reads', async () => {
    const adapter = memoryAdapter()
    const store = new VectorStore(adapter)
    const model = createModel({
      getEmbedding: async () => [1, 0, 0],
    })
    const initialApp = createMockApp({
      'old-a.md': 'Original note A',
      'old-b.md': 'Original note B',
    })
    const initialManager = new VectorManager(initialApp, store)
    await initialManager.updateVaultIndex(model, {
      chunkSize: 1000,
      excludePatterns: [],
      includePatterns: [],
    })

    const controller = new AbortController()
    const newFiles: TFile[] = [
      { path: 'new-1.md', stat: { mtime: 2001 } } as unknown as TFile,
      { path: 'new-2.md', stat: { mtime: 2002 } } as unknown as TFile,
    ]
    const newFileMap = new Map(newFiles.map((file) => [file.path, file]))
    const rebuildApp = {
      vault: {
        getMarkdownFiles: () => newFiles,
        getAbstractFileByPath: (path: string) => newFileMap.get(path) ?? null,
        cachedRead: async (file: TFile) => {
          controller.abort()
          return `Content for ${file.path}`
        },
      },
    } as unknown as App

    const rebuildManager = new VectorManager(rebuildApp, store)
    const result = await rebuildManager.updateVaultIndex(model, {
      chunkSize: 1000,
      excludePatterns: [],
      includePatterns: [],
      reindexAll: true,
      signal: controller.signal,
    })

    expect(result.cancelled).toBe(true)
    expect(result.indexedFiles).toBe(0)

    const liveIndex = await store.getIndex(model)
    expect(liveIndex.paths().sort()).toEqual(['old-a.md', 'old-b.md'])

    const reloadedIndex = await new VectorStore(adapter).getIndex(model)
    expect(reloadedIndex.paths().sort()).toEqual(['old-a.md', 'old-b.md'])
  })

  it('leaves prior index intact in memory and on disk when reindexAll is cancelled mid-rebuild after partial batches', async () => {
    const adapter = memoryAdapter()
    const store = new VectorStore(adapter)
    const initialModel = createModel({
      getEmbeddings: async (texts) => texts.map(() => [1, 0, 0]),
    })
    const initialApp = createMockApp({
      'prior-1.md': 'Prior note 1',
      'prior-2.md': 'Prior note 2',
    })
    await new VectorManager(initialApp, store).updateVaultIndex(initialModel, {
      chunkSize: 1000,
      excludePatterns: [],
      includePatterns: [],
    })

    const rebuildContents: Record<string, string> = {}
    for (let i = 0; i < 250; i++) {
      rebuildContents[`rebuilt/doc-${i}.md`] = `Rebuilt note ${i}`
    }
    const rebuildApp = createMockApp(rebuildContents)
    const controller = new AbortController()
    let batchCalls = 0
    const rebuildModel = createModel({
      getEmbeddings: jest.fn(
        async (texts: string[], options?: { signal?: AbortSignal }) => {
          batchCalls += 1
          if (batchCalls === 1) {
            return texts.map(() => [0, 1, 0])
          }
          return await new Promise<number[][]>((_resolve, reject) => {
            const onAbort = () => reject(abortUtils.createAbortError())
            if (options?.signal?.aborted) {
              onAbort()
              return
            }
            options?.signal?.addEventListener('abort', onAbort, { once: true })
            controller.abort()
          })
        },
      ),
    })

    const result = await new VectorManager(rebuildApp, store).updateVaultIndex(
      rebuildModel,
      {
        chunkSize: 1000,
        excludePatterns: [],
        includePatterns: [],
        reindexAll: true,
        signal: controller.signal,
      },
    )

    expect(result.cancelled).toBe(true)
    expect(result.indexedFiles).toBe(0)

    const liveIndex = await store.getIndex(rebuildModel)
    expect(liveIndex.paths().sort()).toEqual(['prior-1.md', 'prior-2.md'])
    expect(
      liveIndex
        .search([1, 0, 0], { minSimilarity: 0.5, limit: 10 })
        .map((hit) => hit.path)
        .sort(),
    ).toEqual(['prior-1.md', 'prior-2.md'])

    const reloadedIndex = await new VectorStore(adapter).getIndex(rebuildModel)
    expect(reloadedIndex.paths().sort()).toEqual(['prior-1.md', 'prior-2.md'])
  })

  it('replaces the prior index once reindexAll completes without cancellation', async () => {
    const adapter = memoryAdapter()
    const store = new VectorStore(adapter)
    const model = createModel({
      getEmbeddings: async (texts) => texts.map(() => [0, 1, 0]),
    })

    await new VectorManager(
      createMockApp({ 'old.md': 'Old note' }),
      store,
    ).updateVaultIndex(model, {
      chunkSize: 1000,
      excludePatterns: [],
      includePatterns: [],
    })

    const result = await new VectorManager(
      createMockApp({ 'new-a.md': 'New note A', 'new-b.md': 'New note B' }),
      store,
    ).updateVaultIndex(model, {
      chunkSize: 1000,
      excludePatterns: [],
      includePatterns: [],
      reindexAll: true,
    })

    expect(result.cancelled).toBeUndefined()
    expect(result.indexedFiles).toBe(2)

    const liveIndex = await store.getIndex(model)
    expect(liveIndex.paths().sort()).toEqual(['new-a.md', 'new-b.md'])

    const reloadedIndex = await new VectorStore(adapter).getIndex(model)
    expect(reloadedIndex.paths().sort()).toEqual(['new-a.md', 'new-b.md'])
  })

  it('leaves prior index intact when reindexAll fails with a fatal error', async () => {
    const adapter = memoryAdapter()
    const store = new VectorStore(adapter)
    const initialModel = createModel({
      getEmbeddings: async (texts) => texts.map(() => [1, 0, 0]),
    })

    await new VectorManager(
      createMockApp({ 'prior.md': 'Prior note' }),
      store,
    ).updateVaultIndex(initialModel, {
      chunkSize: 1000,
      excludePatterns: [],
      includePatterns: [],
    })

    const failingModel = createModel({
      getEmbeddings: jest
        .fn()
        .mockRejectedValue(new LLMAPIKeyInvalidException('Invalid API key')),
    })

    await expect(
      new VectorManager(
        createMockApp({ 'new.md': 'New note' }),
        store,
      ).updateVaultIndex(failingModel, {
        chunkSize: 1000,
        excludePatterns: [],
        includePatterns: [],
        reindexAll: true,
      }),
    ).rejects.toThrow(LLMAPIKeyInvalidException)

    const liveIndex = await store.getIndex(failingModel)
    expect(liveIndex.paths()).toEqual(['prior.md'])

    const reloadedIndex = await new VectorStore(adapter).getIndex(failingModel)
    expect(reloadedIndex.paths()).toEqual(['prior.md'])
  })
})
