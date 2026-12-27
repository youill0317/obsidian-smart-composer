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
import { mapWithConcurrency } from '../../../utils/common/bounded-concurrency'
import { chunkArray } from '../../../utils/common/chunk-array'
import { yieldToEventLoop } from '../../../utils/common/yield-to-event-loop'
import { diagnosticsBuffer } from '../../../utils/diagnostics/diagnostics'
import { classifyError } from '../../../utils/diagnostics/error-classifier'
import { compileGlobPatterns, matchesAnyGlob } from '../../../utils/glob-utils'

import { MarkdownTextSplitter } from './markdownTextSplitter'
import {
  EmbeddedChunk,
  EmbeddingSearchResult,
  ModelVectorIndex,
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
const FILE_WINDOW_SIZE = 50
const FILE_READ_CONCURRENCY = 8
const YIELD_TIME_SLICE_MS = 16
const CHECKPOINT_FILE_INTERVAL = 1000
const CHECKPOINT_TIME_INTERVAL_MS = 30_000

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

  async updateVaultIndex(
    embeddingModel: EmbeddingModelClient,
    options: {
      chunkSize: number
      excludePatterns: string[]
      includePatterns: string[]
      reindexAll?: boolean
      scope?: { files: string[]; folders: string[] }
      fileWindowSize?: number
      fileReadConcurrency?: number
      checkpointFileInterval?: number
      checkpointTimeIntervalMs?: number
    },
    updateProgress?: (indexProgress: IndexProgress) => void,
  ): Promise<UpdateVaultIndexResult> {
    const errorContext = {
      providerId: embeddingModel.providerId,
      providerLabel: embeddingModel.providerLabel,
      modelId: embeddingModel.id,
    }
    const index = await this.store.getIndex(embeddingModel)
    const compiledPatterns: CompiledIndexPatterns = {
      excludeMatchers: compileGlobPatterns(options.excludePatterns),
      includeMatchers: compileGlobPatterns(options.includePatterns),
    }
    const fileWindowSize = Math.max(
      1,
      Math.trunc(options.fileWindowSize ?? FILE_WINDOW_SIZE),
    )
    const fileReadConcurrency = Math.max(
      1,
      Math.trunc(options.fileReadConcurrency ?? FILE_READ_CONCURRENCY),
    )
    const checkpointFileInterval = Math.max(
      1,
      Math.trunc(options.checkpointFileInterval ?? CHECKPOINT_FILE_INTERVAL),
    )
    const checkpointTimeIntervalMs = Math.max(
      1,
      Math.trunc(
        options.checkpointTimeIntervalMs ?? CHECKPOINT_TIME_INTERVAL_MS,
      ),
    )
    // Only remove vectors for deleted or pattern-excluded files upfront.
    // Files queued for indexing keep their existing vectors until each file's
    // replacement completes, so mid-run checkpoints never drop untouched notes.
    this.deleteStaleVectors(index, compiledPatterns)
    const filesToIndex = await this.getFilesToIndex({
      index,
      compiledPatterns,
      reindexAll: options.reindexAll,
      scope: options.reindexAll ? undefined : options.scope,
      fileReadConcurrency,
    })

    if (filesToIndex.length === 0) {
      // Validate provider readiness even when zero files need indexing so
      // missing credentials fail cleanly before query embedding runs.
      embeddingModel.validateReady?.()
      // Persists the deletions above; writes nothing if there were none.
      await this.requestSave(index, embeddingModel)
      return { indexedFiles: 0, failedFiles: [] }
    }

    const textSplitter = new MarkdownTextSplitter({
      chunkSize: options.chunkSize,
    })

    const failedFiles: RAGFailedFile[] = []
    const failedChunks: FailedChunkRecord[] = []
    let discoveredChunks = 0
    let validChunksCount = 0
    let completedChunks = 0
    let indexedFilesCount = 0
    let filesIndexedSinceCheckpoint = 0
    let lastCheckpointTime = Date.now()
    let lastYieldTime = Date.now()

    updateProgress?.({
      completedChunks: 0,
      totalChunks: 0,
      totalFiles: filesToIndex.length,
    })

    // A file's index entry is replaced only once all of its chunks are embedded,
    // so untouched, in-flight, or failed files keep their previous vectors and
    // are retried by the next update. Only active files are tracked here.
    const pendingFiles = new Map<
      string,
      { mtime: number; chunks: EmbeddedChunk[]; remaining: number }
    >()

    const backOffOptions = {
      numOfAttempts: 8,
      startingDelay: 2000,
      timeMultiple: 2,
      maxDelay: 60000,
      retry: (error: unknown) => {
        if (isRateLimitError(error)) {
          updateProgress?.({
            completedChunks,
            totalChunks: discoveredChunks,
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
            totalChunks: discoveredChunks,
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
        pendingFiles.delete(chunk.path)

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
            totalChunks: discoveredChunks,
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
              pendingFiles.delete(chunk.path)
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

    const dispatchChunkBatches = async (chunksToEmbed: PositionedChunk[]) => {
      if (chunksToEmbed.length === 0) {
        return
      }
      const batchChunks = chunkArray(chunksToEmbed, EMBEDDING_BATCH_SIZE)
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
              index.setFile(path, pending.mtime, pending.chunks)
              pendingFiles.delete(path)
              indexedFilesCount += 1
              filesIndexedSinceCheckpoint += 1
            }
          }
          if (Date.now() - lastYieldTime >= YIELD_TIME_SLICE_MS) {
            await yieldToEventLoop()
            lastYieldTime = Date.now()
          }
        },
      )

      if (
        filesIndexedSinceCheckpoint > 0 &&
        (filesIndexedSinceCheckpoint >= checkpointFileInterval ||
          Date.now() - lastCheckpointTime >= checkpointTimeIntervalMs)
      ) {
        await this.requestSave(index, embeddingModel)
        filesIndexedSinceCheckpoint = 0
        lastCheckpointTime = Date.now()
        lastYieldTime = Date.now()
      }
    }

    const batchDispatchThreshold = EMBEDDING_BATCH_SIZE * MAX_CONCURRENT_BATCHES
    const bufferedChunks: PositionedChunk[] = []

    let indexingError: unknown = null
    let saveError: Error | null = null
    try {
      for (
        let windowStart = 0;
        windowStart < filesToIndex.length;
        windowStart += fileWindowSize
      ) {
        if (windowStart > 0) {
          await yieldToEventLoop()
          lastYieldTime = Date.now()
        }

        const windowFiles = filesToIndex.slice(
          windowStart,
          windowStart + fileWindowSize,
        )

        const windowResults = await mapWithConcurrency(
          windowFiles,
          fileReadConcurrency,
          async (
            file,
          ): Promise<{
            path: string
            readSucceeded: boolean
            chunks: ContentChunk[]
          }> => {
            try {
              const fileContent = await this.app.vault.cachedRead(file)
              if (Date.now() - lastYieldTime >= YIELD_TIME_SLICE_MS) {
                await yieldToEventLoop()
                lastYieldTime = Date.now()
              }
              // Remove null bytes from the content
              // eslint-disable-next-line no-control-regex
              const sanitizedContent = fileContent.replace(/\x00/g, '')

              const fileChunks = textSplitter.splitWithLines(sanitizedContent)
              if (Date.now() - lastYieldTime >= YIELD_TIME_SLICE_MS) {
                await yieldToEventLoop()
                lastYieldTime = Date.now()
              }
              return {
                path: file.path,
                readSucceeded: true,
                chunks: fileChunks.map((chunk): ContentChunk => {
                  return {
                    path: file.path,
                    mtime: file.stat.mtime,
                    content: chunk.content,
                    metadata: {
                      startLine: chunk.startLine,
                      endLine: chunk.endLine,
                    },
                  }
                }),
              }
            } catch (error) {
              failedFiles.push({
                path: file.path,
                error: error instanceof Error ? error.message : 'Unknown error',
              })
              return { path: file.path, readSucceeded: false, chunks: [] }
            }
          },
        )

        let windowDiscoveredChunks = 0
        for (const {
          path: filePath,
          readSucceeded,
          chunks: fileChunks,
        } of windowResults) {
          if (fileChunks.length === 0) {
            if (readSucceeded) {
              index.deleteFiles([filePath])
            }
            continue
          }
          const firstChunk = fileChunks[0]
          const pending = {
            mtime: firstChunk.mtime,
            chunks: new Array<EmbeddedChunk>(fileChunks.length),
            remaining: fileChunks.length,
          }
          let fileHasInvalidChunk = false
          const fileValidChunks: PositionedChunk[] = []
          for (let position = 0; position < fileChunks.length; position++) {
            const chunk = fileChunks[position]
            windowDiscoveredChunks += 1
            if (chunk.content.length === 0) {
              const message = `Chunk content is empty in file: ${chunk.path}`
              failedChunks.push({
                path: chunk.path,
                metadata: chunk.metadata,
                error: message,
                rawError: new Error(message),
              })
              fileHasInvalidChunk = true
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
              fileHasInvalidChunk = true
              continue
            }
            fileValidChunks.push({ ...chunk, position })
          }
          if (!fileHasInvalidChunk) {
            pendingFiles.set(firstChunk.path, pending)
          }
          for (const validChunk of fileValidChunks) {
            bufferedChunks.push(validChunk)
            validChunksCount += 1
          }
        }

        if (windowDiscoveredChunks > 0) {
          discoveredChunks += windowDiscoveredChunks
          updateProgress?.({
            completedChunks,
            totalChunks: discoveredChunks,
            totalFiles: filesToIndex.length,
          })
        }

        if (bufferedChunks.length >= batchDispatchThreshold) {
          const fullBatchCount = Math.floor(
            bufferedChunks.length / EMBEDDING_BATCH_SIZE,
          )
          const chunksToEmbed = bufferedChunks.splice(
            0,
            fullBatchCount * EMBEDDING_BATCH_SIZE,
          )
          await dispatchChunkBatches(chunksToEmbed)
        }
      }

      if (failedFiles.length > 0) {
        diagnosticsBuffer.recordError({
          source: 'vector',
          category: classifyError(failedFiles[0].error).category,
          modelId: embeddingModel.id,
          message: `Failed to process ${failedFiles.length} file(s): ${failedFiles[0].error}`,
        })
      }

      if (discoveredChunks === 0) {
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

      if (validChunksCount === 0 && discoveredChunks > 0) {
        throwBatchFailure(failedChunks)
      }

      if (bufferedChunks.length > 0) {
        await dispatchChunkBatches(bufferedChunks.splice(0))
      }
    } catch (error) {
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

  async clearAllVectors(embeddingModel: EmbeddingModelClient) {
    const index = await this.store.getIndex(embeddingModel)
    index.clear()
    await this.requestSave(index, embeddingModel)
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
    fileReadConcurrency = FILE_READ_CONCURRENCY,
  }: {
    index: ModelVectorIndex
    compiledPatterns: CompiledIndexPatterns
    reindexAll?: boolean
    scope?: { files: string[]; folders: string[] }
    fileReadConcurrency?: number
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

    // Check for updated or new files with bounded read concurrency.
    const checkedFiles = await mapWithConcurrency(
      filesToIndex,
      fileReadConcurrency,
      async (file) => {
        const indexedMtime = index.getMtime(file.path)
        if (indexedMtime === undefined) {
          // File is not indexed, so we need to index it
          if (file.stat?.size === 0) {
            // Skip empty files without reading from disk
            return null
          }
          if (file.stat?.size !== undefined && file.stat.size > 0) {
            // Skip redundant pre-read; empty/null-only content is handled during window reading
            return file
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
      },
    )

    filesToIndex = checkedFiles.filter((file): file is TFile => file !== null)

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
