import { App, Notice } from 'obsidian'
import { useRef, useState } from 'react'
import { ZodIssue } from 'zod'

import { PROVIDER_TYPES_INFO } from '../../../constants'
import { MANUAL_CONTEXT_WINDOW_PROVIDERS } from '../../../core/llm/modelCompatibility'
import SmartComposerPlugin from '../../../main'
import { ChatModel, chatModelSchema } from '../../../types/chat-model.types'
import { PromptLevel } from '../../../types/prompt-level.types'
import { LLMProvider, LLMProviderType } from '../../../types/provider.types'
import { ObsidianButton } from '../../common/ObsidianButton'
import { ObsidianDropdown } from '../../common/ObsidianDropdown'
import { ObsidianSetting } from '../../common/ObsidianSetting'
import { ObsidianTextInput } from '../../common/ObsidianTextInput'
import { ReactModal } from '../../common/ReactModal'
import {
  ContextWindowSetting,
  parseContextWindow,
} from '../sections/models/ContextWindowSetting'

type ChatModelFormData = {
  providerId: string
  providerType: LLMProviderType | ''
  id: string
  model: string
  promptLevel: PromptLevel
}

export type ChatModelInputValidationResult =
  | { ok: true; data: ChatModel }
  | { ok: false; error: string }

export function getDefaultChatProvider(
  providers: readonly LLMProvider[],
): LLMProvider | undefined {
  return providers.find(
    (provider) => PROVIDER_TYPES_INFO[provider.type].supportChat,
  )
}

export function formatChatModelValidationError(
  issues: readonly ZodIssue[],
): string {
  const messages = new Set<string>()
  for (const issue of issues) {
    const field = issue.path[0]
    if (field === 'id') {
      messages.add('Model ID is required.')
    } else if (field === 'providerId') {
      messages.add('Provider is required.')
    } else if (field === 'providerType') {
      messages.add('Selected provider is invalid.')
    } else if (field === 'model') {
      messages.add('Model name is required.')
    } else if (field === 'contextWindow') {
      messages.add('Context window must be a positive integer.')
    } else {
      messages.add('Please check the chat model fields and try again.')
    }
  }
  return Array.from(messages).join('\n')
}

export function validateChatModelInput({
  formData,
  contextWindowInput,
  providers,
  existingModels,
}: {
  formData: Pick<
    ChatModelFormData,
    'id' | 'providerId' | 'model' | 'promptLevel'
  >
  contextWindowInput: string
  providers: readonly LLMProvider[]
  existingModels: readonly Pick<ChatModel, 'id'>[]
}): ChatModelInputValidationResult {
  const trimmedId = formData.id.trim()
  if (!trimmedId) {
    return { ok: false, error: 'Model ID is required.' }
  }

  if (existingModels.some((model) => model.id.trim() === trimmedId)) {
    return {
      ok: false,
      error: 'Model with this ID already exists. Try a different ID.',
    }
  }

  const trimmedProviderId = formData.providerId.trim()
  const provider =
    providers.find((p) => p.id === formData.providerId) ??
    (trimmedProviderId
      ? providers.find((p) => p.id === trimmedProviderId)
      : undefined)
  if (!provider) {
    if (!trimmedProviderId) {
      const hasChatProvider = providers.some(
        (p) => PROVIDER_TYPES_INFO[p.type].supportChat,
      )
      return {
        ok: false,
        error: hasChatProvider
          ? 'Provider is required.'
          : 'No configured provider supports chat models.',
      }
    }
    return { ok: false, error: 'Selected provider does not exist.' }
  }

  if (!PROVIDER_TYPES_INFO[provider.type].supportChat) {
    return {
      ok: false,
      error: 'Selected provider does not support chat models.',
    }
  }

  const trimmedModel = formData.model.trim()
  if (!trimmedModel) {
    return { ok: false, error: 'Model name is required.' }
  }

  const entersContextWindow = MANUAL_CONTEXT_WINDOW_PROVIDERS.includes(
    provider.type,
  )
  const parsedContextWindow = parseContextWindow(contextWindowInput)
  if (entersContextWindow && !parsedContextWindow) {
    return { ok: false, error: 'Context window must be a positive integer.' }
  }

  const candidate = {
    providerId: provider.id,
    providerType: provider.type,
    id: trimmedId,
    model: trimmedModel,
    promptLevel: formData.promptLevel,
    ...(entersContextWindow ? { contextWindow: parsedContextWindow } : {}),
  }

  const validationResult = chatModelSchema.safeParse(candidate)
  if (!validationResult.success) {
    return {
      ok: false,
      error: formatChatModelValidationError(validationResult.error.issues),
    }
  }

  return { ok: true, data: validationResult.data }
}

type AddChatModelModalComponentProps = {
  plugin: SmartComposerPlugin
  onClose: () => void
}

export class AddChatModelModal extends ReactModal<AddChatModelModalComponentProps> {
  constructor(app: App, plugin: SmartComposerPlugin) {
    super({
      app: app,
      Component: AddChatModelModalComponent,
      props: { plugin },
      options: {
        title: 'Add Custom Chat Model',
      },
    })
  }
}

function AddChatModelModalComponent({
  plugin,
  onClose,
}: AddChatModelModalComponentProps) {
  const defaultProvider = getDefaultChatProvider(plugin.settings.providers)
  const [formData, setFormData] = useState<ChatModelFormData>({
    providerId: defaultProvider?.id ?? '',
    providerType: defaultProvider?.type ?? '',
    id: '',
    model: '',
    promptLevel: PromptLevel.Default,
  })
  const [contextWindow, setContextWindow] = useState('')
  const [isSubmitting, setIsSubmitting] = useState(false)
  const isSubmittingRef = useRef(false)
  const entersContextWindow =
    formData.providerType !== '' &&
    MANUAL_CONTEXT_WINDOW_PROVIDERS.includes(formData.providerType)

  const handleSubmit = async () => {
    if (isSubmittingRef.current) return

    const validationResult = validateChatModelInput({
      formData,
      contextWindowInput: contextWindow,
      providers: plugin.settings.providers,
      existingModels: plugin.settings.chatModels,
    })
    if (!validationResult.ok) {
      new Notice(validationResult.error)
      return
    }

    isSubmittingRef.current = true
    setIsSubmitting(true)
    try {
      await plugin.setSettings((current) => ({
        ...current,
        chatModels: [...current.chatModels, validationResult.data],
      }))

      onClose()
    } catch (error) {
      new Notice(
        error instanceof Error ? error.message : 'An unknown error occurred',
      )
    } finally {
      isSubmittingRef.current = false
      setIsSubmitting(false)
    }
  }

  return (
    <>
      <ObsidianSetting
        name="ID"
        desc="Choose an ID to identify this model in your settings. This is just for your reference."
        required
      >
        <ObsidianTextInput
          value={formData.id}
          placeholder="my-custom-model"
          onChange={(value: string) =>
            setFormData((prev) => ({ ...prev, id: value }))
          }
        />
      </ObsidianSetting>

      <ObsidianSetting name="Provider ID" required>
        <ObsidianDropdown
          value={formData.providerId}
          options={Object.fromEntries(
            plugin.settings.providers
              .filter(
                (provider) => PROVIDER_TYPES_INFO[provider.type].supportChat,
              )
              .map((provider) => [provider.id, provider.id]),
          )}
          onChange={(value: string) => {
            const provider = plugin.settings.providers.find(
              (p) => p.id === value,
            )
            if (!provider) {
              new Notice(`Provider with ID ${value} not found`)
              return
            }
            setFormData((prev) => ({
              ...prev,
              providerId: value,
              providerType: provider.type,
            }))
          }}
        />
      </ObsidianSetting>

      <ObsidianSetting name="Model Name" required>
        <ObsidianTextInput
          value={formData.model}
          placeholder="Enter the model name"
          onChange={(value: string) =>
            setFormData((prev) => ({ ...prev, model: value }))
          }
        />
      </ObsidianSetting>

      {entersContextWindow && (
        <ContextWindowSetting
          value={contextWindow}
          onChange={setContextWindow}
          required
        />
      )}

      <ObsidianSetting
        name="Prompt Level"
        desc={`Choose how complex the system prompt should be. Select "simple" for small models that ignore user questions and just repeat back instructions.`}
        required
      >
        <ObsidianDropdown
          value={(formData.promptLevel ?? PromptLevel.Default).toString()}
          options={{
            [PromptLevel.Default]: 'default',
            [PromptLevel.Simple]: 'simple',
          }}
          onChange={(value: string) =>
            setFormData((prev) => ({
              ...prev,
              promptLevel: Number(value) as PromptLevel,
            }))
          }
        />
      </ObsidianSetting>

      <ObsidianSetting>
        <ObsidianButton
          text="Add"
          onClick={handleSubmit}
          disabled={isSubmitting}
          cta
        />
        <ObsidianButton text="Cancel" onClick={onClose} />
      </ObsidianSetting>
    </>
  )
}
