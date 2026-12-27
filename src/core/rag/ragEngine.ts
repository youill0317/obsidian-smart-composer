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

// TODO: do we really need this class? It seems like unnecessary abstraction.
export class RAGEngine {
  private settings: SmartComposerSettings
  private vectorManager: VectorManager | null = null
  private embeddingModel: EmbeddingModelClient | null = null

  constructor(settings: SmartComposerSettings, vectorManager: VectorManager) {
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
    signal?: AbortSignal,
  ): Promise<UpdateVaultIndexResult> {
    if (signal?.aborted) {
      throw createAbortError('Vault indexing aborted')
    }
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
      signal,
    )
  }

  async processQuery({
    query,
    scope,
    onQueryProgressChange,
    signal,
  }: {
    query: string
    scope?: {
      files: string[]
      folders: string[]
    }
    onQueryProgressChange?: (queryProgress: QueryProgressState) => void
    signal?: AbortSignal
  }): Promise<
    (Omit<SelectEmbedding, 'embedding'> & {
      similarity: number
    })[]
  > {
    if (signal?.aborted) {
      throw createAbortError('RAG query aborted')
    }
    const embeddingModel = this.ensureEmbeddingModelReady()
    // TODO: Decide the vault index update strategy.
    // Current approach: Update on every query.
    // A scoped query only embeds the files it can return.
    const indexPromise = this.updateVaultIndex(
      { reindexAll: false, scope },
      onQueryProgressChange,
      signal,
    )
    const queryEmbeddingPromise = this.getQueryEmbedding(query)
    // Prevent unhandled rejection if indexPromise rejects before queryEmbeddingPromise is awaited.
    queryEmbeddingPromise.catch(() => {})

    await indexPromise
    if (signal?.aborted) {
      throw createAbortError('RAG query aborted')
    }
    const queryEmbedding = await queryEmbeddingPromise
    if (signal?.aborted) {
      throw createAbortError('RAG query aborted')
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
