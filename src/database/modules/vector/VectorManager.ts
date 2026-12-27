import { backOff } from 'exponential-backoff'
import { Minimatch } from 'minimatch'
import { App, TFile } from 'obsidian'

import { IndexProgress } from '../../../components/chat-view/QueryProgress'
import {
  LLMAPIKeyInvalidException,
  LLMAPIKeyNotSetException,
  LLMBaseUrlNotSetException,
} from '../../../core/llm/exception'
import {
  RAGException,
  RAGFailedFile,
  RAGSetupException,
  classifyRAGError,
  deduplicateFailedFiles,
  extractHttpStatus,
  formatProviderDisplayName,
  isRateLimitError,
} from '../../../core/rag/ragErrors'
import { VectorMetaData } from '../../../database/schema'
import {
  EmbeddingDbStats,
  EmbeddingModelClient,
  UpdateVaultIndexResult,
} from '../../../types/embedding'
import { createAbortError, isAbortError } from '../../../utils/common/abort'
import { mapWithConcurrency } from '../../../utils/common/bounded-concurrency'
import { chunkArray } from '../../../utils/common/chunk-array'
import { diagnosticsBuffer } from '../../../utils/diagnostics/diagnostics'
import { classifyError } from '../../../utils/diagnostics/error-classifier'
import { compileGlobPatterns, matchesAnyGlob } from '../../../utils/glob-utils'

import { MarkdownTextSplitter } from './markdownTextSplitter'
import {
  EmbeddedChunk,
  EmbeddingSearchResult,
  ModelVectorIndex,
  SearchScope,
  VectorStore,
  createScopeMatcher,
} from './VectorStore'

type ContentChunk = {
  path: string
  mtime: number
  content: string
  metadata: VectorMetaData
}

type PositionedChunk = ContentChunk & { position: number }

type EmbeddedPositionedChunk = EmbeddedChunk & {
  path: string
  position: number
}

type FailedChunkRecord = {
  path: string
  metadata: VectorMetaData
  error: string
  rawError?: unknown
}

type UpdateVaultIndexOptions = {
  chunkSize: number
  excludePatterns: string[]
  includePatterns: string[]
  reindexAll?: boolean
  scope?: SearchScope
}

type AttachedCaller = {
  updateProgress?: (indexProgress: IndexProgress) => void
  signal?: AbortSignal
  onAbort?: () => void
  resolve: (result: UpdateVaultIndexResult) => void
  reject: (error: unknown) => void
  settled: boolean
}

type ActiveIndexRun = {
  modelId: string
  dimension: number
  options: {
    chunkSize: number
    excludePatterns: string[]
    includePatterns: string[]
    reindexAll: boolean
    scope?: SearchScope
  }
  runController: AbortController
  callers: Set<AttachedCaller>
  lastProgress?: IndexProgress
}

type QueuedIndexOperation = {
  kind: 'index'
  embeddingModel: EmbeddingModelClient
  options: UpdateVaultIndexOptions
  updateProgress?: (indexProgress: IndexProgress) => void
  signal?: AbortSignal
  onAbort?: () => void
  resolve: (result: UpdateVaultIndexResult) => void
  reject: (error: unknown) => void
  settled: boolean
}

type QueuedClearOperation = {
  kind: 'clear'
  embeddingModel: EmbeddingModelClient
  resolve: () => void
  reject: (error: unknown) => void
  settled: boolean
}

type QueuedOperation = QueuedIndexOperation | QueuedClearOperation

type ModelCoordinatorState = {
  activeRun: ActiveIndexRun | null
  activeClear: boolean
  queue: QueuedOperation[]
}

const EMBEDDING_BATCH_SIZE = 100
const MAX_CONCURRENT_BATCHES = 3
const FALLBACK_EMBEDDING_CONCURRENCY = 4

function isFatalEmbeddingError(error: unknown): boolean {
  return (
    error instanceof LLMAPIKeyNotSetException ||
    error instanceof LLMAPIKeyInvalidException ||
    error instanceof LLMBaseUrlNotSetException ||
    error instanceof RAGSetupException
  )
}

function arraysEqual(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false
  }
  return true
}

function isFullVaultScope(scope?: SearchScope): boolean {
  return !scope || (scope.files.length === 0 && scope.folders.length === 0)
}

function scopeCovers(
  activeScope?: SearchScope,
  incomingScope?: SearchScope,
): boolean {
  if (isFullVaultScope(activeScope)) {
    return true
  }
  if (isFullVaultScope(incomingScope)) {
    return false
  }
  const activeMatcher = createScopeMatcher(activeScope)
  const incomingFiles = incomingScope?.files ?? []
  for (const file of incomingFiles) {
    if (!activeMatcher(file)) {
      return false
    }
  }
  const activeFolders = activeScope?.folders ?? []
  const incomingFolders = incomingScope?.folders ?? []
  for (const folder of incomingFolders) {
    const covered = activeFolders.some(
      (activeFolder) =>
        folder === activeFolder || folder.startsWith(`${activeFolder}/`),
    )
    if (!covered) {
      return false
    }
  }
  return true
}

function isCompatibleWithActiveRun(
  activeRun: ActiveIndexRun,
  embeddingModel: EmbeddingModelClient,
  options: UpdateVaultIndexOptions,
): boolean {
  if (options.reindexAll) {
    return false
  }
  if (activeRun.runController.signal.aborted) {
    return false
  }
  if (activeRun.dimension !== embeddingModel.dimension) {
    return false
  }
  if (activeRun.options.chunkSize !== options.chunkSize) {
    return false
  }
  if (
    !arraysEqual(activeRun.options.excludePatterns, options.excludePatterns) ||
    !arraysEqual(activeRun.options.includePatterns, options.includePatterns)
  ) {
    return false
  }
  return scopeCovers(activeRun.options.scope, options.scope)
}

function raceWithSignal<T>(
  promise: Promise<T>,
  signal: AbortSignal,
): Promise<T> {
  if (signal.aborted) {
    void promise.catch(() => {})
    return Promise.reject(createAbortError('Vault indexing aborted'))
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      void promise.catch(() => {})
      reject(createAbortError('Vault indexing aborted'))
    }
    signal.addEventListener('abort', onAbort, { once: true })
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort)
        resolve(value)
      },
      (error) => {
        signal.removeEventListener('abort', onAbort)
        reject(error instanceof Error ? error : new Error(String(error)))
      },
    )
  })
}

export class VectorManager {
  private app: App
  private store: VectorStore
  private lifecycleController = new AbortController()
  private coordinators = new Map<string, ModelCoordinatorState>()

  private async requestSave(
    index: ModelVectorIndex,
    embeddingModel?: EmbeddingModelClient,
  ) {
    try {
      await index.flush()
    } catch (error) {
      const reason = error instanceof Error ? error.message : 'Unknown error'
      const classified = classifyError(error)
      diagnosticsBuffer.recordError({
        source: 'vector',
        category: classified.category,
        modelId: embeddingModel?.id,
        message: reason,
      })
      const providerName = formatProviderDisplayName({
        providerId: embeddingModel?.providerId,
        providerLabel: embeddingModel?.providerLabel,
      })
      throw new RAGException(
        {
          code: 'save-failed',
          title: 'Failed to save vault index',
          message: `Failed to save vector index${providerName ? ` for ${providerName}` : ''}: ${reason}`,
          providerId: embeddingModel?.providerId,
          providerLabel: embeddingModel?.providerLabel,
          modelId: embeddingModel?.id,
          reason,
          canOpenSettings: false,
          canRetry: true,
        },
        error,
      )
    }
  }

  constructor(app: App, store: VectorStore) {
    this.app = app
    this.store = store
  }

  cleanup(): void {
    if (!this.lifecycleController.signal.aborted) {
      this.lifecycleController.abort()
    }
    for (const [modelId, coordinator] of this.coordinators.entries()) {
      if (coordinator.activeRun) {
        coordinator.activeRun.runController.abort()
      }
      const queued = coordinator.queue.splice(0, coordinator.queue.length)
      for (const op of queued) {
        if (op.kind === 'index' && op.signal && op.onAbort) {
          op.signal.removeEventListener('abort', op.onAbort)
        }
        if (!op.settled) {
          op.settled = true
          op.reject(createAbortError('Vault indexing aborted'))
        }
      }
      if (!coordinator.activeRun && !coordinator.activeClear) {
        this.coordinators.delete(modelId)
      }
    }
  }

  private getOrCreateCoordinator(modelId: string): ModelCoordinatorState {
    let coordinator = this.coordinators.get(modelId)
    if (!coordinator) {
      coordinator = {
        activeRun: null,
        activeClear: false,
        queue: [],
      }
      this.coordinators.set(modelId, coordinator)
    }
    return coordinator
  }

  private attachCallerToRun(
    activeRun: ActiveIndexRun,
    caller: AttachedCaller,
  ): void {
    activeRun.callers.add(caller)
    if (activeRun.lastProgress) {
      caller.updateProgress?.(activeRun.lastProgress)
    }
    if (caller.signal) {
      const onAbort = () => {
        activeRun.callers.delete(caller)
        if (!caller.settled) {
          caller.settled = true
          caller.reject(createAbortError('Vault indexing aborted'))
        }
        if (activeRun.callers.size === 0) {
          activeRun.runController.abort()
        }
      }
      caller.onAbort = onAbort
      if (caller.signal.aborted) {
        onAbort()
      } else {
        caller.signal.addEventListener('abort', onAbort, { once: true })
      }
    }
  }

  private startIndexRun(
    coordinator: ModelCoordinatorState,
    embeddingModel: EmbeddingModelClient,
    options: UpdateVaultIndexOptions,
    initialCaller: AttachedCaller,
  ): void {
    const runController = new AbortController()
    const activeRun: ActiveIndexRun = {
      modelId: embeddingModel.id,
      dimension: embeddingModel.dimension,
      options: {
        chunkSize: options.chunkSize,
        excludePatterns: [...options.excludePatterns],
        includePatterns: [...options.includePatterns],
        reindexAll: Boolean(options.reindexAll),
        scope: options.scope
          ? {
              files: [...options.scope.files],
              folders: [...options.scope.folders],
            }
          : undefined,
      },
      runController,
      callers: new Set(),
    }
    coordinator.activeRun = activeRun

    const onLifecycleAbort = () => {
      runController.abort()
    }
    if (this.lifecycleController.signal.aborted) {
      runController.abort()
    } else {
      this.lifecycleController.signal.addEventListener(
        'abort',
        onLifecycleAbort,
        { once: true },
      )
    }

    this.attachCallerToRun(activeRun, initialCaller)

    const emitProgress = (progress: IndexProgress) => {
      activeRun.lastProgress = progress
      for (const caller of activeRun.callers) {
        caller.updateProgress?.(progress)
      }
    }

    void this.executeUpdateVaultIndex(
      embeddingModel,
      options,
      emitProgress,
      runController.signal,
    ).then(
      (result) => {
        this.lifecycleController.signal.removeEventListener(
          'abort',
          onLifecycleAbort,
        )
        const callers = [...activeRun.callers]
        activeRun.callers.clear()
        for (const caller of callers) {
          if (caller.signal && caller.onAbort) {
            caller.signal.removeEventListener('abort', caller.onAbort)
          }
          if (!caller.settled) {
            caller.settled = true
            caller.resolve(result)
          }
        }
        if (coordinator.activeRun === activeRun) {
          coordinator.activeRun = null
        }
        this.drainQueue(embeddingModel.id)
      },
      (error) => {
        this.lifecycleController.signal.removeEventListener(
          'abort',
          onLifecycleAbort,
        )
        const callers = [...activeRun.callers]
        activeRun.callers.clear()
        for (const caller of callers) {
          if (caller.signal && caller.onAbort) {
            caller.signal.removeEventListener('abort', caller.onAbort)
          }
          if (!caller.settled) {
            caller.settled = true
            caller.reject(error)
          }
        }
        if (coordinator.activeRun === activeRun) {
          coordinator.activeRun = null
        }
        this.drainQueue(embeddingModel.id)
      },
    )
  }

  private startClearOperation(
    coordinator: ModelCoordinatorState,
    embeddingModel: EmbeddingModelClient,
    resolve: () => void,
    reject: (error: unknown) => void,
  ): void {
    coordinator.activeClear = true
    void this.executeClearAllVectors(embeddingModel).then(
      () => {
        coordinator.activeClear = false
        resolve()
        this.drainQueue(embeddingModel.id)
      },
      (error) => {
        coordinator.activeClear = false
        reject(error)
        this.drainQueue(embeddingModel.id)
      },
    )
  }

  private drainQueue(modelId: string): void {
    const coordinator = this.coordinators.get(modelId)
    if (!coordinator || coordinator.activeRun || coordinator.activeClear) {
      return
    }

    while (coordinator.queue.length > 0) {
      const next = coordinator.queue.shift()
      if (!next || next.settled) {
        continue
      }
      if (next.kind === 'index' && next.signal && next.onAbort) {
        next.signal.removeEventListener('abort', next.onAbort)
      }
      if (
        this.lifecycleController.signal.aborted ||
        (next.kind === 'index' && next.signal?.aborted)
      ) {
        next.settled = true
        next.reject(createAbortError('Vault indexing aborted'))
        continue
      }

      if (next.kind === 'clear') {
        next.settled = true
        this.startClearOperation(
          coordinator,
          next.embeddingModel,
          next.resolve,
          next.reject,
        )
        return
      }

      const initialCaller: AttachedCaller = {
        updateProgress: next.updateProgress,
        signal: next.signal,
        resolve: next.resolve,
        reject: next.reject,
        settled: false,
      }
      next.settled = true
      this.startIndexRun(
        coordinator,
        next.embeddingModel,
        next.options,
        initialCaller,
      )

      const startedRun = coordinator.activeRun
      if (startedRun) {
        while (coordinator.queue.length > 0) {
          const head = coordinator.queue[0]
          if (head.settled) {
            coordinator.queue.shift()
            continue
          }
          if (
            head.kind !== 'index' ||
            !isCompatibleWithActiveRun(
              startedRun,
              head.embeddingModel,
              head.options,
            )
          ) {
            break
          }
          coordinator.queue.shift()
          if (head.signal && head.onAbort) {
            head.signal.removeEventListener('abort', head.onAbort)
          }
          if (head.signal?.aborted) {
            head.settled = true
            head.reject(createAbortError('Vault indexing aborted'))
            continue
          }
          head.settled = true
          this.attachCallerToRun(startedRun, {
            updateProgress: head.updateProgress,
            signal: head.signal,
            resolve: head.resolve,
            reject: head.reject,
            settled: false,
          })
        }
      }
      return
    }

    if (
      !coordinator.activeRun &&
      !coordinator.activeClear &&
      coordinator.queue.length === 0
    ) {
      this.coordinators.delete(modelId)
    }
  }

  async performSimilaritySearch(
    queryVector: number[],
    embeddingModel: EmbeddingModelClient,
    options: {
      minSimilarity: number
      limit: number
      scope?: {
        files: string[]
        folders: string[]
      }
    },
  ): Promise<EmbeddingSearchResult[]> {
    const index = await this.store.getIndex(embeddingModel)
    return index.search(queryVector, options)
  }

  updateVaultIndex(
    embeddingModel: EmbeddingModelClient,
    options: UpdateVaultIndexOptions,
    updateProgress?: (indexProgress: IndexProgress) => void,
    signal?: AbortSignal,
  ): Promise<UpdateVaultIndexResult> {
    if (this.lifecycleController.signal.aborted || signal?.aborted) {
      return Promise.reject(createAbortError('Vault indexing aborted'))
    }

    const coordinator = this.getOrCreateCoordinator(embeddingModel.id)

    return new Promise<UpdateVaultIndexResult>((resolve, reject) => {
      if (
        coordinator.activeRun &&
        isCompatibleWithActiveRun(
          coordinator.activeRun,
          embeddingModel,
          options,
        )
      ) {
        this.attachCallerToRun(coordinator.activeRun, {
          updateProgress,
          signal,
          resolve,
          reject,
          settled: false,
        })
        return
      }

      if (!coordinator.activeRun && !coordinator.activeClear) {
        this.startIndexRun(coordinator, embeddingModel, options, {
          updateProgress,
          signal,
          resolve,
          reject,
          settled: false,
        })
        return
      }

      const queuedOp: QueuedIndexOperation = {
        kind: 'index',
        embeddingModel,
        options,
        updateProgress,
        signal,
        resolve,
        reject,
        settled: false,
      }
      if (signal) {
        const onAbort = () => {
          const idx = coordinator.queue.indexOf(queuedOp)
          if (idx !== -1) {
            coordinator.queue.splice(idx, 1)
          }
          if (!queuedOp.settled) {
            queuedOp.settled = true
            queuedOp.reject(createAbortError('Vault indexing aborted'))
          }
        }
        queuedOp.onAbort = onAbort
        signal.addEventListener('abort', onAbort, { once: true })
      }
      coordinator.queue.push(queuedOp)
    })
  }

  private async executeUpdateVaultIndex(
    embeddingModel: EmbeddingModelClient,
    options: UpdateVaultIndexOptions,
    updateProgress: (indexProgress: IndexProgress) => void,
    runSignal: AbortSignal,
  ): Promise<UpdateVaultIndexResult> {
    if (runSignal.aborted) {
      throw createAbortError('Vault indexing aborted')
    }
    const errorContext = {
      providerId: embeddingModel.providerId,
      providerLabel: embeddingModel.providerLabel,
      modelId: embeddingModel.id,
    }
    const index = await this.store.getIndex(embeddingModel)
    if (runSignal.aborted) {
      throw createAbortError('Vault indexing aborted')
    }
    const compiledPatterns: CompiledIndexPatterns = {
      excludeMatchers: compileGlobPatterns(options.excludePatterns),
      includeMatchers: compileGlobPatterns(options.includePatterns),
    }
    let filesToIndex: TFile[]
    let stalePaths: string[]
    if (options.reindexAll) {
      filesToIndex = await this.getFilesToIndex({
        index,
        compiledPatterns,
        reindexAll: true,
      })
      if (runSignal.aborted) {
        throw createAbortError('Vault indexing aborted')
      }
      const filesToIndexPathSet = new Set(filesToIndex.map((file) => file.path))
      stalePaths = index
        .paths()
        .filter((filePath) => !filesToIndexPathSet.has(filePath))
    } else {
      stalePaths = this.getStaleVectorPaths(index, compiledPatterns)
      filesToIndex = await this.getFilesToIndex({
        index,
        compiledPatterns,
        scope: options.scope,
      })
      if (runSignal.aborted) {
        throw createAbortError('Vault indexing aborted')
      }
    }

    if (filesToIndex.length === 0) {
      // Validate provider readiness even when zero files need indexing so
      // missing credentials fail cleanly before query embedding runs.
      embeddingModel.validateReady?.()
      if (runSignal.aborted) {
        throw createAbortError('Vault indexing aborted')
      }
      if (options.reindexAll) {
        index.clear()
      } else if (stalePaths.length > 0) {
        index.deleteFiles(stalePaths)
      }
      // Persists the deletions above; writes nothing if there were none.
      await this.requestSave(index, embeddingModel)
      return { indexedFiles: 0, failedFiles: [] }
    }

    const textSplitter = new MarkdownTextSplitter({
      chunkSize: options.chunkSize,
    })

    const failedFiles: RAGFailedFile[] = []
    const emptyFilePaths: string[] = []
    const contentChunks = (
      await Promise.all(
        filesToIndex.map(async (file) => {
          if (runSignal.aborted) {
            return []
          }
          try {
            const fileContent = await this.app.vault.cachedRead(file)
            if (runSignal.aborted) {
              return []
            }
            // Remove null bytes from the content
            // eslint-disable-next-line no-control-regex
            const sanitizedContent = fileContent.replace(/\x00/g, '')

            const fileChunks = textSplitter.splitWithLines(sanitizedContent)
            if (fileChunks.length === 0) {
              emptyFilePaths.push(file.path)
              return []
            }
            return fileChunks.map((chunk): ContentChunk => {
              return {
                path: file.path,
                mtime: file.stat.mtime,
                content: chunk.content,
                metadata: {
                  startLine: chunk.startLine,
                  endLine: chunk.endLine,
                },
              }
            })
          } catch (error) {
            failedFiles.push({
              path: file.path,
              error: error instanceof Error ? error.message : 'Unknown error',
            })
            return [] // Return empty array for failed files
          }
        }),
      )
    ).flat()

    if (runSignal.aborted) {
      throw createAbortError('Vault indexing aborted')
    }

    if (failedFiles.length > 0) {
      diagnosticsBuffer.recordError({
        source: 'vector',
        category: classifyError(failedFiles[0].error).category,
        modelId: embeddingModel.id,
        message: `Failed to process ${failedFiles.length} file(s): ${failedFiles[0].error}`,
      })
    }
    if (contentChunks.length === 0) {
      const uniqueFailed = deduplicateFailedFiles(failedFiles)
      const primaryReason =
        uniqueFailed[0]?.error ?? 'No indexable text chunks produced'
      throw new RAGException(
        classifyRAGError(new Error(primaryReason), {
          ...errorContext,
          failedFiles: uniqueFailed,
        }),
      )
    }

    updateProgress({
      completedChunks: 0,
      totalChunks: contentChunks.length,
      totalFiles: filesToIndex.length,
    })

    let completedChunks = 0
    let indexedFilesCount = 0
    // A file is stored only once all of its chunks are embedded, so a file
    // with a failed chunk stays unindexed and is retried by the next update.
    const pendingFiles = new Map<
      string,
      { mtime: number; chunks: EmbeddedChunk[]; remaining: number }
    >()
    const positions = contentChunks.map((chunk) => {
      const pending = pendingFiles.get(chunk.path) ?? {
        mtime: chunk.mtime,
        chunks: [],
        remaining: 0,
      }
      pendingFiles.set(chunk.path, pending)
      return pending.remaining++
    })
    const failedChunks: FailedChunkRecord[] = []
    const validChunks: PositionedChunk[] = []
    for (let i = 0; i < contentChunks.length; i++) {
      const chunk = contentChunks[i]
      if (chunk.content.length === 0) {
        const message = `Chunk content is empty in file: ${chunk.path}`
        failedChunks.push({
          path: chunk.path,
          metadata: chunk.metadata,
          error: message,
          rawError: new Error(message),
        })
        continue
      }
      if (chunk.content.includes('\x00')) {
        // this should never happen because we remove null bytes from the content
        const message = `Chunk content contains null bytes in file: ${chunk.path}`
        failedChunks.push({
          path: chunk.path,
          metadata: chunk.metadata,
          error: message,
          rawError: new Error(message),
        })
        continue
      }
      validChunks.push({ ...chunk, position: positions[i] })
    }

    const backOffOptions = {
      numOfAttempts: 8,
      startingDelay: 2000,
      timeMultiple: 2,
      maxDelay: 60000,
      retry: (error: unknown) => {
        if (runSignal.aborted || isAbortError(error)) {
          return false
        }
        if (isRateLimitError(error)) {
          updateProgress({
            completedChunks,
            totalChunks: contentChunks.length,
            totalFiles: filesToIndex.length,
            waitingForRateLimit: true,
          })
          return true
        }
        return false
      },
    }

    const throwBatchFailure = (batchFailures: FailedChunkRecord[]): never => {
      const allFailedFiles = deduplicateFailedFiles([
        ...failedFiles,
        ...batchFailures.map(({ path, error }) => ({ path, error })),
      ])
      const representativeError =
        batchFailures.find((item) => isRateLimitError(item.rawError))
          ?.rawError ??
        batchFailures.find(
          (item) => extractHttpStatus(item.rawError) !== undefined,
        )?.rawError ??
        batchFailures[0]?.rawError ??
        new Error(
          'All chunks in batch failed to embed. Stopping indexing process.',
        )
      throw new RAGException(
        classifyRAGError(representativeError, {
          ...errorContext,
          failedFiles: allFailedFiles,
        }),
        representativeError,
      )
    }

    const embedChunkSingle = async (
      chunk: PositionedChunk,
      batchFailures: FailedChunkRecord[],
    ): Promise<EmbeddedPositionedChunk | null> => {
      if (runSignal.aborted) {
        throw createAbortError('Vault indexing aborted')
      }
      try {
        return await raceWithSignal(
          backOff(async () => {
            if (runSignal.aborted) {
              throw createAbortError('Vault indexing aborted')
            }
            const embedding = await embeddingModel.getEmbedding(chunk.content, {
              purpose: 'document',
            })
            if (runSignal.aborted) {
              throw createAbortError('Vault indexing aborted')
            }
            if (embedding.length !== embeddingModel.dimension) {
              throw new Error(
                `Embedding has ${embedding.length} dimensions, but model ${embeddingModel.id} is configured for ${embeddingModel.dimension}`,
              )
            }
            completedChunks += 1

            updateProgress({
              completedChunks,
              totalChunks: contentChunks.length,
              totalFiles: filesToIndex.length,
            })

            return {
              path: chunk.path,
              position: chunk.position,
              content: chunk.content,
              embedding,
              metadata: chunk.metadata,
            }
          }, backOffOptions),
          runSignal,
        )
      } catch (error) {
        if (runSignal.aborted || isAbortError(error)) {
          throw isAbortError(error)
            ? error
            : createAbortError('Vault indexing aborted')
        }
        // Every chunk would fail the same way until settings change
        if (isFatalEmbeddingError(error)) {
          throw error
        }
        const record: FailedChunkRecord = {
          path: chunk.path,
          metadata: chunk.metadata,
          error: error instanceof Error ? error.message : 'Unknown error',
          rawError: error,
        }
        failedChunks.push(record)
        batchFailures.push(record)

        return null
      }
    }

    const getEmbeddings = embeddingModel.getEmbeddings
    const embedBatchWithFallback = async (
      batchChunk: PositionedChunk[],
    ): Promise<{
      embedded: EmbeddedPositionedChunk[]
      batchFailures: FailedChunkRecord[]
    }> => {
      if (runSignal.aborted) {
        throw createAbortError('Vault indexing aborted')
      }
      const batchFailures: FailedChunkRecord[] = []
      if (getEmbeddings) {
        try {
          const embeddings = await raceWithSignal(
            backOff(async () => {
              if (runSignal.aborted) {
                throw createAbortError('Vault indexing aborted')
              }
              const result = await getEmbeddings(
                batchChunk.map((chunk) => chunk.content),
                { purpose: 'document' },
              )
              if (runSignal.aborted) {
                throw createAbortError('Vault indexing aborted')
              }
              if (result.length !== batchChunk.length) {
                throw new Error(
                  `Embedding count mismatch: expected ${batchChunk.length}, got ${result.length}`,
                )
              }
              for (const embedding of result) {
                if (embedding.length !== embeddingModel.dimension) {
                  throw new Error(
                    `Embedding has ${embedding.length} dimensions, but model ${embeddingModel.id} is configured for ${embeddingModel.dimension}`,
                  )
                }
              }
              return result
            }, backOffOptions),
            runSignal,
          )

          if (runSignal.aborted) {
            throw createAbortError('Vault indexing aborted')
          }

          completedChunks += batchChunk.length
          updateProgress({
            completedChunks,
            totalChunks: contentChunks.length,
            totalFiles: filesToIndex.length,
          })

          return {
            embedded: batchChunk.map((chunk, i) => ({
              path: chunk.path,
              position: chunk.position,
              content: chunk.content,
              embedding: embeddings[i],
              metadata: chunk.metadata,
            })),
            batchFailures,
          }
        } catch (error) {
          if (runSignal.aborted || isAbortError(error)) {
            throw isAbortError(error)
              ? error
              : createAbortError('Vault indexing aborted')
          }
          if (isFatalEmbeddingError(error)) {
            throw error
          }
          if (isRateLimitError(error)) {
            const errorMessage =
              error instanceof Error ? error.message : 'Unknown error'
            for (const chunk of batchChunk) {
              const record: FailedChunkRecord = {
                path: chunk.path,
                metadata: chunk.metadata,
                error: errorMessage,
                rawError: error,
              }
              failedChunks.push(record)
              batchFailures.push(record)
            }
            return { embedded: [], batchFailures }
          }
          // Fall back to per-chunk calls so one bad chunk or single-input server
          // does not fail healthy chunks in the batch.
        }
      }

      const embeddingChunks = await mapWithConcurrency(
        batchChunk,
        FALLBACK_EMBEDDING_CONCURRENCY,
        (chunk) => embedChunkSingle(chunk, batchFailures),
        { shouldContinue: () => !runSignal.aborted },
      )

      if (runSignal.aborted) {
        throw createAbortError('Vault indexing aborted')
      }

      return {
        embedded: embeddingChunks.filter(
          (chunk): chunk is EmbeddedPositionedChunk => chunk !== null,
        ),
        batchFailures,
      }
    }

    const batchChunks = chunkArray(validChunks, EMBEDDING_BATCH_SIZE)

    let indexingError: unknown = null
    let saveError: Error | null = null
    try {
      if (validChunks.length === 0 && contentChunks.length > 0) {
        throwBatchFailure(failedChunks)
      }

      await mapWithConcurrency(
        batchChunks,
        MAX_CONCURRENT_BATCHES,
        async (batchChunk) => {
          if (runSignal.aborted) {
            throw createAbortError('Vault indexing aborted')
          }
          const { embedded: validEmbeddingChunks, batchFailures } =
            await embedBatchWithFallback(batchChunk)
          if (runSignal.aborted) {
            throw createAbortError('Vault indexing aborted')
          }
          // If all chunks in this batch failed, stop processing and surface structured error
          if (validEmbeddingChunks.length === 0 && batchChunk.length > 0) {
            throwBatchFailure(batchFailures)
          }
          for (const { path, position, ...chunk } of validEmbeddingChunks) {
            const pending = pendingFiles.get(path)
            if (!pending) continue
            pending.chunks[position] = chunk
            pending.remaining -= 1
            if (pending.remaining === 0) {
              index.setFile(path, pending.mtime, pending.chunks)
              pendingFiles.delete(path)
              indexedFilesCount += 1
            }
          }
        },
        { shouldContinue: () => !runSignal.aborted },
      )

      if (runSignal.aborted) {
        throw createAbortError('Vault indexing aborted')
      }

      const pathsToDelete = [...stalePaths, ...emptyFilePaths]
      if (pathsToDelete.length > 0) {
        index.deleteFiles(pathsToDelete)
      }
    } catch (error) {
      if (runSignal.aborted || isAbortError(error)) {
        const abortError = isAbortError(error)
          ? error
          : createAbortError('Vault indexing aborted')
        indexingError = abortError
        throw abortError
      }
      const classified = classifyError(error)
      diagnosticsBuffer.recordError({
        source: 'vector',
        category: classified.category,
        modelId: embeddingModel.id,
        message: error instanceof Error ? error.message : 'Unknown error',
      })
      indexingError = error
      throw error
    } finally {
      if (
        !runSignal.aborted ||
        (indexedFilesCount > 0 && index.hasDirtyShards)
      ) {
        try {
          await this.requestSave(index, embeddingModel)
        } catch (err) {
          if (indexingError) {
            console.error(
              'Failed to save vector index after indexing error',
              err,
            )
          } else {
            saveError = err instanceof Error ? err : new Error(String(err))
          }
        }
      }
    }

    if (saveError) {
      throw saveError
    }

    const allFailedFiles = deduplicateFailedFiles([
      ...failedFiles,
      ...failedChunks.map(({ path, error }) => ({ path, error })),
    ])

    if (allFailedFiles.length > 0) {
      const representativeError =
        failedChunks.find((item) => isRateLimitError(item.rawError))
          ?.rawError ??
        failedChunks.find(
          (item) => extractHttpStatus(item.rawError) !== undefined,
        )?.rawError ??
        failedChunks[0]?.rawError ??
        new Error(allFailedFiles[0].error)

      const errorSummary = classifyRAGError(representativeError, {
        ...errorContext,
        failedFiles: allFailedFiles,
      })

      return {
        indexedFiles: indexedFilesCount,
        failedFiles: allFailedFiles,
        errorSummary,
      }
    }

    return {
      indexedFiles: indexedFilesCount,
      failedFiles: [],
    }
  }

  clearAllVectors(embeddingModel: EmbeddingModelClient): Promise<void> {
    if (this.lifecycleController.signal.aborted) {
      return Promise.reject(createAbortError('Vector index clear aborted'))
    }
    const coordinator = this.getOrCreateCoordinator(embeddingModel.id)
    return new Promise<void>((resolve, reject) => {
      if (!coordinator.activeRun && !coordinator.activeClear) {
        this.startClearOperation(coordinator, embeddingModel, resolve, reject)
        return
      }
      coordinator.queue.push({
        kind: 'clear',
        embeddingModel,
        resolve,
        reject,
        settled: false,
      })
    })
  }

  private async executeClearAllVectors(embeddingModel: EmbeddingModelClient) {
    const index = await this.store.getIndex(embeddingModel)
    index.clear()
    await this.requestSave(index, embeddingModel)
  }

  // Identify vectors of deleted files and of files the current include/exclude
  // patterns no longer allow, so they can be removed once indexing completes.
  private getStaleVectorPaths(
    index: ModelVectorIndex,
    patterns: CompiledIndexPatterns,
  ): string[] {
    return index
      .paths()
      .filter(
        (filePath) =>
          !this.app.vault.getAbstractFileByPath(filePath) ||
          !matchesIndexPatterns(filePath, patterns),
      )
  }

  private async getFilesToIndex({
    index,
    compiledPatterns,
    reindexAll,
    scope,
  }: {
    index: ModelVectorIndex
    compiledPatterns: CompiledIndexPatterns
    reindexAll?: boolean
    scope?: { files: string[]; folders: string[] }
  }): Promise<TFile[]> {
    const matchesScope = createScopeMatcher(scope)
    let filesToIndex = this.app.vault
      .getMarkdownFiles()
      // Same scope semantics as the similarity search; check scope before glob matching.
      .filter(
        (file) =>
          matchesScope(file.path) &&
          matchesIndexPatterns(file.path, compiledPatterns),
      )

    if (reindexAll) {
      return filesToIndex
    }

    // Check for updated or new files
    filesToIndex = await Promise.all(
      filesToIndex.map(async (file) => {
        const indexedMtime = index.getMtime(file.path)
        if (indexedMtime === undefined) {
          // File is not indexed, so we need to index it
          if (file.stat?.size === 0) {
            // Skip empty files without reading from disk
            return null
          }
          const fileContent = await this.app.vault.cachedRead(file)
          if (fileContent.length === 0) {
            // Ignore empty files
            return null
          }
          return file
        }
        const outOfDate = file.stat.mtime > indexedMtime
        if (outOfDate) {
          // File has changed, so we need to re-index it
          return file
        }
        return null
      }),
    ).then((files) => files.filter(Boolean) as TFile[])

    return filesToIndex
  }

  async getEmbeddingStats(): Promise<EmbeddingDbStats[]> {
    return await this.store.getStats()
  }
}

type CompiledIndexPatterns = {
  excludeMatchers: Minimatch[]
  includeMatchers: Minimatch[]
}

function matchesIndexPatterns(
  filePath: string,
  { excludeMatchers, includeMatchers }: CompiledIndexPatterns,
): boolean {
  if (matchesAnyGlob(filePath, excludeMatchers)) {
    return false
  }
  return (
    includeMatchers.length === 0 || matchesAnyGlob(filePath, includeMatchers)
  )
}
