import { App, Notice } from 'obsidian'
import { useEffect, useRef, useState } from 'react'

import { PLAN_PROVIDER_TYPES, PROVIDER_TYPES_INFO } from '../../../constants'
import { getProviderClient } from '../../../core/llm/manager'
import { resolveAutoMatchedEmbeddingModel } from '../../../core/rag/embeddingProvider'
import SmartComposerPlugin from '../../../main'
import { SmartComposerSettings } from '../../../settings/schema/setting.types'
import { ChatModel } from '../../../types/chat-model.types'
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

type TestConnectionStatus =
  | { state: 'idle' }
  | { state: 'testing' }
  | { state: 'success'; message: string }
  | { state: 'error'; message: string }

export function getApiKeyDescription(requireApiKey: boolean): string {
  return requireApiKey ? 'API key is required' : '(leave blank if not required)'
}

function selectConnectionTestChatModel(
  settings: SmartComposerSettings,
  provider: LLMProvider,
): ChatModel | undefined {
  const matchingModels = settings.chatModels.filter(
    (model) =>
      model.providerId === provider.id && model.providerType === provider.type,
  )
  if (matchingModels.length === 0) {
    return undefined
  }
  return (
    matchingModels.find(
      (model) => model.id === settings.chatModelId && (model.enable ?? true),
    ) ??
    matchingModels.find((model) => model.enable ?? true) ??
    matchingModels[0]
  )
}

export async function testProviderConnection({
  provider,
  settings,
  signal,
}: {
  provider: LLMProvider
  settings: SmartComposerSettings
  signal?: AbortSignal
}): Promise<void> {
  const candidateProvider: LLMProvider = {
    ...provider,
    id: provider.id.trim() || '__provider-connection-test__',
  }
  const validationResult = llmProviderSchema.safeParse(candidateProvider)
  if (!validationResult.success) {
    throw new Error(
      validationResult.error.issues.map((v) => v.message).join('\n'),
    )
  }

  const validatedProvider = validationResult.data
  const draftSettings: SmartComposerSettings = {
    ...settings,
    providers: [
      ...settings.providers.filter((p) => p.id !== validatedProvider.id),
      validatedProvider,
    ],
  }

  const chatModel = selectConnectionTestChatModel(
    draftSettings,
    validatedProvider,
  )
  const client = getProviderClient({
    providerId: validatedProvider.id,
    settings: draftSettings,
  })
  await client.testConnection({ signal, chatModel })
}

export function ProviderFormComponent({
  plugin,
  provider,
  onClose,
}: ProviderFormComponentProps) {
  const [apiKeyChanged, setApiKeyChanged] = useState(false)
  const [testStatus, setTestStatus] = useState<TestConnectionStatus>({
    state: 'idle',
  })
  const testRequestIdRef = useRef(0)
  const abortControllerRef = useRef<AbortController | null>(null)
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

  useEffect(() => {
    return () => {
      testRequestIdRef.current += 1
      abortControllerRef.current?.abort()
      abortControllerRef.current = null
    }
  }, [])

  const invalidateTestConnection = () => {
    testRequestIdRef.current += 1
    abortControllerRef.current?.abort()
    abortControllerRef.current = null
    setTestStatus((prev) => (prev.state === 'idle' ? prev : { state: 'idle' }))
  }

  const updateFormData = (updater: (prev: LLMProvider) => LLMProvider) => {
    invalidateTestConnection()
    setFormData(updater)
  }

  const handleTestConnection = async () => {
    testRequestIdRef.current += 1
    const requestId = testRequestIdRef.current
    abortControllerRef.current?.abort()
    const controller = new AbortController()
    abortControllerRef.current = controller
    setTestStatus({ state: 'testing' })

    try {
      await testProviderConnection({
        provider: formData,
        settings: plugin.settings,
        signal: controller.signal,
      })
      if (testRequestIdRef.current !== requestId) return
      setTestStatus({ state: 'success', message: 'Connection succeeded.' })
    } catch (error) {
      if (testRequestIdRef.current !== requestId) return
      const message =
        error instanceof Error && error.message
          ? error.message
          : 'Connection test failed.'
      setTestStatus({ state: 'error', message })
    } finally {
      if (abortControllerRef.current === controller) {
        abortControllerRef.current = null
      }
    }
  }

  const handleSubmit = async () => {
    let autoMatchedModel: {
      embeddingModelId: string
      providerLabel?: string
    } | null = null

    if (provider) {
      const newProviders = [...plugin.settings.providers]
      const currentProviderIndex = newProviders.findIndex(
        (v) => v.id === formData.id,
      )

      if (currentProviderIndex === -1) {
        new Notice(`No provider found with this ID`)
        return
      }

      const validationResult = llmProviderSchema.safeParse(formData)
      if (!validationResult.success) {
        new Notice(
          validationResult.error.issues.map((v) => v.message).join('\n'),
        )
        return
      }

      await plugin.setSettings((current) => {
        let savedProvider: LLMProvider | null = null
        const providers = current.providers.map((item) => {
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
        const nextSettings = {
          ...current,
          providers,
        }
        if (savedProvider) {
          const match = resolveAutoMatchedEmbeddingModel(
            nextSettings,
            savedProvider,
          )
          if (match.switched) {
            autoMatchedModel = {
              embeddingModelId: match.embeddingModelId,
              providerLabel: match.providerLabel,
            }
            return {
              ...nextSettings,
              embeddingModelId: match.embeddingModelId,
            }
          }
        }
        return nextSettings
      })
    } else {
      if (
        plugin.settings.providers.some((p: LLMProvider) => p.id === formData.id)
      ) {
        new Notice('Provider with this ID already exists. Try a different ID.')
        return
      }

      const validationResult = llmProviderSchema.safeParse(formData)
      if (!validationResult.success) {
        new Notice(
          validationResult.error.issues.map((v) => v.message).join('\n'),
        )
        return
      }

      await plugin.setSettings((current) => {
        const nextSettings = {
          ...current,
          providers: [...current.providers, formData],
        }
        const match = resolveAutoMatchedEmbeddingModel(nextSettings, formData)
        if (match.switched) {
          autoMatchedModel = {
            embeddingModelId: match.embeddingModelId,
            providerLabel: match.providerLabel,
          }
          return {
            ...nextSettings,
            embeddingModelId: match.embeddingModelId,
          }
        }
        return nextSettings
      })
    }

    if (autoMatchedModel) {
      const matched = autoMatchedModel as {
        embeddingModelId: string
        providerLabel?: string
      }
      new Notice(
        `Embedding model automatically switched to ${matched.embeddingModelId}${matched.providerLabel ? ` (${matched.providerLabel})` : ''}.`,
      )
    }

    onClose()
  }

  const providerTypeInfo = PROVIDER_TYPES_INFO[formData.type]
  const isPlanProvider = PLAN_PROVIDER_TYPES.includes(formData.type)
  const canTestConnection = !isPlanProvider && formData.type !== 'microsoft-ai'
  const isTesting = testStatus.state === 'testing'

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
                updateFormData((prev) => ({ ...prev, id: value }))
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
                updateFormData(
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

      {!isPlanProvider && (
        <>
          <ObsidianSetting
            name="API Key"
            desc={getApiKeyDescription(providerTypeInfo.requireApiKey)}
            required={providerTypeInfo.requireApiKey}
          >
            <ObsidianTextInput
              value={formData.apiKey ?? ''}
              placeholder="Enter your API Key"
              type="password"
              onChange={(value: string) => {
                setApiKeyChanged(true)
                updateFormData((prev) => ({ ...prev, apiKey: value }))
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
                updateFormData((prev) => ({ ...prev, baseUrl: value }))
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
                updateFormData(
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
                updateFormData(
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

      {provider?.type === 'openai-plan' && (
        <OpenAIPlanSetting plugin={plugin} />
      )}

      {testStatus.state !== 'idle' && (
        <div
          className={
            testStatus.state === 'success'
              ? 'smtcmp-provider-test-status smtcmp-provider-test-status-success'
              : testStatus.state === 'error'
                ? 'smtcmp-provider-test-status smtcmp-provider-test-status-error'
                : 'smtcmp-provider-test-status'
          }
          role={testStatus.state === 'error' ? 'alert' : 'status'}
          aria-live="polite"
        >
          {testStatus.state === 'testing'
            ? 'Testing connection...'
            : testStatus.message}
        </div>
      )}

      {isPlanProvider ? (
        <ObsidianSetting>
          <ObsidianButton text="Close" onClick={onClose} />
        </ObsidianSetting>
      ) : (
        <ObsidianSetting>
          {canTestConnection && (
            <ObsidianButton
              text={isTesting ? 'Testing...' : 'Test connection'}
              onClick={handleTestConnection}
              disabled={isTesting}
            />
          )}
          <ObsidianButton
            text={provider ? 'Save' : 'Add'}
            onClick={handleSubmit}
            cta
          />
          <ObsidianButton text="Cancel" onClick={onClose} />
        </ObsidianSetting>
      )}
    </>
  )
}
