import { backOff } from 'exponential-backoff'
import { RecursiveCharacterTextSplitter } from 'langchain/text_splitter'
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
import { chunkArray } from '../../../utils/common/chunk-array'
import { diagnosticsBuffer } from '../../../utils/diagnostics/diagnostics'
import { classifyError } from '../../../utils/diagnostics/error-classifier'
import { compileGlobPatterns, matchesAnyGlob } from '../../../utils/glob-utils'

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
      excludePaths?: string[]
    },
  ): Promise<EmbeddingSearchResult[]> {
    const index = await this.store.getIndex(embeddingModel)
    return index.search(queryVector, options)
  }

  async findRelatedChunks(
    filePath: string,
    embeddingModel: { id: string; dimension: number },
    options: {
      minSimilarity: number
      limit: number
      scope?: {
        files: string[]
        folders: string[]
      }
    },
  ): Promise<{
    results: EmbeddingSearchResult[]
    status: 'indexed' | 'stale' | 'unindexed' | 'empty-index'
    indexedFileCount: number
    indexedChunkCount: number
  }> {
    const index = await this.store.getIndex(embeddingModel)
    const indexedFileCount = index.fileCount
    const indexedChunkCount = index.chunkCount
    if (indexedChunkCount === 0) {
      return {
        results: [],
        status: 'empty-index',
        indexedFileCount,
        indexedChunkCount,
      }
    }

    const indexedMtime = index.getMtime(filePath)
    if (indexedMtime === undefined) {
      return {
        results: [],
        status: 'unindexed',
        indexedFileCount,
        indexedChunkCount,
      }
    }

    const file = this.app.vault.getFileByPath(filePath)
    const status = file && file.stat.mtime > indexedMtime ? 'stale' : 'indexed'

    const results = index.findRelatedByFile(filePath, options)
    return {
      results,
      status,
      indexedFileCount,
      indexedChunkCount,
    }
  }

  async getIndexStatus(
    embeddingModel: { id: string; dimension: number },
    options: {
      excludePatterns: string[]
      includePatterns: string[]
      scope?: { files: string[]; folders: string[] }
    },
  ): Promise<{
    indexedFileCount: number
    indexedChunkCount: number
    staleCount: number
    unindexedCount: number
  }> {
    const index = await this.store.getIndex(embeddingModel)
    const indexedFileCount = index.fileCount
    const indexedChunkCount = index.chunkCount
    const matchesScope = createScopeMatcher(options.scope)
    const compiledPatterns: CompiledIndexPatterns = {
      excludeMatchers: compileGlobPatterns(options.excludePatterns),
      includeMatchers: compileGlobPatterns(options.includePatterns),
    }
    const candidateFiles = this.app.vault
      .getMarkdownFiles()
      .filter(
        (file) =>
          matchesScope(file.path) &&
          matchesIndexPatterns(file.path, compiledPatterns),
      )

    let staleCount = 0
    let unindexedCount = 0
    for (const file of candidateFiles) {
      const indexedMtime = index.getMtime(file.path)
      if (indexedMtime === undefined) {
        if (file.stat.size > 0) {
          unindexedCount += 1
        }
      } else if (file.stat.mtime > indexedMtime) {
        staleCount += 1
      }
    }

    return {
      indexedFileCount,
      indexedChunkCount,
      staleCount,
      unindexedCount,
    }
  }

  async updateVaultIndex(
    embeddingModel: EmbeddingModelClient,
    options: {
      chunkSize: number
      excludePatterns: string[]
      includePatterns: string[]
      reindexAll?: boolean
      scope?: { files: string[]; folders: string[] }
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
    let filesToIndex: TFile[]
    if (options.reindexAll) {
      filesToIndex = await this.getFilesToIndex({
        index,
        compiledPatterns,
        reindexAll: true,
      })
      index.clear()
    } else {
      this.deleteStaleVectors(index, compiledPatterns)
      filesToIndex = await this.getFilesToIndex({
        index,
        compiledPatterns,
        scope: options.scope,
      })
      index.deleteFiles(filesToIndex.map((file) => file.path))
    }

    if (filesToIndex.length === 0) {
      // Validate provider readiness even when zero files need indexing so
      // missing credentials fail cleanly before query embedding runs.
      embeddingModel.validateReady?.()
      // Persists the deletions above; writes nothing if there were none.
      await this.requestSave(index, embeddingModel)
      return { indexedFiles: 0, failedFiles: [] }
    }

    const textSplitter = RecursiveCharacterTextSplitter.fromLanguage(
      'markdown',
      {
        chunkSize: options.chunkSize,
        // TODO: Use token-based chunking after migrating to WebAssembly-based tiktoken
        // Current token counting method is too slow for practical use
        // lengthFunction: async (text) => {
        //   return await tokenCount(text)
        // },
      },
    )

    const failedFiles: RAGFailedFile[] = []
    const contentChunks = (
      await Promise.all(
        filesToIndex.map(async (file) => {
          try {
            const fileContent = await this.app.vault.cachedRead(file)
            // Remove null bytes from the content
            // eslint-disable-next-line no-control-regex
            const sanitizedContent = fileContent.replace(/\x00/g, '')

            const fileDocuments = await textSplitter.createDocuments([
              sanitizedContent,
            ])
            return fileDocuments.map((chunk): ContentChunk => {
              return {
                path: file.path,
                mtime: file.stat.mtime,
                content: chunk.pageContent,
                metadata: {
                  startLine: chunk.metadata.loc.lines.from as number,
                  endLine: chunk.metadata.loc.lines.to as number,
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

      const embeddingChunks: (EmbeddedPositionedChunk | null)[] = new Array(
        batchChunk.length,
      )
      let nextChunkIndex = 0
      let fallbackAborted = false
      const workerCount = Math.min(
        FALLBACK_EMBEDDING_CONCURRENCY,
        batchChunk.length,
      )
      await Promise.all(
        Array.from({ length: workerCount }, async () => {
          while (!fallbackAborted && nextChunkIndex < batchChunk.length) {
            const currentIndex = nextChunkIndex++
            try {
              embeddingChunks[currentIndex] = await embedChunkSingle(
                batchChunk[currentIndex],
                batchFailures,
              )
            } catch (error) {
              fallbackAborted = true
              throw error
            }
          }
        }),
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

      let nextBatchIndex = 0
      let aborted = false
      const batchWorkerCount = Math.min(
        MAX_CONCURRENT_BATCHES,
        batchChunks.length,
      )
      await Promise.all(
        Array.from({ length: batchWorkerCount }, async () => {
          while (!aborted && nextBatchIndex < batchChunks.length) {
            const batchChunk = batchChunks[nextBatchIndex++]
            try {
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
                }
              }
            } catch (error) {
              aborted = true
              throw error
            }
          }
        }),
      )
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
