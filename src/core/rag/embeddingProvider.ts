import { DEFAULT_EMBEDDING_MODELS, PROVIDER_TYPES_INFO } from '../../constants'
import { SmartComposerSettings } from '../../settings/schema/setting.types'
import { EmbeddingModel } from '../../types/embedding-model.types'
import { LLMProvider } from '../../types/provider.types'

import {
  RAGErrorSummary,
  RAGSetupException,
  formatProviderDisplayName,
} from './ragErrors'

export function isEmbeddingProviderConfigured(provider: LLMProvider): boolean {
  const providerInfo = PROVIDER_TYPES_INFO[provider.type]
  if (!providerInfo.supportEmbedding) {
    return false
  }
  if (providerInfo.requireApiKey && !provider.apiKey?.trim()) {
    return false
  }
  if (providerInfo.requireBaseUrl && !provider.baseUrl?.trim()) {
    return false
  }
  return true
}

export function getDefaultEmbeddingModelForProvider(
  settings: SmartComposerSettings,
  provider: LLMProvider,
): EmbeddingModel | undefined {
  const providerModels = settings.embeddingModels.filter(
    (model) => model.providerId === provider.id,
  )
  if (providerModels.length === 0) {
    return undefined
  }

  for (const defaultModel of DEFAULT_EMBEDDING_MODELS) {
    const match = providerModels.find(
      (model) =>
        model.id === defaultModel.id && model.providerId === provider.id,
    )
    if (match) {
      return match
    }
  }

  return providerModels[0]
}

export type AutoMatchEmbeddingResult = {
  embeddingModelId: string
  switched: boolean
  providerLabel?: string
}

export function resolveAutoMatchedEmbeddingModel(
  settings: SmartComposerSettings,
  updatedProvider: LLMProvider,
): AutoMatchEmbeddingResult {
  const currentModelId = settings.embeddingModelId

  if (settings.ragOptions.embeddingModelManuallySelected) {
    return { embeddingModelId: currentModelId, switched: false }
  }

  const currentModel = settings.embeddingModels.find(
    (model) => model.id === currentModelId,
  )
  const currentProvider = currentModel
    ? settings.providers.find(
        (provider) => provider.id === currentModel.providerId,
      )
    : undefined

  // Preserve an existing custom selection (non-default model that still exists)
  if (currentModel && currentModelId !== DEFAULT_EMBEDDING_MODELS[0].id) {
    return { embeddingModelId: currentModelId, switched: false }
  }

  // Preserve if the currently active embedding provider is already configured
  if (currentProvider && isEmbeddingProviderConfigured(currentProvider)) {
    return { embeddingModelId: currentModelId, switched: false }
  }

  if (!isEmbeddingProviderConfigured(updatedProvider)) {
    return { embeddingModelId: currentModelId, switched: false }
  }

  const targetModel = getDefaultEmbeddingModelForProvider(
    settings,
    updatedProvider,
  )
  if (!targetModel || targetModel.id === currentModelId) {
    return { embeddingModelId: currentModelId, switched: false }
  }

  return {
    embeddingModelId: targetModel.id,
    switched: true,
    providerLabel: PROVIDER_TYPES_INFO[updatedProvider.type].label,
  }
}

export type EmbeddingProviderReadiness =
  | {
      ready: true
      model: EmbeddingModel
      provider: LLMProvider
      providerLabel: string
    }
  | {
      ready: false
      model?: EmbeddingModel
      provider?: LLMProvider
      providerLabel?: string
      summary: RAGErrorSummary
    }

export function getEmbeddingProviderReadiness(
  settings: SmartComposerSettings,
  embeddingModelId: string = settings.embeddingModelId,
): EmbeddingProviderReadiness {
  const model = settings.embeddingModels.find((m) => m.id === embeddingModelId)
  if (!model) {
    return {
      ready: false,
      summary: {
        code: 'provider-not-configured',
        title: 'Embedding model not found',
        message: `Embedding model "${embeddingModelId}" is not configured. Select a valid embedding model in RAG settings.`,
        modelId: embeddingModelId,
        canOpenSettings: true,
        canRetry: true,
      },
    }
  }

  const provider = settings.providers.find((p) => p.id === model.providerId)
  if (!provider) {
    return {
      ready: false,
      model,
      summary: {
        code: 'provider-not-configured',
        title: 'Embedding provider not found',
        message: `Provider "${model.providerId}" for embedding model "${model.id}" is missing. Select another embedding model in RAG settings.`,
        providerId: model.providerId,
        modelId: model.id,
        canOpenSettings: true,
        canRetry: true,
      },
    }
  }

  const providerInfo = PROVIDER_TYPES_INFO[provider.type]
  const providerLabel = providerInfo.label
  const providerDisplay =
    formatProviderDisplayName({
      providerId: provider.id,
      providerLabel,
    }) ?? providerLabel

  if (!providerInfo.supportEmbedding) {
    return {
      ready: false,
      model,
      provider,
      providerLabel,
      summary: {
        code: 'provider-not-configured',
        title: 'Embedding provider unsupported',
        message: `${providerDisplay} does not support embeddings. Configure OpenAI, Gemini, Voyage AI, or Ollama in RAG settings.`,
        providerId: provider.id,
        providerLabel,
        modelId: model.id,
        canOpenSettings: true,
        canRetry: true,
      },
    }
  }

  if (providerInfo.requireApiKey && !provider.apiKey?.trim()) {
    return {
      ready: false,
      model,
      provider,
      providerLabel,
      summary: {
        code: 'provider-not-configured',
        title: 'Embedding provider not configured',
        message: `${providerDisplay} API key is missing for "${model.id}". Add the key or switch to a configured embedding provider in RAG settings.`,
        providerId: provider.id,
        providerLabel,
        modelId: model.id,
        canOpenSettings: true,
        canRetry: true,
      },
    }
  }

  if (providerInfo.requireBaseUrl && !provider.baseUrl?.trim()) {
    return {
      ready: false,
      model,
      provider,
      providerLabel,
      summary: {
        code: 'provider-not-configured',
        title: 'Embedding provider base URL missing',
        message: `${providerDisplay} base URL is missing for "${model.id}". Set the base URL in provider settings.`,
        providerId: provider.id,
        providerLabel,
        modelId: model.id,
        canOpenSettings: true,
        canRetry: true,
      },
    }
  }

  return {
    ready: true,
    model,
    provider,
    providerLabel,
  }
}

export function validateEmbeddingProviderSetup(
  settings: SmartComposerSettings,
  embeddingModelId: string = settings.embeddingModelId,
): {
  model: EmbeddingModel
  provider: LLMProvider
  providerLabel: string
} {
  const readiness = getEmbeddingProviderReadiness(settings, embeddingModelId)
  if (!readiness.ready) {
    throw new RAGSetupException(readiness.summary)
  }
  return {
    model: readiness.model,
    provider: readiness.provider,
    providerLabel: readiness.providerLabel,
  }
}
