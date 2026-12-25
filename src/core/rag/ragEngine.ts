import { App } from 'obsidian'

import { QueryProgressState } from '../../components/chat-view/QueryProgress'
import { VectorManager } from '../../database/modules/vector/VectorManager'
import { EmbeddingSearchResult } from '../../database/modules/vector/VectorStore'
import { SelectEmbedding } from '../../database/schema'
import { SmartComposerSettings } from '../../settings/schema/setting.types'
import {
  EmbeddingModelClient,
  UpdateVaultIndexResult,
} from '../../types/embedding'

import { getEmbeddingModelClient } from './embedding'
import { validateEmbeddingProviderSetup } from './embeddingProvider'

export type VaultIndexStatus = {
  indexedFileCount: number
  indexedChunkCount: number
  staleCount: number
  unindexedCount: number
}

export type RelatedNotesResult = {
  results: EmbeddingSearchResult[]
  status: 'indexed' | 'stale' | 'unindexed' | 'empty-index' | 'unconfigured'
  indexedFileCount: number
  indexedChunkCount: number
}

export type ReadOnlySearchResult = {
  results: EmbeddingSearchResult[]
  indexStatus: VaultIndexStatus | null
  status: 'ok' | 'empty-index' | 'unconfigured'
}

// TODO: do we really need this class? It seems like unnecessary abstraction.
export class RAGEngine {
  private app: App
  private settings: SmartComposerSettings
  private vectorManager: VectorManager | null = null
  private embeddingModel: EmbeddingModelClient | null = null

  constructor(
    app: App,
    settings: SmartComposerSettings,
    vectorManager: VectorManager,
  ) {
    this.app = app
    this.settings = settings
    this.vectorManager = vectorManager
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

  // TODO: Implement automatic vault re-indexing when settings are changed.
  // Currently, users must manually re-index the vault.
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
    return await this.vectorManager.updateVaultIndex(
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
    // TODO: Decide the vault index update strategy.
    // Current approach: Update on every query.
    // A scoped query only embeds the files it can return.
    await this.updateVaultIndex(
      { reindexAll: false, scope },
      onQueryProgressChange,
    )
    const queryEmbedding = await this.getQueryEmbedding(query)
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

  private getConfiguredEmbeddingModelMeta(): {
    id: string
    dimension: number
  } | null {
    const model = this.settings.embeddingModels.find(
      (item) => item.id === this.settings.embeddingModelId,
    )
    if (!model) {
      return null
    }
    return {
      id: model.id,
      dimension: model.outputDimension ?? model.dimension,
    }
  }

  async getIndexStatus(scope?: {
    files: string[]
    folders: string[]
  }): Promise<VaultIndexStatus | null> {
    const modelMeta = this.getConfiguredEmbeddingModelMeta()
    if (!modelMeta || !this.vectorManager) {
      return null
    }
    return await this.vectorManager.getIndexStatus(modelMeta, {
      excludePatterns: this.settings.ragOptions.excludePatterns,
      includePatterns: this.settings.ragOptions.includePatterns,
      scope,
    })
  }

  async findRelatedNotes({
    filePath,
    minSimilarity,
    limit,
    scope,
  }: {
    filePath: string
    minSimilarity?: number
    limit?: number
    scope?: {
      files: string[]
      folders: string[]
    }
  }): Promise<RelatedNotesResult> {
    const modelMeta = this.getConfiguredEmbeddingModelMeta()
    if (!modelMeta || !this.vectorManager) {
      return {
        results: [],
        status: 'unconfigured',
        indexedFileCount: 0,
        indexedChunkCount: 0,
      }
    }
    return await this.vectorManager.findRelatedChunks(filePath, modelMeta, {
      minSimilarity: minSimilarity ?? this.settings.ragOptions.minSimilarity,
      limit: limit ?? this.settings.ragOptions.limit,
      scope,
    })
  }

  // Read-only similarity search that never triggers updateVaultIndex.
  async searchVaultReadOnly({
    query,
    scope,
    minSimilarity,
    limit,
    excludePaths,
  }: {
    query: string
    scope?: {
      files: string[]
      folders: string[]
    }
    minSimilarity?: number
    limit?: number
    excludePaths?: string[]
  }): Promise<ReadOnlySearchResult> {
    const modelMeta = this.getConfiguredEmbeddingModelMeta()
    if (!modelMeta || !this.vectorManager) {
      return {
        results: [],
        indexStatus: null,
        status: 'unconfigured',
      }
    }

    const indexStatus = await this.getIndexStatus(scope)
    if (!indexStatus || indexStatus.indexedChunkCount === 0) {
      return {
        results: [],
        indexStatus,
        status: 'empty-index',
      }
    }

    const embeddingModel = this.ensureEmbeddingModelReady()
    const queryEmbedding = await this.getQueryEmbedding(query)
    const results = await this.vectorManager.performSimilaritySearch(
      queryEmbedding,
      embeddingModel,
      {
        minSimilarity: minSimilarity ?? this.settings.ragOptions.minSimilarity,
        limit: limit ?? this.settings.ragOptions.limit,
        scope,
        excludePaths,
      },
    )

    return {
      results,
      indexStatus,
      status: 'ok',
    }
  }

  private async getQueryEmbedding(query: string): Promise<number[]> {
    const embeddingModel = this.ensureEmbeddingModelReady()
    return embeddingModel.getEmbedding(query, { purpose: 'query' })
  }
}
