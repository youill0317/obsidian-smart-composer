import { PROVIDER_TYPES_INFO } from '../../constants'
import {
  SecretStorageReader,
  resolveProviderCredentials,
} from '../../settings/credentialSettingsStore'
import {
  SettingsSetter,
  SmartComposerSettings,
} from '../../settings/schema/setting.types'
import { ChatModel } from '../../types/chat-model.types'
import { LLMProvider, llmProviderSchema } from '../../types/provider.types'

import { AnthropicProvider } from './anthropic'
import { AzureOpenAIProvider } from './azureOpenaiProvider'
import {
  BaseLLMProvider,
  ProviderConnectionTestOptions,
  createConnectionTestSignal,
  formatConnectionTestError,
} from './base'
import { DeepSeekStudioProvider } from './deepseekStudioProvider'
import {
  LLMAPIKeyInvalidException,
  LLMAPIKeyNotSetException,
  LLMModelNotFoundException,
} from './exception'
import { GeminiProvider } from './gemini'
import { LmStudioProvider } from './lmStudioProvider'
import { MistralProvider } from './mistralProvider'
import { OllamaProvider } from './ollama'
import { OpenAIAuthenticatedProvider } from './openai'
import { OpenAICodexProvider } from './openaiCodexProvider'
import { OpenAICompatibleProvider } from './openaiCompatibleProvider'
import { OpenRouterProvider } from './openRouterProvider'
import { PerplexityProvider } from './perplexityProvider'
import { VoyageProvider } from './voyageProvider'
import { XaiProvider } from './xaiProvider'

/*
 * OpenAI, OpenAI-compatible, and Anthropic providers include token usage statistics
 * in the final chunk of the stream (following OpenAI's behavior).
 */

type OnProviderUpdate = (
  targetProviderId: string,
  update: Partial<LLMProvider>,
) => Promise<void>

export type ProviderConnectionTestResult =
  | { ok: true; message: string }
  | { ok: false; message: string }

function createProviderUpdateHandler(
  configured: LLMProvider,
  setSettings?: SettingsSetter,
): OnProviderUpdate | undefined {
  if (!setSettings) return undefined

  let expectedOauth = JSON.stringify(
    'oauth' in configured ? configured.oauth : undefined,
  )
  return async (targetProviderId: string, update: Partial<LLMProvider>) => {
    await setSettings((current) => {
      const latest = current.providers.find(
        (item) => item.id === targetProviderId,
      )
      const latestOauth = JSON.stringify(
        latest && 'oauth' in latest ? latest.oauth : undefined,
      )
      // Adopting tokens another client already saved is always safe.
      const isSync =
        'oauth' in update && JSON.stringify(update.oauth) === latestOauth
      if (
        !latest ||
        latest.type !== configured.type ||
        (latestOauth !== expectedOauth && !isSync)
      ) {
        throw new Error(
          'Credentials changed while the request was running. Please retry.',
        )
      }
      return {
        ...current,
        providers: current.providers.map((item) =>
          item.id === targetProviderId
            ? ({ ...item, ...update } as LLMProvider)
            : item,
        ),
      }
    })
    if ('oauth' in update) expectedOauth = JSON.stringify(update.oauth)
  }
}

export function createProviderClient({
  provider,
  onProviderUpdate,
}: {
  provider: LLMProvider
  onProviderUpdate?: OnProviderUpdate
}): BaseLLMProvider<LLMProvider> {
  // Providers rotate OAuth tokens internally. Never mutate a settings snapshot.
  const parsedProvider = llmProviderSchema.parse(provider)

  switch (parsedProvider.type) {
    case 'openai-plan': {
      return new OpenAICodexProvider(parsedProvider, onProviderUpdate)
    }
    case 'anthropic': {
      return new AnthropicProvider(parsedProvider)
    }
    case 'openai': {
      return new OpenAIAuthenticatedProvider(parsedProvider)
    }
    case 'gemini': {
      return new GeminiProvider(parsedProvider)
    }
    case 'openrouter': {
      return new OpenRouterProvider(parsedProvider)
    }
    case 'ollama': {
      return new OllamaProvider(parsedProvider)
    }
    case 'lm-studio': {
      return new LmStudioProvider(parsedProvider)
    }
    case 'deepseek': {
      return new DeepSeekStudioProvider(parsedProvider)
    }
    case 'perplexity': {
      return new PerplexityProvider(parsedProvider)
    }
    case 'mistral': {
      return new MistralProvider(parsedProvider)
    }
    case 'voyage': {
      return new VoyageProvider(parsedProvider)
    }
    case 'xai': {
      return new XaiProvider(parsedProvider)
    }
    case 'microsoft-ai': {
      throw new Error(
        'Microsoft AI provider is only supported for voice transcription.',
      )
    }
    case 'azure-openai': {
      return new AzureOpenAIProvider(parsedProvider)
    }
    case 'openai-compatible': {
      return new OpenAICompatibleProvider(parsedProvider)
    }
  }
}

export function getProviderClient({
  providerId,
  settings,
  setSettings,
}: {
  providerId: string
  settings: SmartComposerSettings
  setSettings?: SettingsSetter
}): BaseLLMProvider<LLMProvider> {
  const configured = settings.providers.find((p) => p.id === providerId)
  if (!configured) {
    throw new Error(`Provider ${providerId} not found`)
  }

  return createProviderClient({
    provider: configured,
    onProviderUpdate: createProviderUpdateHandler(configured, setSettings),
  })
}

const DEFAULT_AZURE_SPEECH_REGION = 'eastus'

async function testMicrosoftAiConnection(
  provider: Extract<LLMProvider, { type: 'microsoft-ai' }>,
  options?: ProviderConnectionTestOptions,
): Promise<void> {
  if (!provider.apiKey) {
    throw new LLMAPIKeyNotSetException(
      `Provider ${provider.id} API key is missing. Please set it in settings menu.`,
    )
  }

  const region = provider.additionalSettings?.region?.trim()
  const resolvedRegion =
    region && region.length > 0 ? region : DEFAULT_AZURE_SPEECH_REGION
  const endpoint = provider.baseUrl
    ? provider.baseUrl.replace(/\/+$/, '')
    : `https://${resolvedRegion}.api.cognitive.microsoft.com`

  const { signal, timeoutMs, didTimeout, cleanup } =
    createConnectionTestSignal(options)
  try {
    const response = await fetch(`${endpoint}/sts/v1.0/issueToken`, {
      method: 'POST',
      headers: {
        'Ocp-Apim-Subscription-Key': provider.apiKey,
      },
      signal,
    })
    if (response.status === 401 || response.status === 403) {
      throw new LLMAPIKeyInvalidException(
        `Provider ${provider.id} API key is invalid. Please update it in settings menu.`,
      )
    }
    if (!response.ok) {
      throw new Error(
        `Microsoft AI connection test failed with status ${response.status}.`,
      )
    }
  } catch (error) {
    if (didTimeout()) {
      const timeoutError = new Error(
        `Connection timed out after ${Math.round(timeoutMs / 1000)} seconds.`,
      )
      timeoutError.name = 'TimeoutError'
      throw timeoutError
    }
    throw error
  } finally {
    cleanup()
  }
}

function getEffectiveLocalBaseUrl(provider: LLMProvider): string | undefined {
  if (provider.baseUrl?.trim()) {
    return provider.baseUrl.trim().replace(/\/+$/, '')
  }
  if (provider.type === 'ollama') return 'http://127.0.0.1:11434'
  if (provider.type === 'lm-studio') return 'http://127.0.0.1:1234'
  return undefined
}

function hasInlineCredentials(provider: LLMProvider): boolean {
  const hasApiKey = !!provider.apiKey && provider.apiKey.length > 0
  const hasOauth = 'oauth' in provider && !!provider.oauth
  return hasApiKey || hasOauth
}

function resolveConnectionTestProvider(
  provider: LLMProvider,
  settings?: SmartComposerSettings,
  secretStorage?: SecretStorageReader,
): LLMProvider {
  const fromStorage = resolveProviderCredentials(provider, secretStorage)
  if (hasInlineCredentials(fromStorage) || !fromStorage.credentialsSecretId) {
    return fromStorage
  }

  const saved = settings?.providers.find(
    (item) =>
      item.id === fromStorage.id &&
      item.type === fromStorage.type &&
      item.credentialsSecretId === fromStorage.credentialsSecretId,
  )
  if (!saved || !hasInlineCredentials(saved)) {
    return fromStorage
  }

  if (fromStorage.type === 'openai-plan' && saved.type === 'openai-plan') {
    return {
      ...fromStorage,
      apiKey: saved.apiKey ?? fromStorage.apiKey,
      oauth: saved.oauth ?? fromStorage.oauth,
      registration: fromStorage.registration ?? saved.registration,
    }
  }

  return {
    ...fromStorage,
    apiKey: saved.apiKey ?? fromStorage.apiKey,
  }
}

export async function testProviderConnection({
  provider,
  settings,
  setSettings,
  secretStorage,
  options,
}: {
  provider: LLMProvider
  settings?: SmartComposerSettings
  setSettings?: SettingsSetter
  secretStorage?: SecretStorageReader
  options?: ProviderConnectionTestOptions
}): Promise<ProviderConnectionTestResult> {
  const providerInfo = PROVIDER_TYPES_INFO[provider.type]
  const normalized: LLMProvider = {
    ...provider,
    id: provider.id.trim() || provider.type,
    ...(provider.apiKey !== undefined && { apiKey: provider.apiKey.trim() }),
    ...(provider.baseUrl !== undefined && { baseUrl: provider.baseUrl.trim() }),
  }

  const validation = llmProviderSchema.safeParse(normalized)
  if (!validation.success) {
    return {
      ok: false,
      message: validation.error.issues.map((issue) => issue.message).join('. '),
    }
  }

  const parsedProvider = resolveConnectionTestProvider(
    validation.data,
    settings,
    secretStorage,
  )
  try {
    if (parsedProvider.type === 'microsoft-ai') {
      await testMicrosoftAiConnection(parsedProvider, options)
    } else {
      const onProviderUpdate =
        setSettings && provider.id.trim()
          ? createProviderUpdateHandler(parsedProvider, setSettings)
          : undefined
      const client = createProviderClient({
        provider: parsedProvider,
        onProviderUpdate,
      })
      await client.testConnection(options)
    }
    return {
      ok: true,
      message: 'Connection successful',
    }
  } catch (error) {
    if (options?.signal?.aborted) {
      throw error
    }
    return {
      ok: false,
      message: formatConnectionTestError(error, {
        providerLabel: providerInfo.label,
        apiKey:
          parsedProvider.apiKey ??
          ('oauth' in parsedProvider
            ? parsedProvider.oauth?.accessToken
            : undefined),
        baseUrl: getEffectiveLocalBaseUrl(parsedProvider),
        isLocal:
          parsedProvider.type === 'ollama' ||
          parsedProvider.type === 'lm-studio',
      }),
    }
  }
}

export function getChatModelClient({
  modelId,
  settings,
  setSettings,
}: {
  modelId: string
  settings: SmartComposerSettings
  setSettings: SettingsSetter
}): {
  providerClient: BaseLLMProvider<LLMProvider>
  model: ChatModel
} {
  const chatModel = settings.chatModels.find((model) => model.id === modelId)
  if (!chatModel) {
    throw new LLMModelNotFoundException(`Chat model ${modelId} not found`)
  }

  const providerClient = getProviderClient({
    providerId: chatModel.providerId,
    settings,
    setSettings,
  })

  return {
    providerClient,
    model: chatModel,
  }
}
