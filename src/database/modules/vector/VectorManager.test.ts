import { App, EventRef, TAbstractFile, TFile, TFolder } from 'obsidian'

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

type VaultEventCallback = (...args: unknown[]) => void

function createEventedMockApp(initialFiles: Record<string, string>) {
  const fileMap = new Map<string, TFile>()
  const contentMap = new Map<string, string>()
  let nextMtime = 1000

  const makeFile = (path: string, content: string): TFile => {
    const file = Object.assign(Object.create(TFile.prototype) as TFile, {
      path,
      extension: path.includes('.')
        ? path.slice(path.lastIndexOf('.') + 1)
        : '',
      stat: { ctime: 0, mtime: nextMtime++, size: content.length },
    })
    return file
  }

  for (const [path, content] of Object.entries(initialFiles)) {
    fileMap.set(path, makeFile(path, content))
    contentMap.set(path, content)
  }

  const listeners = new Map<string, Set<VaultEventCallback>>()
  const refToEntry = new Map<
    EventRef,
    { event: string; callback: VaultEventCallback }
  >()

  const on = jest.fn((event: string, callback: VaultEventCallback) => {
    let set = listeners.get(event)
    if (!set) {
      set = new Set()
      listeners.set(event, set)
    }
    set.add(callback)
    const ref = { event, callback } as unknown as EventRef
    refToEntry.set(ref, { event, callback })
    return ref
  })

  const offref = jest.fn((ref: EventRef) => {
    const entry = refToEntry.get(ref)
    if (!entry) return
    listeners.get(entry.event)?.delete(entry.callback)
    refToEntry.delete(ref)
  })

  const emit = (event: string, ...args: unknown[]) => {
    for (const cb of listeners.get(event) ?? []) {
      cb(...args)
    }
  }

  const getMarkdownFiles = jest.fn(() =>
    [...fileMap.values()].filter((file) => file.extension === 'md'),
  )
  const getAbstractFileByPath = jest.fn(
    (path: string) => fileMap.get(path) ?? null,
  )
  const cachedRead = jest.fn(async (file: TFile) => {
    const content = contentMap.get(file.path)
    if (content === undefined) {
      throw new Error(`Missing file: ${file.path}`)
    }
    return content
  })

  const app = {
    vault: {
      getMarkdownFiles,
      getAbstractFileByPath,
      cachedRead,
      on,
      offref,
    },
  } as unknown as App

  return {
    app,
    spies: {
      getMarkdownFiles,
      getAbstractFileByPath,
      cachedRead,
      on,
      offref,
    },
    createFile(path: string, content: string) {
      const file = makeFile(path, content)
      fileMap.set(path, file)
      contentMap.set(path, content)
      emit('create', file)
      return file
    },
    modifyFile(path: string, content: string) {
      const file = fileMap.get(path) ?? makeFile(path, content)
      file.stat = { ctime: 0, mtime: nextMtime++, size: content.length }
      fileMap.set(path, file)
      contentMap.set(path, content)
      emit('modify', file)
      return file
    },
    deleteFile(path: string) {
      const file = fileMap.get(path)
      if (!file) return
      fileMap.delete(path)
      contentMap.delete(path)
      emit('delete', file)
    },
    renameFile(oldPath: string, newPath: string) {
      const file = fileMap.get(oldPath)
      const content = contentMap.get(oldPath)
      if (!file || content === undefined) return
      fileMap.delete(oldPath)
      contentMap.delete(oldPath)
      file.path = newPath
      file.extension = newPath.includes('.')
        ? newPath.slice(newPath.lastIndexOf('.') + 1)
        : ''
      file.stat = { ctime: 0, mtime: nextMtime++, size: content.length }
      fileMap.set(newPath, file)
      contentMap.set(newPath, content)
      emit('rename', file, oldPath)
    },
    renameFolder(oldFolder: string, newFolder: string) {
      const prefix = `${oldFolder}/`
      const moved: [string, TFile, string][] = []
      for (const [path, file] of fileMap.entries()) {
        if (path.startsWith(prefix)) {
          const nextPath = `${newFolder}/${path.slice(prefix.length)}`
          moved.push([path, file, nextPath])
        }
      }
      for (const [oldPath, file, nextPath] of moved) {
        const content = contentMap.get(oldPath) ?? ''
        fileMap.delete(oldPath)
        contentMap.delete(oldPath)
        file.path = nextPath
        fileMap.set(nextPath, file)
        contentMap.set(nextPath, content)
      }
      const folder = Object.assign(
        Object.create(TFolder.prototype) as TFolder,
        {
          path: newFolder,
          children: [],
        },
      ) as TAbstractFile
      emit('rename', folder, oldFolder)
    },
    deleteFolder(folderPath: string) {
      const prefix = `${folderPath}/`
      for (const path of [...fileMap.keys()]) {
        if (path.startsWith(prefix)) {
          fileMap.delete(path)
          contentMap.delete(path)
        }
      }
      const folder = Object.assign(
        Object.create(TFolder.prototype) as TFolder,
        {
          path: folderPath,
          children: [],
        },
      ) as TAbstractFile
      emit('delete', folder)
    },
  }
}

describe('VectorManager event-driven dirty-path tracking', () => {
  it('skips scanning vault.getMarkdownFiles() and index.paths() on zero-change queries after initial sync', async () => {
    const harness = createEventedMockApp({
      'notes/a.md': 'Alpha note',
      'notes/b.md': 'Beta note',
    })
    const store = new VectorStore(memoryAdapter())
    const manager = new VectorManager(harness.app, store)
    const model = createModel()

    // Initial baseline sync scans the vault once
    const first = await manager.updateVaultIndex(model, {
      chunkSize: 1000,
      excludePatterns: [],
      includePatterns: [],
    })
    expect(first.indexedFiles).toBe(2)
    expect(harness.spies.getMarkdownFiles).toHaveBeenCalledTimes(1)

    const index = await store.getIndex(model)
    const pathsSpy = jest.spyOn(index, 'paths')
    harness.spies.getMarkdownFiles.mockClear()

    // Subsequent zero-change incremental call must skip both scans completely
    const second = await manager.updateVaultIndex(model, {
      chunkSize: 1000,
      excludePatterns: [],
      includePatterns: [],
    })
    expect(second).toEqual({ indexedFiles: 0, failedFiles: [] })
    expect(harness.spies.getMarkdownFiles).not.toHaveBeenCalled()
    expect(pathsSpy).not.toHaveBeenCalled()
  })

  it('tracks create, modify, delete, and rename events for TFile and triggers full reconciliation on TFolder events', async () => {
    const harness = createEventedMockApp({
      'folder-a/a.md': 'Alpha v1',
      'folder-b/b.md': 'Beta v1',
    })
    const store = new VectorStore(memoryAdapter())
    const manager = new VectorManager(harness.app, store)
    const getEmbedding = jest.fn(async (text: string) =>
      text.includes('v2') ? [0, 1, 0] : [1, 0, 0],
    )
    const model = createModel({ getEmbedding })

    await manager.updateVaultIndex(model, {
      chunkSize: 1000,
      excludePatterns: [],
      includePatterns: [],
    })
    harness.spies.getMarkdownFiles.mockClear()
    getEmbedding.mockClear()

    // Create, modify, rename, delete TFile events
    harness.createFile('folder-a/c.md', 'Gamma v1')
    harness.modifyFile('folder-a/a.md', 'Alpha v2')
    harness.renameFile('folder-b/b.md', 'folder-b/b-renamed.md')

    const update1 = await manager.updateVaultIndex(model, {
      chunkSize: 1000,
      excludePatterns: [],
      includePatterns: [],
    })
    expect(update1.indexedFiles).toBe(3)
    expect(harness.spies.getMarkdownFiles).not.toHaveBeenCalled()

    const index = await store.getIndex(model)
    expect(index.paths().sort()).toEqual([
      'folder-a/a.md',
      'folder-a/c.md',
      'folder-b/b-renamed.md',
    ])

    // Delete single TFile
    harness.deleteFile('folder-a/c.md')
    const update2 = await manager.updateVaultIndex(model, {
      chunkSize: 1000,
      excludePatterns: [],
      includePatterns: [],
    })
    expect(update2.indexedFiles).toBe(0)
    expect(harness.spies.getMarkdownFiles).not.toHaveBeenCalled()
    expect(index.paths().sort()).toEqual([
      'folder-a/a.md',
      'folder-b/b-renamed.md',
    ])

    // TFolder rename triggers full reconciliation
    harness.renameFolder('folder-b', 'folder-c')
    const update3 = await manager.updateVaultIndex(model, {
      chunkSize: 1000,
      excludePatterns: [],
      includePatterns: [],
    })
    expect(harness.spies.getMarkdownFiles).toHaveBeenCalledTimes(1)
    expect(update3.indexedFiles).toBe(1)
    expect(index.paths().sort()).toEqual([
      'folder-a/a.md',
      'folder-c/b-renamed.md',
    ])

    // TFolder delete triggers full reconciliation
    harness.spies.getMarkdownFiles.mockClear()
    harness.deleteFolder('folder-c')
    const update4 = await manager.updateVaultIndex(model, {
      chunkSize: 1000,
      excludePatterns: [],
      includePatterns: [],
    })
    expect(harness.spies.getMarkdownFiles).toHaveBeenCalledTimes(1)
    expect(update4.indexedFiles).toBe(0)
    expect(index.paths().sort()).toEqual(['folder-a/a.md'])
  })

  it('retains failed file paths in the dirty set and retries them on the next query', async () => {
    const harness = createEventedMockApp({
      'notes/good.md': 'Good note',
      'notes/flaky.md': 'Flaky note',
    })
    const store = new VectorStore(memoryAdapter())
    const manager = new VectorManager(harness.app, store)
    let failFlaky = true
    const model = createModel({
      getEmbedding: async (text) => {
        if (failFlaky && text.includes('Flaky')) {
          throw new Error('Transient embedding error')
        }
        return [1, 0, 0]
      },
    })

    const first = await manager.updateVaultIndex(model, {
      chunkSize: 1000,
      excludePatterns: [],
      includePatterns: [],
    })
    expect(first.indexedFiles).toBe(1)
    expect(first.failedFiles.map((f) => f.path)).toEqual(['notes/flaky.md'])

    harness.spies.getMarkdownFiles.mockClear()
    failFlaky = false

    // Next query retries only notes/flaky.md without a full vault scan
    const retry = await manager.updateVaultIndex(model, {
      chunkSize: 1000,
      excludePatterns: [],
      includePatterns: [],
    })
    expect(retry.indexedFiles).toBe(1)
    expect(retry.failedFiles).toEqual([])
    expect(harness.spies.getMarkdownFiles).not.toHaveBeenCalled()

    const index = await store.getIndex(model)
    expect(index.paths().sort()).toEqual(['notes/flaky.md', 'notes/good.md'])
  })

  it('consumes only in-scope dirty paths on scoped queries while preserving out-of-scope dirty paths', async () => {
    const harness = createEventedMockApp({
      'folder-a/a.md': 'A v1',
      'folder-b/b.md': 'B v1',
    })
    const store = new VectorStore(memoryAdapter())
    const manager = new VectorManager(harness.app, store)
    const embeddedTexts: string[] = []
    const model = createModel({
      getEmbedding: async (text) => {
        embeddedTexts.push(text)
        return [1, 0, 0]
      },
    })

    await manager.updateVaultIndex(model, {
      chunkSize: 1000,
      excludePatterns: [],
      includePatterns: [],
    })
    embeddedTexts.length = 0
    harness.spies.getMarkdownFiles.mockClear()

    // Modify notes in both folders
    harness.modifyFile('folder-a/a.md', 'A v2')
    harness.modifyFile('folder-b/b.md', 'B v2')

    // Scoped query for folder-a reconciles only folder-a/a.md
    const scopedResult = await manager.updateVaultIndex(model, {
      chunkSize: 1000,
      excludePatterns: [],
      includePatterns: [],
      scope: { files: [], folders: ['folder-a'] },
    })
    expect(scopedResult.indexedFiles).toBe(1)
    expect(embeddedTexts).toEqual(['A v2'])
    expect(harness.spies.getMarkdownFiles).not.toHaveBeenCalled()

    // Subsequent global query reconciles the queued folder-b/b.md
    embeddedTexts.length = 0
    const globalResult = await manager.updateVaultIndex(model, {
      chunkSize: 1000,
      excludePatterns: [],
      includePatterns: [],
    })
    expect(globalResult.indexedFiles).toBe(1)
    expect(embeddedTexts).toEqual(['B v2'])
    expect(harness.spies.getMarkdownFiles).not.toHaveBeenCalled()
  })

  it('triggers full reconciliation on excludePatterns, includePatterns, chunkSize changes, and forceFullScan, and unregisters listeners on cleanup', async () => {
    const harness = createEventedMockApp({
      'notes/a.md': 'Note A',
      'archive/old.md': 'Archive Note',
    })
    const store = new VectorStore(memoryAdapter())
    const manager = new VectorManager(harness.app, store)
    const model = createModel()

    expect(harness.spies.on).toHaveBeenCalledTimes(4)

    await manager.updateVaultIndex(model, {
      chunkSize: 1000,
      excludePatterns: [],
      includePatterns: [],
    })
    harness.spies.getMarkdownFiles.mockClear()

    // excludePatterns change triggers full reconciliation and removes archive/old.md
    await manager.updateVaultIndex(model, {
      chunkSize: 1000,
      excludePatterns: ['archive/**'],
      includePatterns: [],
    })
    expect(harness.spies.getMarkdownFiles).toHaveBeenCalledTimes(1)
    const index = await store.getIndex(model)
    expect(index.paths()).toEqual(['notes/a.md'])

    // includePatterns change triggers full reconciliation
    harness.spies.getMarkdownFiles.mockClear()
    await manager.updateVaultIndex(model, {
      chunkSize: 1000,
      excludePatterns: ['archive/**'],
      includePatterns: ['notes/**'],
    })
    expect(harness.spies.getMarkdownFiles).toHaveBeenCalledTimes(1)

    // chunkSize change triggers full reconciliation
    harness.spies.getMarkdownFiles.mockClear()
    await manager.updateVaultIndex(model, {
      chunkSize: 500,
      excludePatterns: ['archive/**'],
      includePatterns: ['notes/**'],
    })
    expect(harness.spies.getMarkdownFiles).toHaveBeenCalledTimes(1)

    // forceFullScan triggers full reconciliation even with unchanged config
    harness.spies.getMarkdownFiles.mockClear()
    await manager.updateVaultIndex(model, {
      chunkSize: 500,
      excludePatterns: ['archive/**'],
      includePatterns: ['notes/**'],
      forceFullScan: true,
    })
    expect(harness.spies.getMarkdownFiles).toHaveBeenCalledTimes(1)

    // cleanup unregisters all 4 vault event refs
    manager.cleanup()
    expect(harness.spies.offref).toHaveBeenCalledTimes(4)
  })

  it('preserves existing indexed vectors when incremental re-indexing fails with a provider error or cancellation', async () => {
    const harness = createEventedMockApp({
      'notes/a.md': 'Alpha v1',
      'notes/b.md': 'Beta v1',
    })
    const adapter = memoryAdapter()
    const store = new VectorStore(adapter)
    const manager = new VectorManager(harness.app, store)

    let failureMode: 'none' | 'fatal' | 'abort' = 'none'
    const model = createModel({
      getEmbedding: async (text) => {
        if (failureMode === 'fatal') {
          throw new LLMAPIKeyInvalidException('Invalid API key')
        }
        if (failureMode === 'abort') {
          const abortError = new Error('Request aborted')
          abortError.name = 'AbortError'
          throw abortError
        }
        if (text.includes('Alpha v2')) return [0, 0, 1]
        if (text.includes('Alpha v1')) return [1, 0, 0]
        return [0, 1, 0]
      },
    })

    await manager.updateVaultIndex(model, {
      chunkSize: 1000,
      excludePatterns: [],
      includePatterns: [],
    })
    const index = await store.getIndex(model)
    const v1Mtime = index.getMtime('notes/a.md')
    expect(v1Mtime).toBeDefined()

    // Modify an already-indexed note and fail with a fatal provider error
    harness.modifyFile('notes/a.md', 'Alpha v2')
    harness.spies.getMarkdownFiles.mockClear()
    failureMode = 'fatal'

    await expect(
      manager.updateVaultIndex(model, {
        chunkSize: 1000,
        excludePatterns: [],
        includePatterns: [],
      }),
    ).rejects.toThrow(LLMAPIKeyInvalidException)

    // Existing v1 entry must remain searchable both in memory and after reload
    expect(index.getMtime('notes/a.md')).toBe(v1Mtime)
    const searchAfterFatal = await manager.performSimilaritySearch(
      [1, 0, 0],
      model,
      { minSimilarity: 0.9, limit: 5 },
    )
    expect(searchAfterFatal).toHaveLength(1)
    expect(searchAfterFatal[0]).toMatchObject({
      path: 'notes/a.md',
      content: 'Alpha v1',
    })

    // Also verify cancellation (AbortError) keeps the previous entry intact
    failureMode = 'abort'
    await expect(
      manager.updateVaultIndex(model, {
        chunkSize: 1000,
        excludePatterns: [],
        includePatterns: [],
      }),
    ).rejects.toThrow(RAGException)
    expect(index.getMtime('notes/a.md')).toBe(v1Mtime)

    const reloaded = await new VectorStore(adapter).getIndex(model)
    expect(
      reloaded.search([1, 0, 0], { minSimilarity: 0.9, limit: 5 })[0],
    ).toMatchObject({
      path: 'notes/a.md',
      content: 'Alpha v1',
    })

    // Once provider recovers, incremental retry replaces v1 with v2 without full scan
    failureMode = 'none'
    const retry = await manager.updateVaultIndex(model, {
      chunkSize: 1000,
      excludePatterns: [],
      includePatterns: [],
    })
    expect(retry.indexedFiles).toBe(1)
    expect(retry.failedFiles).toEqual([])
    expect(harness.spies.getMarkdownFiles).not.toHaveBeenCalled()

    const searchAfterRecovery = await manager.performSimilaritySearch(
      [0, 0, 1],
      model,
      { minSimilarity: 0.9, limit: 5 },
    )
    expect(searchAfterRecovery).toHaveLength(1)
    expect(searchAfterRecovery[0]).toMatchObject({
      path: 'notes/a.md',
      content: 'Alpha v2',
    })
  })

  it('replaces succeeded edited notes while keeping previous vectors for partially failed edited notes', async () => {
    const harness = createEventedMockApp({
      'notes/a.md': 'Alpha v1',
      'notes/b.md': 'Beta v1',
    })
    const store = new VectorStore(memoryAdapter())
    const manager = new VectorManager(harness.app, store)

    let failBetaV2 = true
    const model = createModel({
      getEmbedding: async (text) => {
        if (failBetaV2 && text.includes('Beta v2')) {
          const err = new Error('Transient server error') as Error & {
            status?: number
          }
          err.status = 500
          throw err
        }
        if (text.includes('Alpha v2')) return [0, 0, 1]
        if (text.includes('Beta v2')) return [0.7, 0.7, 0]
        if (text.includes('Alpha v1')) return [1, 0, 0]
        return [0, 1, 0]
      },
    })

    await manager.updateVaultIndex(model, {
      chunkSize: 1000,
      excludePatterns: [],
      includePatterns: [],
    })

    harness.modifyFile('notes/a.md', 'Alpha v2')
    harness.modifyFile('notes/b.md', 'Beta v2')
    harness.spies.getMarkdownFiles.mockClear()

    const partial = await manager.updateVaultIndex(model, {
      chunkSize: 1000,
      excludePatterns: [],
      includePatterns: [],
    })
    expect(partial.indexedFiles).toBe(1)
    expect(partial.failedFiles.map((f) => f.path)).toEqual(['notes/b.md'])

    // notes/a.md is updated to v2 while notes/b.md still returns v1
    const alphaResults = await manager.performSimilaritySearch(
      [0, 0, 1],
      model,
      { minSimilarity: 0.9, limit: 5 },
    )
    expect(alphaResults[0]).toMatchObject({
      path: 'notes/a.md',
      content: 'Alpha v2',
    })
    const betaResults = await manager.performSimilaritySearch(
      [0, 1, 0],
      model,
      { minSimilarity: 0.9, limit: 5 },
    )
    expect(betaResults[0]).toMatchObject({
      path: 'notes/b.md',
      content: 'Beta v1',
    })

    // Recover and retry: only notes/b.md is re-indexed and replaced with v2
    failBetaV2 = false
    const retry = await manager.updateVaultIndex(model, {
      chunkSize: 1000,
      excludePatterns: [],
      includePatterns: [],
    })
    expect(retry.indexedFiles).toBe(1)
    expect(retry.failedFiles).toEqual([])
    expect(harness.spies.getMarkdownFiles).not.toHaveBeenCalled()

    const betaV2Results = await manager.performSimilaritySearch(
      [0.7, 0.7, 0],
      model,
      { minSimilarity: 0.9, limit: 5 },
    )
    expect(betaV2Results[0]).toMatchObject({
      path: 'notes/b.md',
      content: 'Beta v2',
    })
  })

  it('preserves existing indexed vectors on full-scan re-index failure until replacement succeeds', async () => {
    const harness = createEventedMockApp({
      'notes/a.md': 'Alpha v1',
    })
    const store = new VectorStore(memoryAdapter())
    const manager = new VectorManager(harness.app, store)

    let failProvider = false
    const model = createModel({
      getEmbedding: async (text) => {
        if (failProvider) {
          throw new LLMAPIKeyInvalidException('Invalid API key')
        }
        return text.includes('v2') ? [0, 1, 0] : [1, 0, 0]
      },
    })

    await manager.updateVaultIndex(model, {
      chunkSize: 1000,
      excludePatterns: [],
      includePatterns: [],
    })

    harness.modifyFile('notes/a.md', 'Alpha v2')
    failProvider = true

    await expect(
      manager.updateVaultIndex(model, {
        chunkSize: 1000,
        excludePatterns: [],
        includePatterns: [],
        forceFullScan: true,
      }),
    ).rejects.toThrow(LLMAPIKeyInvalidException)

    // Existing v1 entry remains searchable after failed forceFullScan
    const resultsBeforeRecovery = await manager.performSimilaritySearch(
      [1, 0, 0],
      model,
      { minSimilarity: 0.9, limit: 5 },
    )
    expect(resultsBeforeRecovery[0]).toMatchObject({
      path: 'notes/a.md',
      content: 'Alpha v1',
    })

    // Subsequent update sees stale mtime and replaces with v2
    failProvider = false
    const recovered = await manager.updateVaultIndex(model, {
      chunkSize: 1000,
      excludePatterns: [],
      includePatterns: [],
    })
    expect(recovered.indexedFiles).toBe(1)
    const resultsAfterRecovery = await manager.performSimilaritySearch(
      [0, 1, 0],
      model,
      { minSimilarity: 0.9, limit: 5 },
    )
    expect(resultsAfterRecovery[0]).toMatchObject({
      path: 'notes/a.md',
      content: 'Alpha v2',
    })
  })

  it('removes stale vectors when an indexed note is edited to whitespace-only content', async () => {
    const harness = createEventedMockApp({
      'notes/a.md': 'Alpha v1',
    })
    const store = new VectorStore(memoryAdapter())
    const manager = new VectorManager(harness.app, store)
    const model = createModel()

    await manager.updateVaultIndex(model, {
      chunkSize: 1000,
      excludePatterns: [],
      includePatterns: [],
    })
    const index = await store.getIndex(model)
    expect(index.paths()).toEqual(['notes/a.md'])

    harness.modifyFile('notes/a.md', '   \n\n  ')
    const update = await manager.updateVaultIndex(model, {
      chunkSize: 1000,
      excludePatterns: [],
      includePatterns: [],
    })
    expect(update).toEqual({ indexedFiles: 0, failedFiles: [] })
    expect(index.paths()).toEqual([])

    // Next zero-change call should not re-read the whitespace-only note
    harness.spies.cachedRead.mockClear()
    const next = await manager.updateVaultIndex(model, {
      chunkSize: 1000,
      excludePatterns: [],
      includePatterns: [],
    })
    expect(next).toEqual({ indexedFiles: 0, failedFiles: [] })
    expect(harness.spies.cachedRead).not.toHaveBeenCalled()
  })

  it('waits for an in-flight incremental re-index to finish before resolving an overlapping search', async () => {
    const harness = createEventedMockApp({
      'notes/a.md': 'Alpha v1',
    })
    const store = new VectorStore(memoryAdapter())
    const manager = new VectorManager(harness.app, store)

    let blockInFlight = false
    let notifyBlocked = () => {}
    const blockedPromise = new Promise<void>((resolve) => {
      notifyBlocked = resolve
    })
    let releaseInFlight = () => {}
    const releasePromise = new Promise<void>((resolve) => {
      releaseInFlight = resolve
    })

    const getEmbedding = jest.fn(async (text: string) => {
      if (blockInFlight && text.includes('v2')) {
        notifyBlocked()
        await releasePromise
      }
      if (text.includes('Alpha v2')) return [0, 1, 0]
      if (text.includes('New note')) return [0, 0, 1]
      return [1, 0, 0]
    })
    const model = createModel({ getEmbedding })

    await manager.updateVaultIndex(model, {
      chunkSize: 1000,
      excludePatterns: [],
      includePatterns: [],
    })
    getEmbedding.mockClear()
    harness.spies.getMarkdownFiles.mockClear()

    harness.modifyFile('notes/a.md', 'Alpha v2')
    harness.createFile('notes/new.md', 'New note')
    blockInFlight = true

    const firstUpdate = manager.updateVaultIndex(model, {
      chunkSize: 1000,
      excludePatterns: [],
      includePatterns: [],
    })
    await blockedPromise

    // Second overlapping search arrives after firstUpdate drained dirtyPaths
    let secondResolved = false
    const secondUpdate = manager
      .updateVaultIndex(model, {
        chunkSize: 1000,
        excludePatterns: [],
        includePatterns: [],
      })
      .then((res) => {
        secondResolved = true
        return res
      })

    // Flush microtasks to verify secondUpdate does not skip ahead
    await Promise.resolve()
    await Promise.resolve()
    expect(secondResolved).toBe(false)

    releaseInFlight()
    const [firstResult, secondResult] = await Promise.all([
      firstUpdate,
      secondUpdate,
    ])
    expect(firstResult).toEqual({ indexedFiles: 2, failedFiles: [] })
    expect(secondResult).toEqual({ indexedFiles: 0, failedFiles: [] })
    expect(getEmbedding).toHaveBeenCalledTimes(2)
    expect(harness.spies.getMarkdownFiles).not.toHaveBeenCalled()

    // After secondUpdate resolves, both modified and newly created notes are searchable
    const modifiedResults = await manager.performSimilaritySearch(
      [0, 1, 0],
      model,
      { minSimilarity: 0.9, limit: 5 },
    )
    expect(modifiedResults[0]).toMatchObject({
      path: 'notes/a.md',
      content: 'Alpha v2',
    })
    const createdResults = await manager.performSimilaritySearch(
      [0, 0, 1],
      model,
      { minSimilarity: 0.9, limit: 5 },
    )
    expect(createdResults[0]).toMatchObject({
      path: 'notes/new.md',
      content: 'New note',
    })
  })

  it('retries re-queued dirty paths in an overlapping search when the first in-flight update fails', async () => {
    const harness = createEventedMockApp({
      'notes/a.md': 'Alpha v1',
    })
    const store = new VectorStore(memoryAdapter())
    const manager = new VectorManager(harness.app, store)

    let attempt = 0
    let notifyBlocked = () => {}
    const blockedPromise = new Promise<void>((resolve) => {
      notifyBlocked = resolve
    })
    let rejectFirst = (_error: Error) => {}
    const firstGate = new Promise<void>((_resolve, reject) => {
      rejectFirst = reject
    })

    const model = createModel({
      getEmbedding: async (text) => {
        if (text.includes('Alpha v2')) {
          attempt += 1
          if (attempt === 1) {
            notifyBlocked()
            await firstGate
          }
          return [0, 1, 0]
        }
        return [1, 0, 0]
      },
    })

    await manager.updateVaultIndex(model, {
      chunkSize: 1000,
      excludePatterns: [],
      includePatterns: [],
    })
    harness.spies.getMarkdownFiles.mockClear()

    harness.modifyFile('notes/a.md', 'Alpha v2')

    const firstUpdate = manager.updateVaultIndex(model, {
      chunkSize: 1000,
      excludePatterns: [],
      includePatterns: [],
    })
    await blockedPromise

    const secondUpdate = manager.updateVaultIndex(model, {
      chunkSize: 1000,
      excludePatterns: [],
      includePatterns: [],
    })

    rejectFirst(new LLMAPIKeyInvalidException('Invalid API key'))

    await expect(firstUpdate).rejects.toThrow(LLMAPIKeyInvalidException)
    const secondResult = await secondUpdate
    expect(secondResult).toEqual({ indexedFiles: 1, failedFiles: [] })
    expect(harness.spies.getMarkdownFiles).not.toHaveBeenCalled()

    const results = await manager.performSimilaritySearch([0, 1, 0], model, {
      minSimilarity: 0.9,
      limit: 5,
    })
    expect(results[0]).toMatchObject({
      path: 'notes/a.md',
      content: 'Alpha v2',
    })
  })

  it('serializes overlapping scoped and global updates and applies edits made during in-flight indexing in order', async () => {
    const harness = createEventedMockApp({
      'folder-a/a.md': 'A v1',
      'folder-b/b.md': 'B v1',
    })
    const store = new VectorStore(memoryAdapter())
    const manager = new VectorManager(harness.app, store)

    let notifyBlocked = () => {}
    const blockedPromise = new Promise<void>((resolve) => {
      notifyBlocked = resolve
    })
    let releaseFirst = () => {}
    const releaseGate = new Promise<void>((resolve) => {
      releaseFirst = resolve
    })

    const model = createModel({
      getEmbedding: async (text) => {
        if (text === 'A v2') {
          notifyBlocked()
          await releaseGate
          return [0, 1, 0]
        }
        if (text === 'A v3') return [0, 0, 1]
        if (text === 'B v2') return [0.7, 0.7, 0]
        return [1, 0, 0]
      },
    })

    await manager.updateVaultIndex(model, {
      chunkSize: 1000,
      excludePatterns: [],
      includePatterns: [],
    })
    harness.spies.getMarkdownFiles.mockClear()

    harness.modifyFile('folder-a/a.md', 'A v2')
    harness.modifyFile('folder-b/b.md', 'B v2')

    const scopedUpdate = manager.updateVaultIndex(model, {
      chunkSize: 1000,
      excludePatterns: [],
      includePatterns: [],
      scope: { files: [], folders: ['folder-a'] },
    })
    await blockedPromise

    // Edit folder-a/a.md again while scopedUpdate is still embedding A v2
    harness.modifyFile('folder-a/a.md', 'A v3')

    const globalUpdate = manager.updateVaultIndex(model, {
      chunkSize: 1000,
      excludePatterns: [],
      includePatterns: [],
    })

    releaseFirst()
    const [scopedResult, globalResult] = await Promise.all([
      scopedUpdate,
      globalUpdate,
    ])
    expect(scopedResult).toEqual({ indexedFiles: 1, failedFiles: [] })
    expect(globalResult).toEqual({ indexedFiles: 2, failedFiles: [] })
    expect(harness.spies.getMarkdownFiles).not.toHaveBeenCalled()

    // Final index must reflect A v3 (not clobbered by A v2) and B v2
    const aResults = await manager.performSimilaritySearch([0, 0, 1], model, {
      minSimilarity: 0.9,
      limit: 5,
    })
    expect(aResults[0]).toMatchObject({
      path: 'folder-a/a.md',
      content: 'A v3',
    })
    const bResults = await manager.performSimilaritySearch(
      [0.7, 0.7, 0],
      model,
      { minSimilarity: 0.9, limit: 5 },
    )
    expect(bResults[0]).toMatchObject({
      path: 'folder-b/b.md',
      content: 'B v2',
    })
  })
})
