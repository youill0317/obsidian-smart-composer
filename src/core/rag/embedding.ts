import { PROVIDER_TYPES_INFO } from '../../constants'
import { SmartComposerSettings } from '../../settings/schema/setting.types'
import { EmbeddingModelClient } from '../../types/embedding'
import { LLMProvider } from '../../types/provider.types'
import { BaseLLMProvider } from '../llm/base'
import { getProviderClient } from '../llm/manager'

import { validateEmbeddingProviderSetup } from './embeddingProvider'

export const getEmbeddingModelClient = ({
  settings,
  embeddingModelId,
}: {
  settings: SmartComposerSettings
  embeddingModelId: string
}): EmbeddingModelClient => {
  const embeddingModel = settings.embeddingModels.find(
    (model) => model.id === embeddingModelId,
  )
  if (!embeddingModel) {
    throw new Error(`Embedding model ${embeddingModelId} not found`)
  }

  const provider = settings.providers.find(
    (item) => item.id === embeddingModel.providerId,
  )
  const providerLabel = provider
    ? PROVIDER_TYPES_INFO[provider.type].label
    : undefined

  const providerClient: BaseLLMProvider<LLMProvider> = getProviderClient({
    settings,
    providerId: embeddingModel.providerId,
  })

  const expectedDimension =
    embeddingModel.outputDimension ?? embeddingModel.dimension

  return {
    id: embeddingModel.id,
    dimension: expectedDimension,
    providerId: embeddingModel.providerId,
    providerLabel,
    validateReady: () => {
      validateEmbeddingProviderSetup(settings, embeddingModelId)
    },
    getEmbedding: async (text, options) => {
      const embedding = await providerClient.getEmbedding(
        embeddingModel.model,
        text,
        {
          dimensions: embeddingModel.outputDimension,
          purpose: options?.purpose,
          signal: options?.signal,
        },
      )
      if (embedding.length !== expectedDimension) {
        throw new Error(
          `Embedding dimension mismatch: expected ${expectedDimension}, got ${embedding.length}`,
        )
      }
      return embedding
    },
    getEmbeddings: async (texts, options) => {
      if (texts.length === 0) {
        return []
      }
      const embeddings = await providerClient.getEmbeddings(
        embeddingModel.model,
        texts,
        {
          dimensions: embeddingModel.outputDimension,
          purpose: options?.purpose,
          signal: options?.signal,
        },
      )
      if (embeddings.length !== texts.length) {
        throw new Error(
          `Embedding count mismatch: expected ${texts.length}, got ${embeddings.length}`,
        )
      }
      for (const embedding of embeddings) {
        if (embedding.length !== expectedDimension) {
          throw new Error(
            `Embedding dimension mismatch: expected ${expectedDimension}, got ${embedding.length}`,
          )
        }
      }
      return embeddings
    },
  }
}
