import { Settings, Trash2 } from 'lucide-react'
import { App } from 'obsidian'
import React from 'react'

import { DEFAULT_PROVIDERS, PROVIDER_TYPES_INFO } from '../../../constants'
import { useSettings } from '../../../contexts/settings-context'
import { getLiveVoiceModelInfo } from '../../../core/live/liveVoiceTypes'
import { getEmbeddingModelClient } from '../../../core/rag/embedding'
import { TRANSCRIPTION_MODELS } from '../../../core/transcription/transcriptionTypes'
import SmartComposerPlugin from '../../../main'
import { DEFAULT_OCR_OPTIONS } from '../../../settings/schema/setting.types'
import { LLMProvider } from '../../../types/provider.types'
import { getDefaultVoiceProviderId } from '../../../utils/llm/voice-provider'
import { ObsidianButton } from '../../common/ObsidianButton'
import { ConfirmModal } from '../../modals/ConfirmModal'
import {
  AddProviderModal,
  EditProviderModal,
} from '../modals/ProviderFormModal'

type ProvidersSectionProps = {
  app: App
  plugin: SmartComposerPlugin
}

export function getProviderTypeLabel(provider: LLMProvider): string {
  return provider.type === 'openai-plan'
    ? 'ChatGPT Plan'
    : PROVIDER_TYPES_INFO[provider.type].label
}

export function getProviderCredentialLabel(provider: LLMProvider): string {
  if (provider.type === 'openai-plan') {
    return provider.oauth?.accessToken ? 'Connected' : 'Connect ChatGPT Plan'
  }
  return provider.apiKey ? '••••••••' : 'Set API key'
}

export function ProvidersSection({ app, plugin }: ProvidersSectionProps) {
  const { settings, setSettings } = useSettings()

  const handleDeleteProvider = async (provider: LLMProvider) => {
    // Get associated models
    const associatedChatModels = settings.chatModels.filter(
      (m) => m.providerId === provider.id,
    )
    const associatedEmbeddingModels = settings.embeddingModels.filter(
      (m) => m.providerId === provider.id,
    )

    const message =
      `Are you sure you want to delete provider "${provider.id}"?\n\n` +
      `This will also delete:\n` +
      `- ${associatedChatModels.length} chat model(s)\n` +
      `- ${associatedEmbeddingModels.length} embedding model(s)\n\n` +
      `All embeddings generated using the associated embedding models will also be deleted.`

    new ConfirmModal(app, {
      title: 'Delete Provider',
      message: message,
      ctaText: 'Delete',
      onConfirm: async () => {
        const vectorManager = await plugin.getVectorManager()
        const embeddingStats = await vectorManager.getEmbeddingStats()

        // Clear embeddings for each associated embedding model
        for (const embeddingModel of associatedEmbeddingModels) {
          const embeddingStat = embeddingStats.find(
            (v) => v.model === embeddingModel.id,
          )

          if (embeddingStat?.rowCount && embeddingStat.rowCount > 0) {
            // only clear when there's data
            const embeddingModelClient = getEmbeddingModelClient({
              settings,
              embeddingModelId: embeddingModel.id,
            })
            await vectorManager.clearAllVectors(embeddingModelClient)
          }
        }

        await setSettings((current) => {
          const providers = current.providers.filter(
            (v) => v.id !== provider.id,
          )
          const transcriptionType = TRANSCRIPTION_MODELS.find(
            (m) => m.id === current.transcription.model,
          )?.providerType
          const liveVoiceType = getLiveVoiceModelInfo(
            current.liveVoice.model,
          )?.providerType
          return {
            ...current,
            providers,
            chatModels: [...current.chatModels].filter(
              (v) => v.providerId !== provider.id,
            ),
            embeddingModels: [...current.embeddingModels].filter(
              (v) => v.providerId !== provider.id,
            ),
            // OCR falls back to the default Mistral provider.
            ocr:
              current.ocr.providerId === provider.id
                ? { ...current.ocr, providerId: DEFAULT_OCR_OPTIONS.providerId }
                : current.ocr,
            // Voice options fall back to a provider of their model's type.
            transcription:
              current.transcription.providerId === provider.id &&
              transcriptionType
                ? {
                    ...current.transcription,
                    providerId: getDefaultVoiceProviderId(
                      providers,
                      transcriptionType,
                    ),
                  }
                : current.transcription,
            liveVoice:
              current.liveVoice.providerId === provider.id && liveVoiceType
                ? {
                    ...current.liveVoice,
                    providerId: getDefaultVoiceProviderId(
                      providers,
                      liveVoiceType,
                    ),
                  }
                : current.liveVoice,
          }
        })
      },
    }).open()
  }

  return (
    <div className="smtcmp-settings-section">
      <div className="smtcmp-settings-header">Providers</div>

      <div className="smtcmp-settings-desc-container">
        <div className="smtcmp-settings-desc">
          <span>Configure providers and API keys.</span>
          <br />
          <a
            href="https://github.com/glowingjade/obsidian-smart-composer/wiki/1.2-Initial-Setup#getting-your-api-key"
            target="_blank"
            rel="noopener noreferrer"
          >
            How to obtain API keys
          </a>
        </div>
        <ObsidianButton
          text="Add custom provider"
          onClick={() => new AddProviderModal(app, plugin).open()}
        />
      </div>

      <div className="smtcmp-settings-table-container">
        <table className="smtcmp-settings-table">
          <colgroup>
            <col />
            <col />
            <col />
            <col width={60} />
          </colgroup>
          <thead>
            <tr>
              <th>ID</th>
              <th>Type</th>
              <th>Credentials</th>
              <th>Actions</th>
            </tr>
          </thead>
          <tbody>
            {settings.providers.map((provider) => (
              <tr key={provider.id}>
                <td>{provider.id}</td>
                <td>{getProviderTypeLabel(provider)}</td>
                <td
                  className="smtcmp-settings-table-api-key"
                  onClick={() => {
                    new EditProviderModal(app, plugin, provider).open()
                  }}
                >
                  {getProviderCredentialLabel(provider)}
                </td>
                <td>
                  <div className="smtcmp-settings-actions">
                    <button
                      onClick={() => {
                        new EditProviderModal(app, plugin, provider).open()
                      }}
                      className="clickable-icon"
                    >
                      <Settings />
                    </button>
                    {!DEFAULT_PROVIDERS.some(
                      (v) => v.type === provider.type && v.id === provider.id,
                    ) && (
                      <button
                        onClick={() => handleDeleteProvider(provider)}
                        className="clickable-icon"
                      >
                        <Trash2 />
                      </button>
                    )}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}
