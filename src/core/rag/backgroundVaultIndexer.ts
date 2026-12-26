import { Platform, TAbstractFile } from 'obsidian'

import {
  CompiledIndexPatterns,
  compileIndexPatterns,
  matchesIndexPatterns,
} from '../../database/modules/vector/VectorManager'
import {
  SearchScope,
  createScopeMatcher,
} from '../../database/modules/vector/VectorStore'
import { SmartComposerSettings } from '../../settings/schema/setting.types'
import { UpdateVaultIndexResult } from '../../types/embedding'
import { diagnosticsBuffer } from '../../utils/diagnostics/diagnostics'
import { classifyError } from '../../utils/diagnostics/error-classifier'

import { getEmbeddingProviderReadiness } from './embeddingProvider'
import { RAGException, isRateLimitError } from './ragErrors'

export const DEFAULT_BACKGROUND_INDEX_DEBOUNCE_MS = 5000
export const DEFAULT_RATE_LIMIT_BACKOFF_MS = 30_000
export const DEFAULT_MAX_RATE_LIMIT_BACKOFF_MS = 300_000

export function isBackgroundIndexingEnabled(
  ragOptions: SmartComposerSettings['ragOptions'],
  isMobile: boolean = Platform.isMobile,
): boolean {
  return ragOptions.backgroundIndexing ?? !isMobile
}

export function isMarkdownPath(filePath: string): boolean {
  return filePath.toLowerCase().endsWith('.md')
}

function isMarkdownFile(file: TAbstractFile): boolean {
  if ('children' in file) {
    return false
  }
  return isMarkdownPath(file.path)
}

function areStringArraysEqual(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false
  }
  return true
}

function isRateLimitFailure(error: unknown): boolean {
  if (isRateLimitError(error)) {
    return true
  }
  return error instanceof RAGException && error.summary.code === 'rate-limit'
}

export type QueuedIndexPaths = {
  dirtyPaths: string[]
  deletedPaths: string[]
}

export type BackgroundVaultIndexerOptions = {
  getSettings: () => SmartComposerSettings
  hasExistingIndex: (modelId: string) => Promise<boolean>
  runIncrementalIndex: (
    paths: QueuedIndexPaths,
  ) => Promise<UpdateVaultIndexResult>
  debounceMs?: number
  baseRateLimitBackoffMs?: number
  maxRateLimitBackoffMs?: number
  now?: () => number
  isMobile?: () => boolean
}

export class BackgroundVaultIndexer {
  private readonly getSettings: () => SmartComposerSettings
  private readonly hasExistingIndex: (modelId: string) => Promise<boolean>
  private readonly runIncrementalIndex: (
    paths: QueuedIndexPaths,
  ) => Promise<UpdateVaultIndexResult>
  private readonly debounceMs: number
  private readonly baseRateLimitBackoffMs: number
  private readonly maxRateLimitBackoffMs: number
  private readonly now: () => number
  private readonly isMobile: () => boolean

  private dirtyPaths = new Set<string>()
  private pendingDeletes = new Set<string>()
  private reconciledModels = new Set<string>()
  private compiledPatterns: CompiledIndexPatterns
  private lastSettingsSnapshot: {
    embeddingModelId: string
    chunkSize: number
    excludePatterns: string[]
    includePatterns: string[]
  }

  private debounceTimer: ReturnType<typeof setTimeout> | null = null
  private isFlushing = false
  private disposed = false
  private consecutiveRateLimits = 0
  private backoffUntilMs = 0

  constructor(options: BackgroundVaultIndexerOptions) {
    this.getSettings = options.getSettings
    this.hasExistingIndex = options.hasExistingIndex
    this.runIncrementalIndex = options.runIncrementalIndex
    this.debounceMs = options.debounceMs ?? DEFAULT_BACKGROUND_INDEX_DEBOUNCE_MS
    this.baseRateLimitBackoffMs =
      options.baseRateLimitBackoffMs ?? DEFAULT_RATE_LIMIT_BACKOFF_MS
    this.maxRateLimitBackoffMs =
      options.maxRateLimitBackoffMs ?? DEFAULT_MAX_RATE_LIMIT_BACKOFF_MS
    this.now = options.now ?? (() => Date.now())
    this.isMobile = options.isMobile ?? (() => Platform.isMobile)

    const settings = this.getSettings()
    this.compiledPatterns = compileIndexPatterns(
      settings.ragOptions.excludePatterns,
      settings.ragOptions.includePatterns,
    )
    this.lastSettingsSnapshot = {
      embeddingModelId: settings.embeddingModelId,
      chunkSize: settings.ragOptions.chunkSize,
      excludePatterns: [...settings.ragOptions.excludePatterns],
      includePatterns: [...settings.ragOptions.includePatterns],
    }
  }

  isEnabled(settings: SmartComposerSettings = this.getSettings()): boolean {
    return isBackgroundIndexingEnabled(settings.ragOptions, this.isMobile())
  }

  hasPendingWork(): boolean {
    return this.dirtyPaths.size > 0 || this.pendingDeletes.size > 0
  }

  hasScheduledFlush(): boolean {
    return this.debounceTimer !== null
  }

  needsReconciliation(modelId: string): boolean {
    return !this.reconciledModels.has(modelId)
  }

  snapshotQueue(scope?: SearchScope): QueuedIndexPaths {
    const matchesScope = createScopeMatcher(scope)
    const dirtyPaths: string[] = []
    const deletedPaths: string[] = []

    for (const filePath of this.dirtyPaths) {
      if (matchesScope(filePath)) {
        dirtyPaths.push(filePath)
      }
    }
    for (const filePath of this.pendingDeletes) {
      if (matchesScope(filePath)) {
        deletedPaths.push(filePath)
      }
    }

    return { dirtyPaths, deletedPaths }
  }

  consumeQueuedPaths(scope?: SearchScope): QueuedIndexPaths {
    const consumed = this.snapshotQueue(scope)
    this.clearProcessedPaths(consumed)
    return consumed
  }

  clearProcessedPaths(paths: Partial<QueuedIndexPaths>): void {
    for (const filePath of paths.dirtyPaths ?? []) {
      this.dirtyPaths.delete(filePath)
    }
    for (const filePath of paths.deletedPaths ?? []) {
      this.pendingDeletes.delete(filePath)
    }
    if (!this.hasPendingWork()) {
      this.cancelScheduledFlush()
    }
  }

  markReconciled(
    modelId: string,
    clearPaths?: Partial<QueuedIndexPaths>,
  ): void {
    this.reconciledModels.add(modelId)
    if (clearPaths) {
      this.clearProcessedPaths(clearPaths)
    }
  }

  requeuePaths(paths: Partial<QueuedIndexPaths>): void {
    if (this.disposed) return
    for (const filePath of paths.dirtyPaths ?? []) {
      if (!this.pendingDeletes.has(filePath)) {
        this.dirtyPaths.add(filePath)
      }
    }
    for (const filePath of paths.deletedPaths ?? []) {
      if (!this.dirtyPaths.has(filePath)) {
        this.pendingDeletes.add(filePath)
      }
    }
  }

  onFileCreate(file: TAbstractFile): void {
    if (this.disposed || !isMarkdownFile(file)) return
    this.pendingDeletes.delete(file.path)
    if (!matchesIndexPatterns(file.path, this.compiledPatterns)) return
    this.dirtyPaths.add(file.path)
    this.scheduleFlush()
  }

  onFileModify(file: TAbstractFile): void {
    if (this.disposed || !isMarkdownFile(file)) return
    this.pendingDeletes.delete(file.path)
    if (!matchesIndexPatterns(file.path, this.compiledPatterns)) return
    this.dirtyPaths.add(file.path)
    this.scheduleFlush()
  }

  onFileDelete(file: TAbstractFile): void {
    if (this.disposed || !isMarkdownFile(file)) return
    this.dirtyPaths.delete(file.path)
    this.pendingDeletes.add(file.path)
    this.scheduleFlush()
  }

  onFileRename(file: TAbstractFile, oldPath: string): void {
    if (this.disposed) return
    let changed = false

    if (isMarkdownPath(oldPath)) {
      this.dirtyPaths.delete(oldPath)
      this.pendingDeletes.add(oldPath)
      changed = true
    }

    if (isMarkdownFile(file)) {
      this.pendingDeletes.delete(file.path)
      if (matchesIndexPatterns(file.path, this.compiledPatterns)) {
        this.dirtyPaths.add(file.path)
        changed = true
      }
    }

    if (changed) {
      this.scheduleFlush()
    }
  }

  onSettingsChange(newSettings: SmartComposerSettings): void {
    if (this.disposed) return

    const prev = this.lastSettingsSnapshot
    const modelChanged = prev.embeddingModelId !== newSettings.embeddingModelId
    const chunkSizeChanged = prev.chunkSize !== newSettings.ragOptions.chunkSize
    const excludeChanged = !areStringArraysEqual(
      prev.excludePatterns,
      newSettings.ragOptions.excludePatterns,
    )
    const includeChanged = !areStringArraysEqual(
      prev.includePatterns,
      newSettings.ragOptions.includePatterns,
    )

    if (excludeChanged || includeChanged) {
      this.compiledPatterns = compileIndexPatterns(
        newSettings.ragOptions.excludePatterns,
        newSettings.ragOptions.includePatterns,
      )
    }

    if (chunkSizeChanged || excludeChanged || includeChanged) {
      this.reconciledModels.clear()
    } else if (modelChanged) {
      this.reconciledModels.delete(newSettings.embeddingModelId)
    }

    if (modelChanged) {
      this.consecutiveRateLimits = 0
      this.backoffUntilMs = 0
    }

    this.lastSettingsSnapshot = {
      embeddingModelId: newSettings.embeddingModelId,
      chunkSize: newSettings.ragOptions.chunkSize,
      excludePatterns: [...newSettings.ragOptions.excludePatterns],
      includePatterns: [...newSettings.ragOptions.includePatterns],
    }

    if (!this.isEnabled(newSettings)) {
      this.cancelScheduledFlush()
    } else if (this.hasPendingWork() && !this.hasScheduledFlush()) {
      this.scheduleFlush()
    }
  }

  cleanup(): void {
    this.disposed = true
    this.cancelScheduledFlush()
    this.dirtyPaths.clear()
    this.pendingDeletes.clear()
    this.reconciledModels.clear()
  }

  private cancelScheduledFlush(): void {
    if (this.debounceTimer !== null) {
      clearTimeout(this.debounceTimer)
      this.debounceTimer = null
    }
  }

  private scheduleFlush(delayMs?: number): void {
    if (this.disposed || !this.isEnabled()) return
    this.cancelScheduledFlush()
    const remainingBackoff = Math.max(0, this.backoffUntilMs - this.now())
    const effectiveDelay = Math.max(
      delayMs ?? this.debounceMs,
      remainingBackoff,
    )
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = null
      void this.flushBackground()
    }, effectiveDelay)
  }

  private applyRateLimitBackoff(): number {
    this.consecutiveRateLimits += 1
    const delay = Math.min(
      this.baseRateLimitBackoffMs * 2 ** (this.consecutiveRateLimits - 1),
      this.maxRateLimitBackoffMs,
    )
    this.backoffUntilMs = this.now() + delay
    return delay
  }

  private async flushBackground(): Promise<void> {
    if (this.disposed || !this.hasPendingWork()) {
      return
    }

    const settings = this.getSettings()
    if (!this.isEnabled(settings)) {
      return
    }

    if (this.isFlushing) {
      this.scheduleFlush()
      return
    }

    const remainingBackoff = this.backoffUntilMs - this.now()
    if (remainingBackoff > 0) {
      this.scheduleFlush(remainingBackoff)
      return
    }

    const readiness = getEmbeddingProviderReadiness(settings)
    if (!readiness.ready) {
      return
    }

    this.isFlushing = true
    let retryDelayMs: number | null = null

    try {
      const modelId = settings.embeddingModelId
      const exists = await this.hasExistingIndex(modelId)
      if (this.disposed || !exists || !this.hasPendingWork()) {
        return
      }

      const batch = this.consumeQueuedPaths()
      if (batch.dirtyPaths.length === 0 && batch.deletedPaths.length === 0) {
        return
      }

      try {
        const result = await this.runIncrementalIndex(batch)
        if (this.disposed) {
          return
        }

        if (result.failedFiles.length > 0) {
          this.requeuePaths({
            dirtyPaths: result.failedFiles.map((file) => file.path),
          })
          const summaryMessage =
            result.errorSummary?.message ??
            result.failedFiles[0]?.error ??
            'Background indexing failed for some files'
          diagnosticsBuffer.recordError({
            source: 'vector',
            category:
              result.errorSummary?.code === 'rate-limit'
                ? 'rate_limit'
                : classifyError(summaryMessage).category,
            modelId,
            message: `Background indexing: ${summaryMessage}`,
          })
          if (result.errorSummary?.code === 'rate-limit') {
            retryDelayMs = this.applyRateLimitBackoff()
          }
        } else {
          this.consecutiveRateLimits = 0
          this.backoffUntilMs = 0
        }
      } catch (error) {
        if (this.disposed) {
          return
        }

        this.requeuePaths(batch)
        const classified = classifyError(error)
        const message =
          error instanceof RAGException
            ? error.summary.message
            : error instanceof Error
              ? error.message
              : 'Unknown background indexing error'
        diagnosticsBuffer.recordError({
          source: 'vector',
          category: isRateLimitFailure(error)
            ? 'rate_limit'
            : classified.category,
          modelId,
          message: `Background indexing: ${message}`,
        })

        if (isRateLimitFailure(error)) {
          retryDelayMs = this.applyRateLimitBackoff()
        }
      }
    } catch (error) {
      if (!this.disposed) {
        const classified = classifyError(error)
        diagnosticsBuffer.recordError({
          source: 'vector',
          category: classified.category,
          modelId: settings.embeddingModelId,
          message: `Background indexing: ${error instanceof Error ? error.message : 'Unknown error'}`,
        })
      }
    } finally {
      this.isFlushing = false
      if (!this.disposed && retryDelayMs !== null && this.hasPendingWork()) {
        this.scheduleFlush(retryDelayMs)
      }
    }
  }
}
