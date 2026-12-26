import { App, Notice } from 'obsidian'
import { useState } from 'react'

import { PLAN_PROVIDER_TYPES, PROVIDER_TYPES_INFO } from '../../../constants'
import { resolveAutoMatchedEmbeddingModel } from '../../../core/rag/embeddingProvider'
import SmartComposerPlugin from '../../../main'
import { SmartComposerSettings } from '../../../settings/schema/setting.types'
import {
  LLMProvider,
  LLMProviderType,
  llmProviderSchema,
} from '../../../types/provider.types'
import { ObsidianButton } from '../../common/ObsidianButton'
import { ObsidianDropdown } from '../../common/ObsidianDropdown'
import { ObsidianSetting } from '../../common/ObsidianSetting'
import { ObsidianTextInput } from '../../common/ObsidianTextInput'
import { ObsidianToggle } from '../../common/ObsidianToggle'
import { ReactModal } from '../../common/ReactModal'

import { OpenAIPlanSetting } from './OpenAIPlanSetting'

type ProviderFormComponentProps = {
  plugin: SmartComposerPlugin
  provider: LLMProvider | null // null for new provider
  onClose: () => void
}

type AutoMatchedEmbeddingModel = {
  embeddingModelId: string
  providerLabel?: string
}

type ProviderFormPlugin = Pick<SmartComposerPlugin, 'settings' | 'setSettings'>

export function buildNextSettingsForProviderSubmit(
  current: SmartComposerSettings,
  {
    isEditMode,
    formData,
    apiKeyChanged,
  }: {
    isEditMode: boolean
    formData: LLMProvider
    apiKeyChanged: boolean
  },
): {
  nextSettings: SmartComposerSettings
  autoMatchedModel: AutoMatchedEmbeddingModel | null
} {
  let savedProvider: LLMProvider | null = null
  const providers = isEditMode
    ? current.providers.map((item) => {
        if (item.id !== formData.id) return item
        savedProvider = {
          ...formData,
          apiKey: apiKeyChanged ? formData.apiKey : item.apiKey,
          credentialsSecretId:
            apiKeyChanged && !formData.apiKey
              ? undefined
              : item.credentialsSecretId,
        }
        return savedProvider
      })
    : [...current.providers, formData]

  if (!isEditMode) {
    savedProvider = formData
  }

  const nextSettings: SmartComposerSettings = {
    ...current,
    providers,
  }

  if (savedProvider) {
    const match = resolveAutoMatchedEmbeddingModel(nextSettings, savedProvider)
    if (match.switched) {
      return {
        nextSettings: {
          ...nextSettings,
          embeddingModelId: match.embeddingModelId,
        },
        autoMatchedModel: {
          embeddingModelId: match.embeddingModelId,
          providerLabel: match.providerLabel,
        },
      }
    }
  }

  return {
    nextSettings,
    autoMatchedModel: null,
  }
}

export async function submitProviderForm({
  plugin,
  isEditMode,
  formData,
  apiKeyChanged,
  onClose,
}: {
  plugin: ProviderFormPlugin
  isEditMode: boolean
  formData: LLMProvider
  apiKeyChanged: boolean
  onClose: () => void
}): Promise<void> {
  const hasExistingProvider = plugin.settings.providers.some(
    (p: LLMProvider) => p.id === formData.id,
  )

  if (isEditMode && !hasExistingProvider) {
    new Notice(`No provider found with this ID`)
    return
  }

  if (!isEditMode && hasExistingProvider) {
    new Notice('Provider with this ID already exists. Try a different ID.')
    return
  }

  const validationResult = llmProviderSchema.safeParse(formData)
  if (!validationResult.success) {
    new Notice(validationResult.error.issues.map((v) => v.message).join('\n'))
    return
  }

  const submitState: { autoMatchedModel: AutoMatchedEmbeddingModel | null } = {
    autoMatchedModel: null,
  }

  await plugin.setSettings((current) => {
    const result = buildNextSettingsForProviderSubmit(current, {
      isEditMode,
      formData,
      apiKeyChanged,
    })
    submitState.autoMatchedModel = result.autoMatchedModel
    return result.nextSettings
  })

  if (submitState.autoMatchedModel) {
    const matched = submitState.autoMatchedModel
    new Notice(
      `Embedding model automatically switched to ${matched.embeddingModelId}${matched.providerLabel ? ` (${matched.providerLabel})` : ''}.`,
    )
  }

  onClose()
}

export class AddProviderModal extends ReactModal<ProviderFormComponentProps> {
  constructor(app: App, plugin: SmartComposerPlugin) {
    super({
      app: app,
      Component: ProviderFormComponent,
      props: { plugin, provider: null },
      options: {
        title: 'Add Custom Provider',
      },
    })
  }
}

export class EditProviderModal extends ReactModal<ProviderFormComponentProps> {
  constructor(app: App, plugin: SmartComposerPlugin, provider: LLMProvider) {
    super({
      app: app,
      Component: ProviderFormComponent,
      props: { plugin, provider },
      options: {
        title: `Edit Provider: ${provider.id}`,
      },
    })
  }
}

function ProviderFormComponent({
  plugin,
  provider,
  onClose,
}: ProviderFormComponentProps) {
  const [apiKeyChanged, setApiKeyChanged] = useState(false)
  const [formData, setFormData] = useState<LLMProvider>(
    provider
      ? { ...provider }
      : {
          type: 'openai-compatible',
          id: '',
          apiKey: '',
          baseUrl: '',
        },
  )

  const handleSubmit = async () => {
    await submitProviderForm({
      plugin,
      isEditMode: Boolean(provider),
      formData,
      apiKeyChanged,
      onClose,
    })
  }

  const providerTypeInfo = PROVIDER_TYPES_INFO[formData.type]

  return (
    <>
      {!provider && (
        <>
          <ObsidianSetting
            name="ID"
            desc="Choose an ID to identify this provider in your settings. This is just for your reference."
            required
          >
            <ObsidianTextInput
              value={formData.id}
              placeholder="my-custom-provider"
              onChange={(value: string) =>
                setFormData((prev) => ({ ...prev, id: value }))
              }
            />
          </ObsidianSetting>

          <ObsidianSetting name="Provider Type" required>
            <ObsidianDropdown
              value={formData.type}
              options={Object.fromEntries(
                Object.entries(PROVIDER_TYPES_INFO)
                  .filter(
                    ([key]) =>
                      !PLAN_PROVIDER_TYPES.includes(key as LLMProviderType),
                  )
                  .map(([key, info]) => [key, info.label]),
              )}
              onChange={(value: string) =>
                setFormData(
                  (prev) =>
                    ({
                      ...prev,
                      type: value,
                      additionalSettings: {},
                    }) as LLMProvider,
                )
              }
            />
          </ObsidianSetting>
        </>
      )}

      {!PLAN_PROVIDER_TYPES.includes(formData.type) && (
        <>
          <ObsidianSetting
            name="API Key"
            desc="(leave blank if not required)"
            required={providerTypeInfo.requireApiKey}
          >
            <ObsidianTextInput
              value={formData.apiKey ?? ''}
              placeholder="Enter your API Key"
              type="password"
              onChange={(value: string) => {
                setApiKeyChanged(true)
                setFormData((prev) => ({ ...prev, apiKey: value }))
              }}
            />
          </ObsidianSetting>

          <ObsidianSetting
            name="Base URL"
            desc="(leave blank if using default)"
            required={providerTypeInfo.requireBaseUrl}
          >
            <ObsidianTextInput
              value={formData.baseUrl ?? ''}
              placeholder="Enter base URL"
              onChange={(value: string) =>
                setFormData((prev) => ({ ...prev, baseUrl: value }))
              }
            />
          </ObsidianSetting>
        </>
      )}

      {providerTypeInfo.additionalSettings.map((setting) => (
        <ObsidianSetting
          key={setting.key}
          name={setting.label}
          desc={'description' in setting ? setting.description : undefined}
          required={setting.required}
        >
          {setting.type === 'toggle' ? (
            <ObsidianToggle
              value={
                (formData.additionalSettings as Record<string, boolean>)?.[
                  setting.key
                ] ?? false
              }
              onChange={(value: boolean) =>
                setFormData(
                  (prev) =>
                    ({
                      ...prev,
                      additionalSettings: {
                        ...(prev.additionalSettings ?? {}),
                        [setting.key]: value,
                      },
                    }) as LLMProvider,
                )
              }
            />
          ) : (
            <ObsidianTextInput
              value={
                (formData.additionalSettings as Record<string, string>)?.[
                  setting.key
                ] ?? ''
              }
              placeholder={setting.placeholder}
              onChange={(value: string) =>
                setFormData(
                  (prev) =>
                    ({
                      ...prev,
                      additionalSettings: {
                        ...(prev.additionalSettings ?? {}),
                        [setting.key]: value,
                      },
                    }) as LLMProvider,
                )
              }
            />
          )}
        </ObsidianSetting>
      ))}

      {provider?.id === PROVIDER_TYPES_INFO.openai.defaultProviderId && (
        <OpenAIPlanSetting plugin={plugin} />
      )}

      <ObsidianSetting>
        <ObsidianButton
          text={provider ? 'Save' : 'Add'}
          onClick={handleSubmit}
          cta
        />
        <ObsidianButton text="Cancel" onClick={onClose} />
      </ObsidianSetting>
    </>
  )
}
