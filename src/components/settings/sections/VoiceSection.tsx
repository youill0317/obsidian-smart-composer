import { useSettings } from '../../../contexts/settings-context'
import {
  LIVE_VOICE_MODELS,
  getDefaultVoiceForLiveModel,
  getLiveVoiceModelInfo,
} from '../../../core/live/liveVoiceTypes'
import { TRANSCRIPTION_MODELS } from '../../../core/transcription/transcriptionTypes'
import { LLMProvider } from '../../../types/provider.types'
import { getDefaultVoiceProviderId } from '../../../utils/llm/voice-provider'
import { ObsidianDropdown } from '../../common/ObsidianDropdown'
import { ObsidianSetting } from '../../common/ObsidianSetting'

const TRANSCRIPTION_MODEL_OPTIONS = Object.fromEntries(
  TRANSCRIPTION_MODELS.map((m) => [m.id, m.label]),
)
const LIVE_VOICE_MODEL_OPTIONS = Object.fromEntries(
  LIVE_VOICE_MODELS.map((m) => [m.id, m.label]),
)

const toOptions = (ids: readonly string[]) =>
  Object.fromEntries(ids.map((id) => [id, id]))

type VoiceProviderSettingProps = {
  name: string
  providers: LLMProvider[] // providers of the selected model's type
  providerId: string
  onChange: (providerId: string) => void
}

function VoiceProviderSetting({
  name,
  providers,
  providerId,
  onChange,
}: VoiceProviderSettingProps) {
  if (providers.length === 0) {
    return (
      <ObsidianSetting
        name={name}
        desc="No matching provider is configured. Add one in Settings > Providers."
      />
    )
  }

  // Nothing to choose, unless the selected provider is not one of them.
  if (providers.every((p) => p.id === providerId)) return null

  return (
    <ObsidianSetting name={name}>
      <ObsidianDropdown
        value={providerId}
        options={toOptions(providers.map((p) => p.id))}
        onChange={onChange}
      />
    </ObsidianSetting>
  )
}

export function VoiceSection() {
  const { settings, setSettings } = useSettings()
  const { transcription, liveVoice } = settings

  const transcriptionModel = TRANSCRIPTION_MODELS.find(
    (m) => m.id === transcription.model,
  )
  const liveVoiceModel = getLiveVoiceModelInfo(liveVoice.model)

  return (
    <div className="smtcmp-settings-section">
      <div className="smtcmp-settings-header">Voice & Transcription</div>

      <ObsidianSetting
        name="Transcription model"
        desc="Choose the model you want to use for transcription."
      >
        <ObsidianDropdown
          value={transcription.model}
          options={TRANSCRIPTION_MODEL_OPTIONS}
          onChange={async (model) => {
            const providerType = TRANSCRIPTION_MODELS.find(
              (m) => m.id === model,
            )?.providerType
            if (!providerType) return
            await setSettings((current) => ({
              ...current,
              transcription: {
                ...current.transcription,
                model,
                providerId: getDefaultVoiceProviderId(
                  current.providers,
                  providerType,
                ),
              },
            }))
          }}
        />
      </ObsidianSetting>

      <VoiceProviderSetting
        name="Transcription provider"
        providers={settings.providers.filter(
          (p) => p.type === transcriptionModel?.providerType,
        )}
        providerId={transcription.providerId}
        onChange={async (providerId) => {
          await setSettings((current) => ({
            ...current,
            transcription: { ...current.transcription, providerId },
          }))
        }}
      />

      <ObsidianSetting
        name="Live voice model"
        desc="Choose the model you want to use for Live voice."
      >
        <ObsidianDropdown
          value={liveVoice.model}
          options={LIVE_VOICE_MODEL_OPTIONS}
          onChange={async (model) => {
            const providerType = getLiveVoiceModelInfo(model)?.providerType
            if (!providerType) return
            await setSettings((current) => ({
              ...current,
              liveVoice: {
                ...current.liveVoice,
                model,
                providerId: getDefaultVoiceProviderId(
                  current.providers,
                  providerType,
                ),
                voice: getDefaultVoiceForLiveModel(model),
              },
            }))
          }}
        />
      </ObsidianSetting>

      <VoiceProviderSetting
        name="Live voice provider"
        providers={settings.providers.filter(
          (p) => p.type === liveVoiceModel?.providerType,
        )}
        providerId={liveVoice.providerId}
        onChange={async (providerId) => {
          await setSettings((current) => ({
            ...current,
            liveVoice: { ...current.liveVoice, providerId },
          }))
        }}
      />

      <ObsidianSetting name="Voice">
        <ObsidianDropdown
          value={liveVoice.voice}
          options={toOptions(liveVoiceModel?.voices ?? [])}
          onChange={async (voice) => {
            await setSettings((current) => ({
              ...current,
              liveVoice: { ...current.liveVoice, voice },
            }))
          }}
        />
      </ObsidianSetting>
    </div>
  )
}
