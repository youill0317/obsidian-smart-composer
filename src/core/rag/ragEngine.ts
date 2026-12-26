import { QueryProgressState } from '../../components/chat-view/QueryProgress'
import { VectorManager } from '../../database/modules/vector/VectorManager'
import { SelectEmbedding } from '../../database/schema'
import { SmartComposerSettings } from '../../settings/schema/setting.types'
import {
  EmbeddingModelClient,
  UpdateVaultIndexResult,
} from '../../types/embedding'

import {
  BackgroundVaultIndexer,
  QueuedIndexPaths,
} from './backgroundVaultIndexer'
import { getEmbeddingModelClient } from './embedding'
import { validateEmbeddingProviderSetup } from './embeddingProvider'

function areStringArraysEqual(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false
  }
  return true
}

function isUnscoped(scope?: { files: string[]; folders: string[] }): boolean {
  return !scope || (scope.files.length === 0 && scope.folders.length === 0)
}

// TODO: do we really need this class? It seems like unnecessary abstraction.
export class RAGEngine {
  private settings: SmartComposerSettings
  private vectorManager: VectorManager | null = null
  private embeddingModel: EmbeddingModelClient | null = null
  private backgroundIndexer: BackgroundVaultIndexer | null = null
  private localReconciledModels = new Set<string>()

  constructor(
    settings: SmartComposerSettings,
    vectorManager: VectorManager,
    backgroundIndexer?: BackgroundVaultIndexer,
  ) {
    this.settings = settings
    this.vectorManager = vectorManager
    this.backgroundIndexer = backgroundIndexer ?? null
    this.embeddingModel = this.createEmbeddingModelClient(settings)
  }

  cleanup() {
    this.embeddingModel = null
    this.vectorManager = null
    this.backgroundIndexer = null
    this.localReconciledModels.clear()
  }

  // TODO: use addSettingsChangeListener
  setSettings(settings: SmartComposerSettings) {
    const prev = this.settings
    this.settings = settings
    this.embeddingModel = this.createEmbeddingModelClient(settings)

    if (this.backgroundIndexer) {
      this.backgroundIndexer.onSettingsChange(settings)
      return
    }

    const chunkSizeChanged =
      prev.ragOptions.chunkSize !== settings.ragOptions.chunkSize
    const excludeChanged = !areStringArraysEqual(
      prev.ragOptions.excludePatterns,
      settings.ragOptions.excludePatterns,
    )
    const includeChanged = !areStringArraysEqual(
      prev.ragOptions.includePatterns,
      settings.ragOptions.includePatterns,
    )
    if (chunkSizeChanged || excludeChanged || includeChanged) {
      this.localReconciledModels.clear()
    } else if (prev.embeddingModelId !== settings.embeddingModelId) {
      this.localReconciledModels.delete(settings.embeddingModelId)
    }
  }

  private createEmbeddingModelClient(
    settings: SmartComposerSettings,
  ): EmbeddingModelClient | null {
    try {
      return getEmbeddingModelClient({
        settings,
        embeddingModelId: settings.embeddingModelId,
      })
    } catch (error) {
      console.warn(
        `Failed to initialize embedding model "${settings.embeddingModelId}":`,
        error,
      )
      return null
    }
  }

  private ensureEmbeddingModelReady(): EmbeddingModelClient {
    validateEmbeddingProviderSetup(
      this.settings,
      this.settings.embeddingModelId,
    )
    if (!this.embeddingModel) {
      this.embeddingModel = getEmbeddingModelClient({
        settings: this.settings,
        embeddingModelId: this.settings.embeddingModelId,
      })
    }
    return this.embeddingModel
  }

  async updateVaultIndex(
    options: {
      reindexAll: boolean
      scope?: { files: string[]; folders: string[] }
    } = {
      reindexAll: false,
    },
    onQueryProgressChange?: (queryProgress: QueryProgressState) => void,
  ): Promise<UpdateVaultIndexResult> {
    const embeddingModel = this.ensureEmbeddingModelReady()
    if (!this.vectorManager) {
      return { indexedFiles: 0, failedFiles: [] }
    }

    const unscoped = isUnscoped(options.scope)
    const preSnapshot = this.backgroundIndexer?.snapshotQueue(options.scope)

    const result = await this.vectorManager.updateVaultIndex(
      embeddingModel,
      {
        chunkSize: this.settings.ragOptions.chunkSize,
        excludePatterns: this.settings.ragOptions.excludePatterns,
        includePatterns: this.settings.ragOptions.includePatterns,
        reindexAll: options.reindexAll,
        scope: options.scope,
      },
      (indexProgress) => {
        onQueryProgressChange?.({
          type: 'indexing',
          indexProgress,
        })
      },
    )

    if (this.backgroundIndexer) {
      if (unscoped) {
        this.backgroundIndexer.markReconciled(embeddingModel.id, preSnapshot)
      } else if (preSnapshot) {
        this.backgroundIndexer.clearProcessedPaths(preSnapshot)
      }
      if (result.failedFiles.length > 0) {
        this.backgroundIndexer.requeuePaths({
          dirtyPaths: result.failedFiles.map((file) => file.path),
        })
      }
    } else if (unscoped) {
      this.localReconciledModels.add(embeddingModel.id)
    }

    return result
  }

  async updateIncrementalIndex(
    paths: QueuedIndexPaths,
    onQueryProgressChange?: (queryProgress: QueryProgressState) => void,
  ): Promise<UpdateVaultIndexResult> {
    const embeddingModel = this.ensureEmbeddingModelReady()
    if (!this.vectorManager) {
      return { indexedFiles: 0, failedFiles: [] }
    }
    return await this.vectorManager.updateIncrementalIndex(
      embeddingModel,
      {
        chunkSize: this.settings.ragOptions.chunkSize,
        excludePatterns: this.settings.ragOptions.excludePatterns,
        includePatterns: this.settings.ragOptions.includePatterns,
        dirtyPaths: paths.dirtyPaths,
        deletedPaths: paths.deletedPaths,
      },
      (indexProgress) => {
        onQueryProgressChange?.({
          type: 'indexing',
          indexProgress,
        })
      },
    )
  }

  private async flushQueuedPathsForQuery(
    embeddingModel: EmbeddingModelClient,
    queued: QueuedIndexPaths,
    onQueryProgressChange?: (queryProgress: QueryProgressState) => void,
  ): Promise<void> {
    if (!this.vectorManager) {
      return
    }
    try {
      const result = await this.vectorManager.updateIncrementalIndex(
        embeddingModel,
        {
          chunkSize: this.settings.ragOptions.chunkSize,
          excludePatterns: this.settings.ragOptions.excludePatterns,
          includePatterns: this.settings.ragOptions.includePatterns,
          dirtyPaths: queued.dirtyPaths,
          deletedPaths: queued.deletedPaths,
        },
        (indexProgress) => {
          onQueryProgressChange?.({
            type: 'indexing',
            indexProgress,
          })
        },
      )
      if (result.failedFiles.length > 0) {
        this.backgroundIndexer?.requeuePaths({
          dirtyPaths: result.failedFiles.map((file) => file.path),
        })
      }
    } catch (error) {
      this.backgroundIndexer?.requeuePaths(queued)
      throw error
    }
  }

  async processQuery({
    query,
    scope,
    onQueryProgressChange,
  }: {
    query: string
    scope?: {
      files: string[]
      folders: string[]
    }
    onQueryProgressChange?: (queryProgress: QueryProgressState) => void
  }): Promise<
    (Omit<SelectEmbedding, 'embedding'> & {
      similarity: number
    })[]
  > {
    const embeddingModel = this.ensureEmbeddingModelReady()
    const needsReconciliation = this.backgroundIndexer
      ? this.backgroundIndexer.needsReconciliation(embeddingModel.id)
      : !this.localReconciledModels.has(embeddingModel.id)

    let indexPromise: Promise<unknown>
    if (needsReconciliation) {
      indexPromise = this.updateVaultIndex(
        { reindexAll: false, scope },
        onQueryProgressChange,
      )
    } else {
      const queued = this.backgroundIndexer?.consumeQueuedPaths(scope) ?? {
        dirtyPaths: [],
        deletedPaths: [],
      }
      if (queued.dirtyPaths.length > 0 || queued.deletedPaths.length > 0) {
        indexPromise = this.flushQueuedPathsForQuery(
          embeddingModel,
          queued,
          onQueryProgressChange,
        )
      } else {
        indexPromise =
          this.vectorManager?.waitForModelIdle?.(embeddingModel.id) ??
          Promise.resolve()
      }
    }

    const queryEmbeddingPromise = this.getQueryEmbedding(query)
    // Prevent unhandled rejection if indexPromise rejects before queryEmbeddingPromise is awaited.
    queryEmbeddingPromise.catch(() => {})

    await indexPromise
    const queryEmbedding = await queryEmbeddingPromise
    onQueryProgressChange?.({
      type: 'querying',
    })
    const queryResult =
      (await this.vectorManager?.performSimilaritySearch(
        queryEmbedding,
        embeddingModel,
        {
          minSimilarity: this.settings.ragOptions.minSimilarity,
          limit: this.settings.ragOptions.limit,
          scope,
        },
      )) ?? []
    onQueryProgressChange?.({
      type: 'querying-done',
      queryResult,
    })
    return queryResult
  }

  private async getQueryEmbedding(query: string): Promise<number[]> {
    const embeddingModel = this.ensureEmbeddingModelReady()
    return embeddingModel.getEmbedding(query, { purpose: 'query' })
  }
}
