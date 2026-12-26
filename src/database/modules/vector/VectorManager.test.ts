import { App, TFile } from 'obsidian'

import {
  LLMAPIKeyInvalidException,
  LLMAPIKeyNotSetException,
  LLMBaseUrlNotSetException,
  LLMRateLimitExceededException,
} from '../../../core/llm/exception'
import { RAGException, RAGSetupException } from '../../../core/rag/ragErrors'
import { EmbeddingModelClient } from '../../../types/embedding'

import {
  MAX_BREADCRUMB_LENGTH,
  VectorManager,
  formatBreadcrumb,
  formatEmbeddingInput,
} from './VectorManager'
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

describe('VectorManager contextual breadcrumb embeddings', () => {
  it('passes heading-only <breadcrumb>\\n<content> to single getEmbedding without vault paths or filenames while storing raw content and metadata.headings', async () => {
    const introPadding = 'Overview context for the roadmap document. '.repeat(8)
    const noteContent = [
      '# Roadmap',
      introPadding,
      '## Backend',
      'Backend service boundaries and storage architecture notes. '.repeat(5),
      '### Caching Layer',
      'Use an in-memory LRU cache with TTL eviction.',
    ].join('\n')

    const app = createMockApp({
      'PrivateClients/SecretFolder/Design Spec.md': noteContent,
    })
    const store = new VectorStore(memoryAdapter())
    const manager = new VectorManager(app, store)

    const getEmbeddingMock = jest.fn(async (_text: string) => [1, 0, 0])
    const model = createModel({
      getEmbedding: getEmbeddingMock,
      getEmbeddings: undefined,
    })

    await manager.updateVaultIndex(model, {
      chunkSize: 250,
      excludePatterns: [],
      includePatterns: [],
    })

    const embeddedInputs = getEmbeddingMock.mock.calls.map(([text]) => text)
    expect(embeddedInputs).toContain(
      'Roadmap > Backend > Caching Layer\n### Caching Layer\nUse an in-memory LRU cache with TTL eviction.',
    )
    for (const input of embeddedInputs) {
      expect(input).not.toContain('PrivateClients')
      expect(input).not.toContain('SecretFolder')
      expect(input).not.toContain('Design Spec')
    }

    const index = await store.getIndex(model)
    const results = index.search([1, 0, 0], { minSimilarity: 0, limit: 10 })
    const cachingChunk = results.find((r) =>
      r.content.includes('Use an in-memory LRU cache'),
    )
    expect(cachingChunk).toBeDefined()
    expect(cachingChunk?.content).toBe(
      '### Caching Layer\nUse an in-memory LRU cache with TTL eviction.',
    )
    expect(cachingChunk?.metadata).toEqual({
      startLine: 5,
      endLine: 6,
      headings: ['Roadmap', 'Backend', 'Caching Layer'],
    })
  })

  it('passes heading-only contextualized inputs to batch getEmbeddings and keeps raw content when no headings exist', async () => {
    const noteContent = [
      '# Release Plan',
      'High-level release milestones and sign-off criteria for Q4. '.repeat(5),
      '## Rollout',
      'Enable feature flag for 10% of users first.',
    ].join('\n')

    const app = createMockApp({
      'Engineering/Q4/Launch.md': noteContent,
      'Personal/Scratchpad.md': 'Plain note without any headings.',
    })
    const store = new VectorStore(memoryAdapter())
    const manager = new VectorManager(app, store)

    const getEmbeddingMock = jest.fn()
    const getEmbeddingsMock = jest.fn(async (texts: string[]) =>
      texts.map(() => [0, 1, 0]),
    )
    const model = createModel({
      getEmbedding: getEmbeddingMock,
      getEmbeddings: getEmbeddingsMock,
    })

    await manager.updateVaultIndex(model, {
      chunkSize: 250,
      excludePatterns: [],
      includePatterns: [],
    })

    expect(getEmbeddingMock).not.toHaveBeenCalled()
    expect(getEmbeddingsMock).toHaveBeenCalledTimes(1)
    const batchInputs = getEmbeddingsMock.mock.calls[0][0]
    expect(batchInputs).toContain(
      'Release Plan > Rollout\n## Rollout\nEnable feature flag for 10% of users first.',
    )
    expect(batchInputs).toContain('Plain note without any headings.')
    for (const input of batchInputs) {
      expect(input).not.toContain('Engineering')
      expect(input).not.toContain('Launch')
      expect(input).not.toContain('Personal')
      expect(input).not.toContain('Scratchpad')
    }

    const index = await store.getIndex(model)
    const results = index.search([0, 1, 0], { minSimilarity: 0, limit: 10 })
    const rolloutChunk = results.find((r) =>
      r.content.includes('Enable feature flag'),
    )
    expect(rolloutChunk?.content).toBe(
      '## Rollout\nEnable feature flag for 10% of users first.',
    )
    expect(rolloutChunk?.metadata).toEqual({
      startLine: 3,
      endLine: 4,
      headings: ['Release Plan', 'Rollout'],
    })
  })

  it('truncates overly long heading breadcrumbs to a bounded character budget', () => {
    const deepHeadings = Array.from(
      { length: 10 },
      (_, idx) =>
        `Very Long Section Heading Number ${idx + 1} With Extra Words`,
    )

    const breadcrumb = formatBreadcrumb(deepHeadings)
    expect(breadcrumb.length).toBeLessThanOrEqual(MAX_BREADCRUMB_LENGTH)
    expect(
      breadcrumb.startsWith('Very Long Section Heading Number 1 With Extra'),
    ).toBe(true)

    const input = formatEmbeddingInput(deepHeadings, 'Chunk body')
    const [prefix, body] = input.split('\n')
    expect(prefix.length).toBeLessThanOrEqual(MAX_BREADCRUMB_LENGTH)
    expect(body).toBe('Chunk body')
  })

  it('ranks nested section chunks higher when queries reference enclosing parent heading terms', async () => {
    const app = createMockApp({
      'Projects/Apollo/Architecture.md': [
        '# Apollo Storage',
        'Storage overview and capacity planning details for the cluster. '.repeat(
          5,
        ),
        '## Migration',
        'Run the backfill script during off-peak hours.',
      ].join('\n'),
      'Personal/Journal.md': [
        '# Daily Log',
        'Daily notes and general reminders for the week ahead. '.repeat(5),
        '## Chores',
        'Run the backfill script during off-peak hours.',
      ].join('\n'),
    })
    const store = new VectorStore(memoryAdapter())
    const manager = new VectorManager(app, store)

    const bagOfWordsEmbed = (text: string): number[] => {
      const lower = text.toLowerCase()
      return [
        lower.includes('apollo') || lower.includes('storage') ? 1 : 0,
        lower.includes('migration') ? 1 : 0,
        lower.includes('backfill') ? 1 : 0,
      ]
    }

    const model = createModel({
      getEmbedding: async (text) => bagOfWordsEmbed(text),
      getEmbeddings: async (texts) => texts.map(bagOfWordsEmbed),
    })

    await manager.updateVaultIndex(model, {
      chunkSize: 250,
      excludePatterns: [],
      includePatterns: [],
    })

    const queryVector = bagOfWordsEmbed('Apollo storage migration backfill')
    const results = await manager.performSimilaritySearch(queryVector, model, {
      minSimilarity: 0.1,
      limit: 20,
    })

    const bodyResults = results.filter((r) =>
      r.content.includes('Run the backfill script'),
    )
    expect(bodyResults).toHaveLength(2)
    expect(bodyResults[0].path).toBe('Projects/Apollo/Architecture.md')
    expect(bodyResults[0].similarity).toBeGreaterThan(bodyResults[1].similarity)
  })

  it('preserves existing v1 indexed notes without re-embedding unchanged files on incremental update', async () => {
    const adapter = memoryAdapter()
    const model = createModel()

    // Seed an existing v1 index on disk (chunks without metadata.headings)
    const initialIndex = await new VectorStore(adapter).getIndex(model)
    initialIndex.setFile('notes/existing.md', 1000, [
      {
        content: 'Existing v1 chunk content',
        metadata: { startLine: 1, endLine: 1 },
        embedding: [1, 0, 0],
      },
    ])
    await initialIndex.flush()

    const app = createMockApp({
      'notes/existing.md': '# Existing\nExisting v1 chunk content',
      'notes/new.md': '# Fresh Note\n## Details\nNew note body.',
    })
    const upgradedStore = new VectorStore(adapter)
    const manager = new VectorManager(app, upgradedStore)

    const getEmbeddingsMock = jest.fn(async (texts: string[]) =>
      texts.map(() => [0, 1, 0]),
    )
    const upgradedModel = createModel({
      getEmbedding: jest.fn(async () => [0, 1, 0]),
      getEmbeddings: getEmbeddingsMock,
    })

    const result = await manager.updateVaultIndex(upgradedModel, {
      chunkSize: 250,
      excludePatterns: [],
      includePatterns: [],
    })

    // Only the new file should be embedded; the existing v1 note stays intact.
    expect(result.indexedFiles).toBe(1)
    expect(getEmbeddingsMock).toHaveBeenCalledTimes(1)
    const embeddedTexts = getEmbeddingsMock.mock.calls[0][0]
    expect(embeddedTexts.every((t) => !t.includes('Existing'))).toBe(true)

    const existingResults = await manager.performSimilaritySearch(
      [1, 0, 0],
      upgradedModel,
      { minSimilarity: 0.5, limit: 5 },
    )
    expect(existingResults).toMatchObject([
      {
        path: 'notes/existing.md',
        content: 'Existing v1 chunk content',
        metadata: { startLine: 1, endLine: 1 },
      },
    ])

    const newResults = await manager.performSimilaritySearch(
      [0, 1, 0],
      upgradedModel,
      { minSimilarity: 0.5, limit: 5 },
    )
    expect(newResults).toMatchObject([
      {
        path: 'notes/new.md',
        metadata: { headings: ['Fresh Note'] },
      },
    ])
  })
})
