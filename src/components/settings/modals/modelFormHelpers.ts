import { MANUAL_CONTEXT_WINDOW_PROVIDERS } from '../../../core/llm/modelCompatibility'
import { ChatModel, chatModelSchema } from '../../../types/chat-model.types'
import { EmbeddingModel } from '../../../types/embedding-model.types'
import { LLMProviderType } from '../../../types/provider.types'

export type SamplingSettingsInput = {
  temperature: string
  top_p: string
  max_tokens: string
}

export type ParsedSamplingSettings = {
  temperature?: number
  top_p?: number
  max_tokens?: number
}

function parsePositiveInteger(value: string): number | undefined {
  const trimmed = value.trim()
  if (trimmed === '') return undefined
  const num = Number(trimmed)
  return Number.isInteger(num) && num > 0 ? num : undefined
}

export function stripProviderSpecificFields(
  model: ChatModel,
  nextProviderId: string,
  nextProviderType: LLMProviderType,
): ChatModel {
  if (model.providerType === nextProviderType) {
    return {
      ...model,
      providerId: nextProviderId,
    }
  }

  return {
    id: model.id,
    providerId: nextProviderId,
    providerType: nextProviderType,
    model: model.model,
    promptLevel: model.promptLevel,
    enable: model.enable,
    temperature: model.temperature,
    top_p: model.top_p,
    max_tokens: model.max_tokens,
  } as ChatModel
}

export function buildChatModelForSave({
  formData,
  originalModel,
  contextWindowInput,
}: {
  formData: ChatModel
  originalModel: ChatModel | null
  contextWindowInput: string
}): { success: true; data: ChatModel } | { success: false; error: string } {
  const entersContextWindow = MANUAL_CONTEXT_WINDOW_PROVIDERS.includes(
    formData.providerType,
  )
  const parsedContextWindow = parsePositiveInteger(contextWindowInput)
  if (entersContextWindow && !parsedContextWindow) {
    return {
      success: false,
      error: 'Context window must be a positive integer',
    }
  }

  const baseModel =
    originalModel && originalModel.providerType !== formData.providerType
      ? stripProviderSpecificFields(
          formData,
          formData.providerId,
          formData.providerType,
        )
      : formData

  const candidate: Record<string, unknown> = { ...baseModel }
  if (entersContextWindow) {
    candidate.contextWindow = parsedContextWindow
  } else {
    delete candidate.contextWindow
  }

  const validationResult = chatModelSchema.safeParse(candidate)
  if (!validationResult.success) {
    return {
      success: false,
      error: validationResult.error.issues.map((v) => v.message).join('\n'),
    }
  }

  return {
    success: true,
    data: validationResult.data,
  }
}

export function shouldClearEmbeddingVectors(
  original: Pick<EmbeddingModel, 'providerId' | 'model' | 'dimension'>,
  updated: Pick<EmbeddingModel, 'providerId' | 'model' | 'dimension'>,
): boolean {
  return (
    original.providerId !== updated.providerId ||
    original.model !== updated.model ||
    original.dimension !== updated.dimension
  )
}

export async function saveEditedEmbeddingModel({
  originalModel,
  updatedModel,
  getEmbeddingRowCount,
  confirmClearVectors,
  saveSettings,
  clearVectors,
}: {
  originalModel: EmbeddingModel
  updatedModel: EmbeddingModel
  getEmbeddingRowCount: () => Promise<number>
  confirmClearVectors: (rowCount: number) => Promise<boolean>
  saveSettings: () => Promise<void>
  clearVectors: () => Promise<void>
}): Promise<boolean> {
  let shouldClear = false

  if (shouldClearEmbeddingVectors(originalModel, updatedModel)) {
    const rowCount = await getEmbeddingRowCount()
    if (rowCount > 0) {
      const confirmed = await confirmClearVectors(rowCount)
      if (!confirmed) {
        return false
      }
      shouldClear = true
    }
  }

  await saveSettings()

  if (shouldClear) {
    try {
      await clearVectors()
    } catch (error) {
      const detail =
        error instanceof Error ? error.message : 'An unknown error occurred'
      throw new Error(
        `Model settings were saved, but clearing existing embeddings failed: ${detail}`,
      )
    }
  }

  return true
}

export function parseSamplingSettings(
  inputs: SamplingSettingsInput,
):
  | { success: true; data: ParsedSamplingSettings }
  | { success: false; error: string } {
  const tempRaw = inputs.temperature.trim()
  let temperature: number | undefined
  if (tempRaw !== '') {
    const parsed = Number(tempRaw)
    if (!Number.isFinite(parsed) || parsed < 0 || parsed > 2) {
      return {
        success: false,
        error: 'Temperature must be a number between 0 and 2',
      }
    }
    temperature = parsed
  }

  const topPRaw = inputs.top_p.trim()
  let top_p: number | undefined
  if (topPRaw !== '') {
    const parsed = Number(topPRaw)
    if (!Number.isFinite(parsed) || parsed <= 0 || parsed > 1) {
      return {
        success: false,
        error: 'Top P must be a number greater than 0 and at most 1',
      }
    }
    top_p = parsed
  }

  const maxTokensRaw = inputs.max_tokens.trim()
  let max_tokens: number | undefined
  if (maxTokensRaw !== '') {
    const parsed = parsePositiveInteger(maxTokensRaw)
    if (parsed === undefined) {
      return {
        success: false,
        error: 'Max tokens must be a positive integer',
      }
    }
    max_tokens = parsed
  }

  return {
    success: true,
    data: {
      temperature,
      top_p,
      max_tokens,
    },
  }
}
