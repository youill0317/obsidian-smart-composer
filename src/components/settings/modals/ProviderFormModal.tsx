import { AlertCircle, CheckCircle2, Loader2 } from 'lucide-react'
import { App, Notice } from 'obsidian'
import { useEffect, useRef, useState } from 'react'

import { PLAN_PROVIDER_TYPES, PROVIDER_TYPES_INFO } from '../../../constants'
import { testProviderConnection } from '../../../core/llm/manager'
import { resolveAutoMatchedEmbeddingModel } from '../../../core/rag/embeddingProvider'
import SmartComposerPlugin from '../../../main'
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

export type ProviderFormComponentProps = {
  plugin: SmartComposerPlugin
  provider: LLMProvider | null // null for new provider
  onClose: () => void
}

type ConnectionTestState =
  | { status: 'idle' }
  | { status: 'testing' }
  | { status: 'success'; message: string }
  | { status: 'error'; message: string }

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

export function buildProviderForConnectionTest({
  formData,
  initialProvider,
  apiKeyChanged,
  savedProviders,
}: {
  formData: LLMProvider
  initialProvider: LLMProvider | null
  apiKeyChanged: boolean
  savedProviders: LLMProvider[]
}): LLMProvider {
  const hasEnteredApiKey = !!formData.apiKey?.trim()
  if (!initialProvider) {
    return apiKeyChanged && !hasEnteredApiKey
      ? { ...formData, credentialsSecretId: undefined }
      : formData
  }

  const savedItem = savedProviders.find((item) => item.id === formData.id)
  if (!savedItem) {
    return apiKeyChanged && !hasEnteredApiKey
      ? { ...formData, credentialsSecretId: undefined }
      : formData
  }

  const merged: LLMProvider = {
    ...savedItem,
    ...formData,
    apiKey: apiKeyChanged
      ? formData.apiKey
      : (savedItem.apiKey ?? formData.apiKey),
    credentialsSecretId:
      apiKeyChanged && !hasEnteredApiKey
        ? undefined
        : (savedItem.credentialsSecretId ?? formData.credentialsSecretId),
  } as LLMProvider

  if (merged.type === 'openai-plan' && savedItem.type === 'openai-plan') {
    return {
      ...merged,
      oauth: savedItem.oauth ?? merged.oauth,
      registration: savedItem.registration ?? merged.registration,
    }
  }

  return merged
}

export function ProviderFormComponent({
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
  const [connectionTestState, setConnectionTestState] =
    useState<ConnectionTestState>({ status: 'idle' })
  const testAbortControllerRef = useRef<AbortController | null>(null)
  const testRequestIdRef = useRef(0)

  useEffect(() => {
    return () => {
      testAbortControllerRef.current?.abort()
      testAbortControllerRef.current = null
    }
  }, [])

  const resetConnectionTest = () => {
    testRequestIdRef.current += 1
    testAbortControllerRef.current?.abort()
    testAbortControllerRef.current = null
    setConnectionTestState({ status: 'idle' })
  }

  const handleTestConnection = async () => {
    testAbortControllerRef.current?.abort()
    const controller = new AbortController()
    testAbortControllerRef.current = controller
    const requestId = ++testRequestIdRef.current
    setConnectionTestState({ status: 'testing' })

    try {
      const candidateProvider = buildProviderForConnectionTest({
        formData,
        initialProvider: provider,
        apiKeyChanged,
        savedProviders: plugin.settings.providers,
      })
      const secretStorage =
        typeof plugin.app?.secretStorage?.getSecret === 'function'
          ? plugin.app.secretStorage
          : undefined
      const result = await testProviderConnection({
        provider: candidateProvider,
        settings: plugin.settings,
        setSettings: provider ? plugin.setSettings.bind(plugin) : undefined,
        secretStorage,
        options: { signal: controller.signal },
      })
      if (testRequestIdRef.current !== requestId) return
      testAbortControllerRef.current = null
      setConnectionTestState(
        result.ok
          ? { status: 'success', message: result.message }
          : { status: 'error', message: result.message },
      )
    } catch {
      if (testRequestIdRef.current !== requestId) return
      testAbortControllerRef.current = null
      if (!controller.signal.aborted) {
        setConnectionTestState({
          status: 'error',
          message: 'Connection test failed.',
        })
      }
    }
  }

  const handleSubmit = async () => {
    testAbortControllerRef.current?.abort()
    testAbortControllerRef.current = null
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
              onChange={(value: string) => {
                resetConnectionTest()
                setFormData(
                  (prev) =>
                    ({
                      ...prev,
                      type: value,
                      additionalSettings: {},
                    }) as LLMProvider,
                )
              }}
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
                resetConnectionTest()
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
              onChange={(value: string) => {
                resetConnectionTest()
                setFormData((prev) => ({ ...prev, baseUrl: value }))
              }}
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
              onChange={(value: boolean) => {
                resetConnectionTest()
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
              }}
            />
          ) : (
            <ObsidianTextInput
              value={
                (formData.additionalSettings as Record<string, string>)?.[
                  setting.key
                ] ?? ''
              }
              placeholder={setting.placeholder}
              onChange={(value: string) => {
                resetConnectionTest()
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
              }}
            />
          )}
        </ObsidianSetting>
      ))}

      {provider?.id === PROVIDER_TYPES_INFO.openai.defaultProviderId && (
        <OpenAIPlanSetting plugin={plugin} />
      )}

      {connectionTestState.status !== 'idle' && (
        <div
          className={`smtcmp-provider-test-status smtcmp-provider-test-status--${connectionTestState.status}`}
          role="status"
          aria-live="polite"
        >
          {connectionTestState.status === 'testing' && (
            <>
              <Loader2
                className="smtcmp-provider-test-status-icon smtcmp-provider-test-status-icon--spin"
                size={14}
                aria-hidden="true"
              />
              <span>Testing connection...</span>
            </>
          )}
          {connectionTestState.status === 'success' && (
            <>
              <CheckCircle2
                className="smtcmp-provider-test-status-icon"
                size={14}
                aria-hidden="true"
              />
              <span>{connectionTestState.message}</span>
            </>
          )}
          {connectionTestState.status === 'error' && (
            <>
              <AlertCircle
                className="smtcmp-provider-test-status-icon"
                size={14}
                aria-hidden="true"
              />
              <span>{connectionTestState.message}</span>
            </>
          )}
        </div>
      )}

      <ObsidianSetting>
        <ObsidianButton
          text={
            connectionTestState.status === 'testing'
              ? 'Testing...'
              : 'Test connection'
          }
          onClick={() => void handleTestConnection()}
          disabled={connectionTestState.status === 'testing'}
        />
        <ObsidianButton
          text={provider ? 'Save' : 'Add'}
          onClick={() => void handleSubmit()}
          cta
        />
        <ObsidianButton text="Cancel" onClick={onClose} />
      </ObsidianSetting>
    </>
  )
}
