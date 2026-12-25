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

  return {
    id: embeddingModel.id,
    dimension: embeddingModel.outputDimension ?? embeddingModel.dimension,
    providerId: embeddingModel.providerId,
    providerLabel,
    validateReady: () => {
      validateEmbeddingProviderSetup(settings, embeddingModelId)
    },
    getEmbedding: async (text, options) => {
      const expectedDimension =
        embeddingModel.outputDimension ?? embeddingModel.dimension
      const embedding = await providerClient.getEmbedding(
        embeddingModel.model,
        text,
        {
          dimensions: embeddingModel.outputDimension,
          purpose: options?.purpose,
        },
      )
      if (embedding.length !== expectedDimension) {
        throw new Error(
          `Embedding dimension mismatch: expected ${expectedDimension}, got ${embedding.length}`,
        )
      }
      return embedding
    },
  }
}
