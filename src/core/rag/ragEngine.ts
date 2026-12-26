import { QueryProgressState } from '../../components/chat-view/QueryProgress'
import { VectorManager } from '../../database/modules/vector/VectorManager'
import { SelectEmbedding } from '../../database/schema'
import { SmartComposerSettings } from '../../settings/schema/setting.types'
import {
  EmbeddingModelClient,
  UpdateVaultIndexResult,
} from '../../types/embedding'
import { createAbortError } from '../../utils/common/abort'

import { getEmbeddingModelClient } from './embedding'
import { validateEmbeddingProviderSetup } from './embeddingProvider'
import { IndexingCoordinator } from './indexingCoordinator'

// TODO: do we really need this class? It seems like unnecessary abstraction.
export class RAGEngine {
  private settings: SmartComposerSettings
  private vectorManager: VectorManager | null = null
  private embeddingModel: EmbeddingModelClient | null = null
  private indexingCoordinator: IndexingCoordinator

  constructor(
    settings: SmartComposerSettings,
    vectorManager: VectorManager,
    indexingCoordinator: IndexingCoordinator = new IndexingCoordinator(),
  ) {
    this.settings = settings
    this.vectorManager = vectorManager
    this.indexingCoordinator = indexingCoordinator
    this.embeddingModel = this.createEmbeddingModelClient(settings)
  }

  cleanup() {
    this.embeddingModel = null
    this.vectorManager = null
  }

  // TODO: use addSettingsChangeListener
  setSettings(settings: SmartComposerSettings) {
    this.settings = settings
    this.embeddingModel = this.createEmbeddingModelClient(settings)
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

  private ensureEmbeddingModelReady(modelId?: string): EmbeddingModelClient {
    const targetModelId = modelId ?? this.settings.embeddingModelId
    validateEmbeddingProviderSetup(this.settings, targetModelId)
    if (targetModelId === this.settings.embeddingModelId) {
      if (!this.embeddingModel) {
        this.embeddingModel = getEmbeddingModelClient({
          settings: this.settings,
          embeddingModelId: targetModelId,
        })
      }
      return this.embeddingModel
    }
    return getEmbeddingModelClient({
      settings: this.settings,
      embeddingModelId: targetModelId,
    })
  }

  // TODO: Implement automatic vault re-indexing when settings are changed.
  // Currently, users must manually re-index the vault.
  async updateVaultIndex(
    options: {
      reindexAll: boolean
      modelId?: string
      scope?: { files: string[]; folders: string[] }
      signal?: AbortSignal
    } = {
      reindexAll: false,
    },
    onQueryProgressChange?: (queryProgress: QueryProgressState) => void,
  ): Promise<UpdateVaultIndexResult> {
    const embeddingModel = this.ensureEmbeddingModelReady(options.modelId)
    const vectorManager = this.vectorManager
    if (!vectorManager) {
      return { indexedFiles: 0, failedFiles: [] }
    }
    const isScoped = Boolean(
      options.scope &&
        (options.scope.files.length > 0 || options.scope.folders.length > 0),
    )
    return await this.indexingCoordinator.runIndex({
      modelId: embeddingModel.id,
      mode: options.reindexAll ? 'rebuild' : 'update',
      scoped: isScoped,
      signal: options.signal,
      onProgress: (indexProgress) => {
        onQueryProgressChange?.({
          type: 'indexing',
          indexProgress,
        })
      },
      execute: ({ signal, onProgress }) =>
        vectorManager.updateVaultIndex(
          embeddingModel,
          {
            chunkSize: this.settings.ragOptions.chunkSize,
            excludePatterns: this.settings.ragOptions.excludePatterns,
            includePatterns: this.settings.ragOptions.includePatterns,
            reindexAll: options.reindexAll,
            scope: options.scope,
            signal,
          },
          onProgress,
        ),
    })
  }

  async processQuery({
    query,
    scope,
    signal,
    onQueryProgressChange,
  }: {
    query: string
    scope?: {
      files: string[]
      folders: string[]
    }
    signal?: AbortSignal
    onQueryProgressChange?: (queryProgress: QueryProgressState) => void
  }): Promise<
    (Omit<SelectEmbedding, 'embedding'> & {
      similarity: number
    })[]
  > {
    if (signal?.aborted) {
      throw createAbortError()
    }
    const embeddingModel = this.ensureEmbeddingModelReady()
    // TODO: Decide the vault index update strategy.
    // Current approach: Update on every query.
    // A scoped query only embeds the files it can return.
    const indexPromise = this.updateVaultIndex(
      { reindexAll: false, scope, signal },
      onQueryProgressChange,
    )
    const queryEmbeddingPromise = this.getQueryEmbedding(query, signal)
    // Prevent unhandled rejection if indexPromise rejects before queryEmbeddingPromise is awaited.
    queryEmbeddingPromise.catch(() => {})

    const indexResult = await indexPromise
    if (signal?.aborted || indexResult.cancelled) {
      throw createAbortError()
    }
    const queryEmbedding = await queryEmbeddingPromise
    if (signal?.aborted) {
      throw createAbortError()
    }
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
    if (signal?.aborted) {
      throw createAbortError()
    }
    onQueryProgressChange?.({
      type: 'querying-done',
      queryResult,
    })
    return queryResult
  }

  private async getQueryEmbedding(
    query: string,
    signal?: AbortSignal,
  ): Promise<number[]> {
    const embeddingModel = this.ensureEmbeddingModelReady()
    return embeddingModel.getEmbedding(
      query,
      signal ? { purpose: 'query', signal } : { purpose: 'query' },
    )
  }
}
