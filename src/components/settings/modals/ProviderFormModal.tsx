import { App, Notice } from 'obsidian'
import { useEffect, useRef, useState } from 'react'

import { PLAN_PROVIDER_TYPES, PROVIDER_TYPES_INFO } from '../../../constants'
import { getProviderClient } from '../../../core/llm/manager'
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

const TEMP_CONNECTION_TEST_PROVIDER_ID = '__provider-connection-test__'
const CONNECTION_TEST_UNSUPPORTED_PROVIDER_TYPES: readonly LLMProviderType[] = [
  ...PLAN_PROVIDER_TYPES,
  'microsoft-ai',
  'perplexity',
  'voyage',
]

export function supportsConnectionTest(type: LLMProviderType): boolean {
  return !CONNECTION_TEST_UNSUPPORTED_PROVIDER_TYPES.includes(type)
}

export type ConnectionTestState =
  | { status: 'idle' }
  | { status: 'testing' }
  | { status: 'success'; message: string }
  | { status: 'error'; message: string }

export function ConnectionTestStatus({
  state,
}: {
  state: ConnectionTestState
}) {
  if (state.status === 'idle') {
    return null
  }

  return (
    <div
      className={`smtcmp-provider-connection-test smtcmp-provider-connection-test--${state.status}`}
      role="status"
      aria-live="polite"
    >
      {state.status === 'testing' ? 'Testing connection...' : state.message}
    </div>
  )
}

export function getApiKeyDescription(requireApiKey: boolean): string {
  return requireApiKey
    ? 'Required for this provider'
    : '(leave blank if not required)'
}

export async function testProviderConnection({
  plugin,
  formData,
  signal,
}: {
  plugin: SmartComposerPlugin
  formData: LLMProvider
  signal?: AbortSignal
}): Promise<void> {
  const candidateProvider: LLMProvider = {
    ...formData,
    id: formData.id.trim() || TEMP_CONNECTION_TEST_PROVIDER_ID,
  }

  const validationResult = llmProviderSchema.safeParse(candidateProvider)
  if (!validationResult.success) {
    throw new Error(
      validationResult.error.issues.map((v) => v.message).join('\n'),
    )
  }

  const validatedProvider = validationResult.data
  if (!supportsConnectionTest(validatedProvider.type)) {
    throw new Error('Connection testing is not supported for this provider.')
  }

  const providerTypeInfo = PROVIDER_TYPES_INFO[validatedProvider.type]

  if (providerTypeInfo.requireApiKey && !validatedProvider.apiKey?.trim()) {
    throw new Error('API key is required.')
  }

  const tempSettings: SmartComposerSettings = {
    ...plugin.settings,
    providers: [
      ...plugin.settings.providers.filter((p) => p.id !== validatedProvider.id),
      validatedProvider,
    ],
  }

  const providerClient = getProviderClient({
    providerId: validatedProvider.id,
    settings: tempSettings,
  })

  await providerClient.testConnection({ signal })
}

export type ProviderFormComponentProps = {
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

  useEffect(() => {
    return () => {
      testAbortControllerRef.current?.abort()
    }
  }, [])

  const resetConnectionTestState = () => {
    setConnectionTestState((prev) =>
      prev.status === 'idle' ? prev : { status: 'idle' },
    )
  }

  const handleTestConnection = async () => {
    testAbortControllerRef.current?.abort()
    const abortController = new AbortController()
    testAbortControllerRef.current = abortController

    setConnectionTestState({ status: 'testing' })
    try {
      await testProviderConnection({
        plugin,
        formData,
        signal: abortController.signal,
      })
      if (abortController.signal.aborted) return
      setConnectionTestState({
        status: 'success',
        message: 'Connection succeeded.',
      })
    } catch (error) {
      if (abortController.signal.aborted) return
      setConnectionTestState({
        status: 'error',
        message:
          error instanceof Error && error.message
            ? error.message
            : 'Connection failed.',
      })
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
              onChange={(value: string) => {
                resetConnectionTestState()
                setFormData((prev) => ({ ...prev, id: value }))
              }}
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
                resetConnectionTestState()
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
            desc={getApiKeyDescription(providerTypeInfo.requireApiKey)}
            required={providerTypeInfo.requireApiKey}
          >
            <ObsidianTextInput
              value={formData.apiKey ?? ''}
              placeholder="Enter your API Key"
              type="password"
              onChange={(value: string) => {
                setApiKeyChanged(true)
                resetConnectionTestState()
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
                resetConnectionTestState()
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
                resetConnectionTestState()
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
                resetConnectionTestState()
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

      <ConnectionTestStatus state={connectionTestState} />

      <ObsidianSetting>
        {supportsConnectionTest(formData.type) && (
          <ObsidianButton
            text={
              connectionTestState.status === 'testing'
                ? 'Testing...'
                : 'Test connection'
            }
            onClick={() => void handleTestConnection()}
            disabled={connectionTestState.status === 'testing'}
          />
        )}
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
