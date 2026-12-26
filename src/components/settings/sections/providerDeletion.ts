import { PLAN_PROVIDER_TYPES } from '../../../constants'
import { getLiveVoiceModelInfo } from '../../../core/live/liveVoiceTypes'
import { TRANSCRIPTION_MODELS } from '../../../core/transcription/transcriptionTypes'
import {
  DEFAULT_OCR_OPTIONS,
  SmartComposerSettings,
} from '../../../settings/schema/setting.types'
import { getDefaultVoiceProviderId } from '../../../utils/llm/voice-provider'

export function getActiveModelRolesForProvider(
  settings: SmartComposerSettings,
  providerId: string,
): string[] {
  const associatedChatModelIds = new Set(
    settings.chatModels
      .filter((m) => m.providerId === providerId)
      .map((m) => m.id),
  )
  const associatedEmbeddingModelIds = new Set(
    settings.embeddingModels
      .filter((m) => m.providerId === providerId)
      .map((m) => m.id),
  )

  const activeRoles: string[] = []
  if (associatedChatModelIds.has(settings.chatModelId)) {
    activeRoles.push('Chat Model')
  }
  if (associatedChatModelIds.has(settings.applyModelId)) {
    activeRoles.push('Apply Model')
  }
  if (associatedEmbeddingModelIds.has(settings.embeddingModelId)) {
    activeRoles.push('Embedding Model')
  }

  return activeRoles
}

export function buildSettingsAfterProviderDeletion(
  current: SmartComposerSettings,
  providerId: string,
): SmartComposerSettings {
  const providers = current.providers.filter((v) => v.id !== providerId)
  const removedChatModelIds = new Set(
    current.chatModels
      .filter((v) => v.providerId === providerId)
      .map((v) => v.id),
  )
  const removedEmbeddingModelIds = new Set(
    current.embeddingModels
      .filter((v) => v.providerId === providerId)
      .map((v) => v.id),
  )

  const chatModels = current.chatModels.filter(
    (v) => v.providerId !== providerId,
  )
  const embeddingModels = current.embeddingModels.filter(
    (v) => v.providerId !== providerId,
  )

  const chatModelId = removedChatModelIds.has(current.chatModelId)
    ? (chatModels.find((m) => m.enable ?? true)?.id ?? '')
    : current.chatModelId
  const applyModelId = removedChatModelIds.has(current.applyModelId)
    ? (chatModels.find(
        (m) =>
          (m.enable ?? true) && !PLAN_PROVIDER_TYPES.includes(m.providerType),
      )?.id ?? '')
    : current.applyModelId
  const embeddingModelId = removedEmbeddingModelIds.has(
    current.embeddingModelId,
  )
    ? (embeddingModels[0]?.id ?? '')
    : current.embeddingModelId

  const transcriptionType = TRANSCRIPTION_MODELS.find(
    (m) => m.id === current.transcription.model,
  )?.providerType
  const liveVoiceType = getLiveVoiceModelInfo(
    current.liveVoice.model,
  )?.providerType

  return {
    ...current,
    providers,
    chatModels,
    embeddingModels,
    chatModelId,
    applyModelId,
    embeddingModelId,
    // OCR falls back to the default Mistral provider.
    ocr:
      current.ocr.providerId === providerId
        ? { ...current.ocr, providerId: DEFAULT_OCR_OPTIONS.providerId }
        : current.ocr,
    // Voice options fall back to a provider of their model's type.
    transcription:
      current.transcription.providerId === providerId && transcriptionType
        ? {
            ...current.transcription,
            providerId: getDefaultVoiceProviderId(providers, transcriptionType),
          }
        : current.transcription,
    liveVoice:
      current.liveVoice.providerId === providerId && liveVoiceType
        ? {
            ...current.liveVoice,
            providerId: getDefaultVoiceProviderId(providers, liveVoiceType),
          }
        : current.liveVoice,
  }
}
