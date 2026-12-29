import { QueryProgressState } from '../../components/chat-view/QueryProgress'
import { VectorManager } from '../../database/modules/vector/VectorManager'
import {
  EphemeralIndexedFile,
  hasExplicitScope,
} from '../../database/modules/vector/VectorStore'
import { SelectEmbedding } from '../../database/schema'
import { SmartComposerSettings } from '../../settings/schema/setting.types'
import {
  EmbeddingModelClient,
  UpdateVaultIndexResult,
} from '../../types/embedding'

import { getEmbeddingModelClient } from './embedding'
import { validateEmbeddingProviderSetup } from './embeddingProvider'

function areValuesEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true
  if (
    typeof a !== 'object' ||
    a === null ||
    typeof b !== 'object' ||
    b === null
  ) {
    return false
  }
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) {
      return false
    }
    for (let i = 0; i < a.length; i++) {
      if (!areValuesEqual(a[i], b[i])) return false
    }
    return true
  }
  const recordA = a as Record<string, unknown>
  const recordB = b as Record<string, unknown>
  const keysA = Object.keys(recordA).filter((k) => recordA[k] !== undefined)
  const keysB = Object.keys(recordB).filter((k) => recordB[k] !== undefined)
  if (keysA.length !== keysB.length) return false
  for (const key of keysA) {
    if (
      !Object.prototype.hasOwnProperty.call(recordB, key) ||
      !areValuesEqual(recordA[key], recordB[key])
    ) {
      return false
    }
  }
  return true
}

function hasEmbeddingConfigChanged(
  prevSettings: SmartComposerSettings,
  nextSettings: SmartComposerSettings,
): boolean {
  if (prevSettings.embeddingModelId !== nextSettings.embeddingModelId) {
    return true
  }

  const prevModel = prevSettings.embeddingModels.find(
    (model) => model.id === prevSettings.embeddingModelId,
  )
  const nextModel = nextSettings.embeddingModels.find(
    (model) => model.id === nextSettings.embeddingModelId,
  )
  if (!areValuesEqual(prevModel, nextModel)) {
    return true
  }

  const prevProvider = prevModel
    ? prevSettings.providers.find(
        (provider) => provider.id === prevModel.providerId,
      )
    : undefined
  const nextProvider = nextModel
    ? nextSettings.providers.find(
        (provider) => provider.id === nextModel.providerId,
      )
    : undefined
  return !areValuesEqual(prevProvider, nextProvider)
}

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
    this.vectorManager?.clearEphemeralCache?.()
    this.embeddingModel = null
    this.vectorManager = null
  }

  // TODO: use addSettingsChangeListener
  setSettings(settings: SmartComposerSettings) {
    const shouldRecreateClient = hasEmbeddingConfigChanged(
      this.settings,
      settings,
    )
    const chunkSizeChanged =
      this.settings.ragOptions.chunkSize !== settings.ragOptions.chunkSize
    this.settings = settings
    if (shouldRecreateClient) {
      this.embeddingModel = this.createEmbeddingModelClient(settings)
    }
    if (shouldRecreateClient || chunkSizeChanged) {
      this.vectorManager?.clearEphemeralCache?.()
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
    includeExcludedInScope = false,
    onQueryProgressChange,
  }: {
    query: string
    scope?: {
      files: string[]
      folders: string[]
    }
    includeExcludedInScope?: boolean
    onQueryProgressChange?: (queryProgress: QueryProgressState) => void
  }): Promise<
    (Omit<SelectEmbedding, 'embedding'> & {
      similarity: number
    })[]
  > {
    const embeddingModel = this.ensureEmbeddingModelReady()
    const isScoped = hasExplicitScope(scope)
    // TODO: Decide the vault index update strategy.
    // Current approach: Update on every query.
    // A scoped query only embeds the files it can return.
    const indexPromise = this.updateVaultIndex(
      { reindexAll: false, scope },
      onQueryProgressChange,
    )
    const queryEmbeddingPromise = this.getQueryEmbedding(query)
    // Prevent unhandled rejection if indexPromise rejects before queryEmbeddingPromise is awaited.
    queryEmbeddingPromise.catch(() => {})

    await indexPromise
    let ephemeralFiles: EphemeralIndexedFile[] | undefined
    if (
      includeExcludedInScope &&
      isScoped &&
      scope &&
      this.vectorManager?.prepareEphemeralScope
    ) {
      ephemeralFiles = await this.vectorManager.prepareEphemeralScope(
        embeddingModel,
        {
          chunkSize: this.settings.ragOptions.chunkSize,
          excludePatterns: this.settings.ragOptions.excludePatterns,
          includePatterns: this.settings.ragOptions.includePatterns,
          scope,
        },
        (indexProgress) => {
          onQueryProgressChange?.({
            type: 'indexing',
            indexProgress,
          })
        },
      )
    }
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
          ...(ephemeralFiles && ephemeralFiles.length > 0
            ? { ephemeralFiles }
            : {}),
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
