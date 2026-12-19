import { PROVIDER_TYPES_INFO } from '../../constants'
import { LiveVoiceProviderType } from '../../core/live/liveVoiceTypes'
import { TranscriptionProviderType } from '../../core/transcription/transcriptionTypes'
import { LLMProvider } from '../../types/provider.types'

type VoiceProviderType = TranscriptionProviderType | LiveVoiceProviderType

/** The provider a voice model of this type uses when it is selected. */
export function getDefaultVoiceProviderId(
  providers: LLMProvider[],
  type: VoiceProviderType,
): string {
  return (
    providers.find((provider) => provider.type === type)?.id ??
    PROVIDER_TYPES_INFO[type].defaultProviderId
  )
}

export function getVoiceProvider<T extends VoiceProviderType>(
  providers: LLMProvider[],
  providerId: string,
  type: T,
): Extract<LLMProvider, { type: T }> {
  const provider = providers.find(
    (p): p is Extract<LLMProvider, { type: T }> =>
      p.id === providerId && p.type === type,
  )
  if (!provider) {
    throw new Error(`Provider ${providerId} not found`)
  }
  return provider
}
