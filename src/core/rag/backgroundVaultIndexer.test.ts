import { Notice, TAbstractFile, TFile, TFolder } from 'obsidian'

import {
  SmartComposerSettings,
  smartComposerSettingsSchema,
} from '../../settings/schema/setting.types'
import { diagnosticsBuffer } from '../../utils/diagnostics/diagnostics'
import { LLMRateLimitExceededException } from '../llm/exception'

import {
  BackgroundVaultIndexer,
  isBackgroundIndexingEnabled,
} from './backgroundVaultIndexer'

function createSettings(
  overrides: Partial<SmartComposerSettings> = {},
): SmartComposerSettings {
  const base = smartComposerSettingsSchema.parse({})
  return {
    ...base,
    providers: base.providers.map((provider) =>
      provider.id === 'openai'
        ? { ...provider, apiKey: 'sk-test-key' }
        : provider,
    ),
    embeddingModelId: 'openai/text-embedding-3-small',
    ragOptions: {
      ...base.ragOptions,
      backgroundIndexing: true,
    },
    ...overrides,
  }
}

function mockFile(path: string): TFile {
  return { path } as unknown as TFile
}

function mockFolder(path: string): TFolder {
  return { path, children: [] } as unknown as TFolder
}

async function flushMicrotasks(): Promise<void> {
  await Promise.resolve()
  await Promise.resolve()
  await Promise.resolve()
}

describe('isBackgroundIndexingEnabled', () => {
  it('defaults to disabled (opt-in) when unset', () => {
    const ragOptions = smartComposerSettingsSchema.parse({}).ragOptions
    expect(isBackgroundIndexingEnabled(ragOptions)).toBe(false)
  })

  it('respects explicit user opt-in and opt-out settings', () => {
    const base = smartComposerSettingsSchema.parse({}).ragOptions
    expect(
      isBackgroundIndexingEnabled({ ...base, backgroundIndexing: false }),
    ).toBe(false)
    expect(
      isBackgroundIndexingEnabled({ ...base, backgroundIndexing: true }),
    ).toBe(true)
  })
})

describe('BackgroundVaultIndexer', () => {
  beforeEach(() => {
    jest.useFakeTimers()
    diagnosticsBuffer.clear()
    ;(Notice as unknown as jest.Mock).mockClear()
  })

  afterEach(() => {
    jest.useRealTimers()
  })

  it('coalesces rapid edits to the same path into a single debounced incremental run', async () => {
    const settings = createSettings()
    const hasExistingIndex = jest.fn().mockResolvedValue(true)
    const runIncrementalIndex = jest
      .fn()
      .mockResolvedValue({ indexedFiles: 1, failedFiles: [] })

    const indexer = new BackgroundVaultIndexer({
      getSettings: () => settings,
      hasExistingIndex,
      runIncrementalIndex,
      debounceMs: 500,
    })

    const note = mockFile('notes/daily.md')
    indexer.onFileModify(note)
    jest.advanceTimersByTime(300)
    indexer.onFileModify(note)
    jest.advanceTimersByTime(300)
    indexer.onFileModify(note)

    // Timer has been reset on each edit, so nothing has run yet.
    expect(runIncrementalIndex).not.toHaveBeenCalled()

    jest.advanceTimersByTime(500)
    await flushMicrotasks()

    expect(hasExistingIndex).toHaveBeenCalledTimes(1)
    expect(runIncrementalIndex).toHaveBeenCalledTimes(1)
    expect(runIncrementalIndex).toHaveBeenCalledWith({
      dirtyPaths: ['notes/daily.md'],
      deletedPaths: [],
    })
    expect(indexer.hasPendingWork()).toBe(false)

    indexer.cleanup()
  })

  it('filters tracked paths against includePatterns and excludePatterns and ignores non-Markdown files', async () => {
    const settings = createSettings({
      ragOptions: {
        ...smartComposerSettingsSchema.parse({}).ragOptions,
        backgroundIndexing: true,
        includePatterns: ['notes/**'],
        excludePatterns: ['notes/archive/**'],
      },
    })
    const runIncrementalIndex = jest
      .fn()
      .mockResolvedValue({ indexedFiles: 1, failedFiles: [] })

    const indexer = new BackgroundVaultIndexer({
      getSettings: () => settings,
      hasExistingIndex: jest.fn().mockResolvedValue(true),
      runIncrementalIndex,
      debounceMs: 200,
    })

    indexer.onFileCreate(mockFile('notes/keep.md'))
    indexer.onFileCreate(mockFile('notes/archive/ignored.md'))
    indexer.onFileModify(mockFile('other/outside.md'))
    indexer.onFileModify(mockFile('notes/image.png'))
    indexer.onFileModify(mockFolder('notes/sub') as unknown as TAbstractFile)

    jest.advanceTimersByTime(200)
    await flushMicrotasks()

    expect(runIncrementalIndex).toHaveBeenCalledTimes(1)
    expect(runIncrementalIndex).toHaveBeenCalledWith({
      dirtyPaths: ['notes/keep.md'],
      deletedPaths: [],
    })

    indexer.cleanup()
  })

  it('queues deletions and renames incrementally, removing old path and indexing matched new path', async () => {
    const settings = createSettings({
      ragOptions: {
        ...smartComposerSettingsSchema.parse({}).ragOptions,
        backgroundIndexing: true,
        excludePatterns: ['archive/**'],
      },
    })
    const runIncrementalIndex = jest
      .fn()
      .mockResolvedValue({ indexedFiles: 1, failedFiles: [] })

    const indexer = new BackgroundVaultIndexer({
      getSettings: () => settings,
      hasExistingIndex: jest.fn().mockResolvedValue(true),
      runIncrementalIndex,
      debounceMs: 200,
    })

    indexer.onFileDelete(mockFile('notes/deleted.md'))
    indexer.onFileRename(mockFile('notes/renamed.md'), 'notes/original.md')
    // Renaming into an excluded folder should remove the old path without queuing the new path.
    indexer.onFileRename(mockFile('archive/moved.md'), 'notes/moved.md')

    jest.advanceTimersByTime(200)
    await flushMicrotasks()

    expect(runIncrementalIndex).toHaveBeenCalledTimes(1)
    const call = runIncrementalIndex.mock.calls[0][0]
    expect(call.dirtyPaths).toEqual(['notes/renamed.md'])
    expect(call.deletedPaths.sort()).toEqual([
      'notes/deleted.md',
      'notes/moved.md',
      'notes/original.md',
    ])

    indexer.cleanup()
  })

  it('makes zero background calls by default until explicitly enabled', async () => {
    let settings = createSettings({
      ragOptions: smartComposerSettingsSchema.parse({}).ragOptions,
    })
    const hasExistingIndex = jest.fn().mockResolvedValue(true)
    const runIncrementalIndex = jest
      .fn()
      .mockResolvedValue({ indexedFiles: 1, failedFiles: [] })

    const indexer = new BackgroundVaultIndexer({
      getSettings: () => settings,
      hasExistingIndex,
      runIncrementalIndex,
      debounceMs: 200,
    })

    indexer.onFileModify(mockFile('notes/private.md'))
    expect(indexer.hasScheduledFlush()).toBe(false)
    expect(indexer.hasPendingWork()).toBe(true)

    jest.advanceTimersByTime(1000)
    await flushMicrotasks()

    expect(hasExistingIndex).not.toHaveBeenCalled()
    expect(runIncrementalIndex).not.toHaveBeenCalled()

    // Explicitly opting in schedules and runs queued work.
    settings = createSettings({
      ragOptions: {
        ...settings.ragOptions,
        backgroundIndexing: true,
      },
    })
    indexer.onSettingsChange(settings)

    jest.advanceTimersByTime(200)
    await flushMicrotasks()

    expect(runIncrementalIndex).toHaveBeenCalledTimes(1)
    expect(runIncrementalIndex).toHaveBeenCalledWith({
      dirtyPaths: ['notes/private.md'],
      deletedPaths: [],
    })

    indexer.cleanup()
  })

  it('skips execution when embedding provider is unconfigured or no existing index exists', async () => {
    // 1. Unconfigured provider (no OpenAI API key) even when opted in
    const baseSettings = smartComposerSettingsSchema.parse({})
    const unconfiguredSettings: SmartComposerSettings = {
      ...baseSettings,
      ragOptions: {
        ...baseSettings.ragOptions,
        backgroundIndexing: true,
      },
    }
    const hasExistingIndex = jest.fn().mockResolvedValue(true)
    const runIncrementalIndex = jest.fn()

    const unconfiguredIndexer = new BackgroundVaultIndexer({
      getSettings: () => unconfiguredSettings,
      hasExistingIndex,
      runIncrementalIndex,
      debounceMs: 200,
    })

    unconfiguredIndexer.onFileModify(mockFile('notes/a.md'))
    jest.advanceTimersByTime(200)
    await flushMicrotasks()

    expect(hasExistingIndex).not.toHaveBeenCalled()
    expect(runIncrementalIndex).not.toHaveBeenCalled()
    unconfiguredIndexer.cleanup()

    // 2. Configured provider, but no existing index built yet
    const configuredSettings = createSettings()
    const noIndexCheck = jest.fn().mockResolvedValue(false)
    const indexerWithoutDb = new BackgroundVaultIndexer({
      getSettings: () => configuredSettings,
      hasExistingIndex: noIndexCheck,
      runIncrementalIndex,
      debounceMs: 200,
    })

    indexerWithoutDb.onFileModify(mockFile('notes/b.md'))
    jest.advanceTimersByTime(200)
    await flushMicrotasks()

    expect(noIndexCheck).toHaveBeenCalledWith('openai/text-embedding-3-small')
    expect(runIncrementalIndex).not.toHaveBeenCalled()
    indexerWithoutDb.cleanup()
  })

  it('suppresses Notices, logs to diagnosticsBuffer, re-queues paths, and backs off on rate limits', async () => {
    const settings = createSettings()
    let currentTime = 1000
    const runIncrementalIndex = jest
      .fn()
      .mockRejectedValueOnce(
        new LLMRateLimitExceededException('429 Too Many Requests'),
      )
      .mockResolvedValueOnce({ indexedFiles: 1, failedFiles: [] })

    const indexer = new BackgroundVaultIndexer({
      getSettings: () => settings,
      hasExistingIndex: jest.fn().mockResolvedValue(true),
      runIncrementalIndex,
      debounceMs: 100,
      baseRateLimitBackoffMs: 1000,
      maxRateLimitBackoffMs: 5000,
      now: () => currentTime,
    })

    indexer.onFileModify(mockFile('notes/rate-limited.md'))
    currentTime += 100
    jest.advanceTimersByTime(100)
    await flushMicrotasks()

    expect(runIncrementalIndex).toHaveBeenCalledTimes(1)
    expect(Notice).not.toHaveBeenCalled()
    expect(indexer.hasPendingWork()).toBe(true)

    const entries = diagnosticsBuffer.getEntries()
    expect(entries).toHaveLength(1)
    expect(entries[0].source).toBe('vector')
    expect(entries[0].category).toBe('rate_limit')

    // Should not retry before the 1000ms rate-limit backoff elapses.
    currentTime += 500
    jest.advanceTimersByTime(500)
    await flushMicrotasks()
    expect(runIncrementalIndex).toHaveBeenCalledTimes(1)

    // After backoff elapses, retries and succeeds.
    currentTime += 500
    jest.advanceTimersByTime(500)
    await flushMicrotasks()
    expect(runIncrementalIndex).toHaveBeenCalledTimes(2)
    expect(indexer.hasPendingWork()).toBe(false)
    expect(Notice).not.toHaveBeenCalled()

    indexer.cleanup()
  })

  it('marks reconciliation needed when RAG settings change without firing an unprompted re-embed', async () => {
    let settings = createSettings()
    const runIncrementalIndex = jest.fn()

    const indexer = new BackgroundVaultIndexer({
      getSettings: () => settings,
      hasExistingIndex: jest.fn().mockResolvedValue(true),
      runIncrementalIndex,
      debounceMs: 100,
    })

    indexer.markReconciled(settings.embeddingModelId)
    expect(indexer.needsReconciliation(settings.embeddingModelId)).toBe(false)

    // Changing chunkSize invalidates reconciliation without scheduling any run.
    settings = createSettings({
      ragOptions: { ...settings.ragOptions, chunkSize: 1500 },
    })
    indexer.onSettingsChange(settings)
    expect(indexer.needsReconciliation(settings.embeddingModelId)).toBe(true)

    // Re-mark reconciled and test excludePatterns, includePatterns, embeddingModelId.
    indexer.markReconciled(settings.embeddingModelId)
    settings = createSettings({
      ragOptions: { ...settings.ragOptions, excludePatterns: ['private/**'] },
    })
    indexer.onSettingsChange(settings)
    expect(indexer.needsReconciliation(settings.embeddingModelId)).toBe(true)

    indexer.markReconciled(settings.embeddingModelId)
    settings = createSettings({
      ragOptions: { ...settings.ragOptions, includePatterns: ['notes/**'] },
    })
    indexer.onSettingsChange(settings)
    expect(indexer.needsReconciliation(settings.embeddingModelId)).toBe(true)

    indexer.markReconciled(settings.embeddingModelId)
    settings = createSettings({
      embeddingModelId: 'openai/text-embedding-3-large',
    })
    indexer.onSettingsChange(settings)
    expect(indexer.needsReconciliation('openai/text-embedding-3-large')).toBe(
      true,
    )

    jest.advanceTimersByTime(1000)
    await flushMicrotasks()
    expect(runIncrementalIndex).not.toHaveBeenCalled()

    indexer.cleanup()
  })

  it('cancels pending debounce timers on cleanup', async () => {
    const settings = createSettings()
    const runIncrementalIndex = jest.fn()

    const indexer = new BackgroundVaultIndexer({
      getSettings: () => settings,
      hasExistingIndex: jest.fn().mockResolvedValue(true),
      runIncrementalIndex,
      debounceMs: 200,
    })

    indexer.onFileModify(mockFile('notes/pending.md'))
    expect(indexer.hasScheduledFlush()).toBe(true)

    indexer.cleanup()
    expect(indexer.hasScheduledFlush()).toBe(false)
    expect(indexer.hasPendingWork()).toBe(false)

    jest.advanceTimersByTime(500)
    await flushMicrotasks()
    expect(runIncrementalIndex).not.toHaveBeenCalled()
  })
})
