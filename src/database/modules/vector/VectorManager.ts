import { backOff } from 'exponential-backoff'
import { Minimatch } from 'minimatch'
import { App, EventRef, TAbstractFile, TFile, TFolder } from 'obsidian'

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

const EMBEDDING_BATCH_SIZE = 100
const MAX_CONCURRENT_BATCHES = 3
const FALLBACK_EMBEDDING_CONCURRENCY = 4
const MAX_GLOB_CACHE_ENTRIES = 32
const EMPTY_MATCHERS: Minimatch[] = []

type ModelSyncState = {
  synced: boolean
  configSignature: string
  dirtyPaths: Set<string>
  deletedPaths: Set<string>
  invalidationEpoch: number
}

function isFolder(file: TAbstractFile): file is TFolder {
  return file instanceof TFolder || 'children' in file
}

function isMarkdownPath(path: string): boolean {
  return path.toLowerCase().endsWith('.md')
}

function isMarkdownFile(file: TAbstractFile): file is TFile {
  if (isFolder(file)) {
    return false
  }
  if ('extension' in file && typeof (file as TFile).extension === 'string') {
    return (file as TFile).extension.toLowerCase() === 'md'
  }
  return isMarkdownPath(file.path)
}

function hasActiveScope(scope?: SearchScope): boolean {
  return Boolean(scope && (scope.files.length > 0 || scope.folders.length > 0))
}

function buildConfigSignature(options: {
  dimension: number
  chunkSize: number
  excludePatterns: string[]
  includePatterns: string[]
}): string {
  return JSON.stringify([
    options.dimension,
    options.chunkSize,
    options.excludePatterns,
    options.includePatterns,
  ])
}

function isFatalEmbeddingError(error: unknown): boolean {
  return (
    error instanceof LLMAPIKeyNotSetException ||
    error instanceof LLMAPIKeyInvalidException ||
    error instanceof LLMBaseUrlNotSetException ||
    error instanceof RAGSetupException
  )
}

export class VectorManager {
  private app: App
  private store: VectorStore
  private vaultEventRefs: EventRef[] = []
  private trackingVaultEvents = false
  private modelSyncStates = new Map<string, ModelSyncState>()
  private modelUpdateTails = new Map<string, Promise<void>>()
  private compiledGlobCache = new Map<string, Minimatch[]>()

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
    this.registerVaultListeners()
  }

  cleanup() {
    if (typeof this.app.vault?.offref === 'function') {
      for (const ref of this.vaultEventRefs) {
        this.app.vault.offref(ref)
      }
    }
    this.vaultEventRefs = []
    this.trackingVaultEvents = false
    this.modelSyncStates.clear()
  }

  private registerVaultListeners() {
    if (typeof this.app.vault?.on !== 'function') {
      return
    }
    this.trackingVaultEvents = true
    this.vaultEventRefs.push(
      this.app.vault.on('create', (file: TAbstractFile) => {
        if (isMarkdownFile(file)) {
          this.markDirtyPath(file.path)
        }
      }),
      this.app.vault.on('modify', (file: TAbstractFile) => {
        if (isMarkdownFile(file)) {
          this.markDirtyPath(file.path)
        }
      }),
      this.app.vault.on('delete', (file: TAbstractFile) => {
        if (isFolder(file)) {
          this.invalidateAllModels()
          return
        }
        if (isMarkdownFile(file)) {
          this.markDeletedPath(file.path)
        }
      }),
      this.app.vault.on('rename', (file: TAbstractFile, oldPath: string) => {
        if (isFolder(file)) {
          this.invalidateAllModels()
          return
        }
        if (isMarkdownPath(oldPath)) {
          this.markDeletedPath(oldPath)
        }
        if (isMarkdownFile(file)) {
          this.markDirtyPath(file.path)
        }
      }),
    )
  }

  private getOrCreateModelSyncState(modelId: string): ModelSyncState {
    let state = this.modelSyncStates.get(modelId)
    if (!state) {
      state = {
        synced: false,
        configSignature: '',
        dirtyPaths: new Set<string>(),
        deletedPaths: new Set<string>(),
        invalidationEpoch: 0,
      }
      this.modelSyncStates.set(modelId, state)
    }
    return state
  }

  private markDirtyPath(path: string) {
    for (const state of this.modelSyncStates.values()) {
      state.deletedPaths.delete(path)
      state.dirtyPaths.add(path)
    }
  }

  private markDeletedPath(path: string) {
    for (const state of this.modelSyncStates.values()) {
      state.dirtyPaths.delete(path)
      state.deletedPaths.add(path)
    }
  }

  private invalidateAllModels() {
    for (const state of this.modelSyncStates.values()) {
      state.synced = false
      state.dirtyPaths.clear()
      state.deletedPaths.clear()
      state.invalidationEpoch += 1
    }
  }

  private invalidateModel(modelId: string) {
    const state = this.modelSyncStates.get(modelId)
    if (!state) return
    state.synced = false
    state.dirtyPaths.clear()
    state.deletedPaths.clear()
    state.invalidationEpoch += 1
  }

  private getCompiledGlobMatchers(patterns: string[]): Minimatch[] {
    if (patterns.length === 0) {
      return EMPTY_MATCHERS
    }
    const key = JSON.stringify(patterns)
    const cached = this.compiledGlobCache.get(key)
    if (cached) {
      return cached
    }
    if (this.compiledGlobCache.size >= MAX_GLOB_CACHE_ENTRIES) {
      this.compiledGlobCache.clear()
    }
    const compiled = compileGlobPatterns(patterns)
    this.compiledGlobCache.set(key, compiled)
    return compiled
  }

  private getCompiledPatterns(
    excludePatterns: string[],
    includePatterns: string[],
  ): CompiledIndexPatterns {
    return {
      excludeMatchers: this.getCompiledGlobMatchers(excludePatterns),
      includeMatchers: this.getCompiledGlobMatchers(includePatterns),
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

  private async runSerializedModelUpdate<T>(
    modelId: string,
    work: () => Promise<T>,
  ): Promise<T> {
    const previous = this.modelUpdateTails.get(modelId)
    let release = () => {}
    const current = new Promise<void>((resolve) => {
      release = resolve
    })
    const tail = previous ? previous.then(() => current) : current
    this.modelUpdateTails.set(modelId, tail)

    try {
      if (previous) {
        await previous
      }
      return await work()
    } finally {
      release()
      if (this.modelUpdateTails.get(modelId) === tail) {
        this.modelUpdateTails.delete(modelId)
      }
    }
  }

  async updateVaultIndex(
    embeddingModel: EmbeddingModelClient,
    options: {
      chunkSize: number
      excludePatterns: string[]
      includePatterns: string[]
      reindexAll?: boolean
      forceFullScan?: boolean
      scope?: SearchScope
    },
    updateProgress?: (indexProgress: IndexProgress) => void,
  ): Promise<UpdateVaultIndexResult> {
    return await this.runSerializedModelUpdate(embeddingModel.id, async () =>
      this.performUpdateVaultIndex(embeddingModel, options, updateProgress),
    )
  }

  private async performUpdateVaultIndex(
    embeddingModel: EmbeddingModelClient,
    options: {
      chunkSize: number
      excludePatterns: string[]
      includePatterns: string[]
      reindexAll?: boolean
      forceFullScan?: boolean
      scope?: SearchScope
    },
    updateProgress?: (indexProgress: IndexProgress) => void,
  ): Promise<UpdateVaultIndexResult> {
    const errorContext = {
      providerId: embeddingModel.providerId,
      providerLabel: embeddingModel.providerLabel,
      modelId: embeddingModel.id,
    }
    const index = await this.store.getIndex(embeddingModel)
    const compiledPatterns = this.getCompiledPatterns(
      options.excludePatterns,
      options.includePatterns,
    )
    const configSignature = buildConfigSignature({
      dimension: embeddingModel.dimension,
      chunkSize: options.chunkSize,
      excludePatterns: options.excludePatterns,
      includePatterns: options.includePatterns,
    })
    const syncState = this.trackingVaultEvents
      ? this.getOrCreateModelSyncState(embeddingModel.id)
      : null
    const canUseIncrementalDirtyTracking =
      syncState !== null &&
      syncState.synced &&
      syncState.configSignature === configSignature &&
      !options.reindexAll &&
      !options.forceFullScan
    const scoped = hasActiveScope(options.scope)
    const canMarkSynced =
      syncState !== null &&
      !canUseIncrementalDirtyTracking &&
      (Boolean(options.reindexAll) || !scoped)
    const baselineEpoch = syncState?.invalidationEpoch ?? 0

    const requeueDirtyPaths = (paths: Iterable<string>) => {
      if (!syncState) return
      for (const path of paths) {
        if (!syncState.deletedPaths.has(path)) {
          syncState.dirtyPaths.add(path)
        }
      }
    }

    let filesToIndex: TFile[]
    if (options.reindexAll) {
      if (syncState) {
        syncState.synced = false
        syncState.dirtyPaths.clear()
        syncState.deletedPaths.clear()
      }
      filesToIndex = await this.getFilesToIndex({
        index,
        compiledPatterns,
        reindexAll: true,
      })
      index.clear()
    } else if (canUseIncrementalDirtyTracking) {
      filesToIndex = await this.reconcileDirtyPaths({
        index,
        syncState,
        compiledPatterns,
        scope: options.scope,
      })
    } else {
      if (syncState) {
        syncState.synced = false
        if (!scoped) {
          syncState.dirtyPaths.clear()
          syncState.deletedPaths.clear()
        }
      }
      this.deleteStaleVectors(index, compiledPatterns)
      filesToIndex = await this.getFilesToIndex({
        index,
        compiledPatterns,
        scope: options.scope,
      })
    }

    if (filesToIndex.length === 0) {
      // Validate provider readiness even when zero files need indexing so
      // missing credentials fail cleanly before query embedding runs.
      embeddingModel.validateReady?.()
      // Persists the deletions above; writes nothing if there were none.
      await this.requestSave(index, embeddingModel)
      if (
        canMarkSynced &&
        syncState &&
        syncState.invalidationEpoch === baselineEpoch
      ) {
        syncState.synced = true
        syncState.configSignature = configSignature
      }
      return { indexedFiles: 0, failedFiles: [] }
    }

    const textSplitter = new MarkdownTextSplitter({
      chunkSize: options.chunkSize,
    })

    const failedFiles: RAGFailedFile[] = []
    const emptyFiles: string[] = []
    const contentChunks = (
      await Promise.all(
        filesToIndex.map(async (file) => {
          try {
            const fileContent = await this.app.vault.cachedRead(file)
            // Remove null bytes from the content
            // eslint-disable-next-line no-control-regex
            const sanitizedContent = fileContent.replace(/\x00/g, '')

            const fileChunks = textSplitter.splitWithLines(sanitizedContent)
            if (fileChunks.length === 0) {
              emptyFiles.push(file.path)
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

    if (emptyFiles.length > 0) {
      index.deleteFiles(emptyFiles)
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
      if (failedFiles.length === 0 && emptyFiles.length > 0) {
        embeddingModel.validateReady?.()
        await this.requestSave(index, embeddingModel)
        if (
          canMarkSynced &&
          syncState &&
          syncState.invalidationEpoch === baselineEpoch
        ) {
          syncState.synced = true
          syncState.configSignature = configSignature
        }
        return { indexedFiles: 0, failedFiles: [] }
      }
      if (canUseIncrementalDirtyTracking) {
        requeueDirtyPaths(failedFiles.map((file) => file.path))
      }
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

    updateProgress?.({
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
        if (isRateLimitError(error)) {
          updateProgress?.({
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
      try {
        return await backOff(async () => {
          const embedding = await embeddingModel.getEmbedding(chunk.content, {
            purpose: 'document',
          })
          if (embedding.length !== embeddingModel.dimension) {
            throw new Error(
              `Embedding has ${embedding.length} dimensions, but model ${embeddingModel.id} is configured for ${embeddingModel.dimension}`,
            )
          }
          completedChunks += 1

          updateProgress?.({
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
        }, backOffOptions)
      } catch (error) {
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
      const batchFailures: FailedChunkRecord[] = []
      if (getEmbeddings) {
        try {
          const embeddings = await backOff(async () => {
            const result = await getEmbeddings(
              batchChunk.map((chunk) => chunk.content),
              { purpose: 'document' },
            )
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
          }, backOffOptions)

          completedChunks += batchChunk.length
          updateProgress?.({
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
      )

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
          const { embedded: validEmbeddingChunks, batchFailures } =
            await embedBatchWithFallback(batchChunk)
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
              if (!syncState?.deletedPaths.has(path)) {
                index.setFile(path, pending.mtime, pending.chunks)
                indexedFilesCount += 1
              }
              pendingFiles.delete(path)
            }
          }
        },
      )
    } catch (error) {
      if (canUseIncrementalDirtyTracking) {
        requeueDirtyPaths(failedFiles.map((file) => file.path))
        requeueDirtyPaths(pendingFiles.keys())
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
      try {
        await this.requestSave(index, embeddingModel)
      } catch (err) {
        if (indexingError) {
          console.error('Failed to save vector index after indexing error', err)
        } else {
          saveError = err instanceof Error ? err : new Error(String(err))
        }
      }
    }

    if (saveError) {
      if (canUseIncrementalDirtyTracking) {
        requeueDirtyPaths(failedFiles.map((file) => file.path))
        requeueDirtyPaths(pendingFiles.keys())
      }
      throw saveError
    }

    if (
      canMarkSynced &&
      syncState &&
      syncState.invalidationEpoch === baselineEpoch
    ) {
      syncState.synced = true
      syncState.configSignature = configSignature
    }

    const allFailedFiles = deduplicateFailedFiles([
      ...failedFiles,
      ...failedChunks.map(({ path, error }) => ({ path, error })),
    ])

    if (syncState && (syncState.synced || canUseIncrementalDirtyTracking)) {
      requeueDirtyPaths(allFailedFiles.map((file) => file.path))
      requeueDirtyPaths(pendingFiles.keys())
    }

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

  async clearAllVectors(embeddingModel: EmbeddingModelClient) {
    return await this.runSerializedModelUpdate(embeddingModel.id, async () => {
      const index = await this.store.getIndex(embeddingModel)
      index.clear()
      this.invalidateModel(embeddingModel.id)
      await this.requestSave(index, embeddingModel)
    })
  }

  private async reconcileDirtyPaths({
    index,
    syncState,
    compiledPatterns,
    scope,
  }: {
    index: ModelVectorIndex
    syncState: ModelSyncState
    compiledPatterns: CompiledIndexPatterns
    scope?: SearchScope
  }): Promise<TFile[]> {
    if (syncState.deletedPaths.size === 0 && syncState.dirtyPaths.size === 0) {
      return []
    }

    const matchesScope = createScopeMatcher(scope)
    const deletedToProcess: string[] = []
    for (const path of syncState.deletedPaths) {
      if (matchesScope(path)) {
        deletedToProcess.push(path)
      }
    }
    for (const path of deletedToProcess) {
      syncState.deletedPaths.delete(path)
    }
    if (deletedToProcess.length > 0) {
      index.deleteFiles(deletedToProcess)
    }

    const dirtyToProcess: string[] = []
    for (const path of syncState.dirtyPaths) {
      if (matchesScope(path)) {
        dirtyToProcess.push(path)
      }
    }
    for (const path of dirtyToProcess) {
      syncState.dirtyPaths.delete(path)
    }
    if (dirtyToProcess.length === 0) {
      return []
    }

    const stalePaths: string[] = []
    const filesToIndex: TFile[] = []
    for (const path of dirtyToProcess) {
      if (!matchesIndexPatterns(path, compiledPatterns)) {
        stalePaths.push(path)
        continue
      }
      const abstractFile = this.app.vault.getAbstractFileByPath(path)
      if (!abstractFile || !isMarkdownFile(abstractFile)) {
        stalePaths.push(path)
        continue
      }
      if (abstractFile.stat?.size === 0) {
        stalePaths.push(path)
        continue
      }
      if (abstractFile.stat?.size === undefined) {
        try {
          const fileContent = await this.app.vault.cachedRead(abstractFile)
          if (fileContent.length === 0) {
            stalePaths.push(path)
            continue
          }
        } catch {
          // Defer read error handling to the main indexing loop so it is
          // recorded and retained in dirtyPaths for retry.
        }
      }
      filesToIndex.push(abstractFile)
    }

    if (stalePaths.length > 0) {
      index.deleteFiles(stalePaths)
    }
    return filesToIndex
  }

  // Remove vectors of deleted files and of files the current include/exclude
  // patterns no longer allow, so they cannot be retrieved.
  private deleteStaleVectors(
    index: ModelVectorIndex,
    patterns: CompiledIndexPatterns,
  ) {
    index.deleteFiles(
      index
        .paths()
        .filter(
          (filePath) =>
            !this.app.vault.getAbstractFileByPath(filePath) ||
            !matchesIndexPatterns(filePath, patterns),
        ),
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
    scope?: SearchScope
  }): Promise<TFile[]> {
    const matchesScope = createScopeMatcher(scope)
    const markdownFiles = this.app.vault.getMarkdownFiles()
    if (reindexAll) {
      return markdownFiles.filter(
        (file) =>
          matchesScope(file.path) &&
          matchesIndexPatterns(file.path, compiledPatterns),
      )
    }

    // Check for updated or new files without allocating a Promise per note.
    const filesToIndex: TFile[] = []
    for (const file of markdownFiles) {
      // Same scope semantics as the similarity search; check scope before glob matching.
      if (
        !matchesScope(file.path) ||
        !matchesIndexPatterns(file.path, compiledPatterns)
      ) {
        continue
      }
      const indexedMtime = index.getMtime(file.path)
      if (indexedMtime === undefined) {
        // File is not indexed, so we need to index it
        if (file.stat?.size === 0) {
          // Skip empty files without reading from disk
          continue
        }
        const fileContent = await this.app.vault.cachedRead(file)
        if (fileContent.length === 0) {
          // Ignore empty files
          continue
        }
        filesToIndex.push(file)
        continue
      }
      if (file.stat.mtime > indexedMtime) {
        // File has changed, so we need to re-index it
        filesToIndex.push(file)
      }
    }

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
