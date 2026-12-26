import { Notice } from 'obsidian'
import { ReactNode } from 'react'

import { PROVIDER_TYPES_INFO } from '../../../constants'
import { LLMProvider } from '../../../types/provider.types'
import { ObsidianButton } from '../../common/ObsidianButton'
import { ObsidianDropdown } from '../../common/ObsidianDropdown'
import { ObsidianSetting } from '../../common/ObsidianSetting'
import { ObsidianTextInput } from '../../common/ObsidianTextInput'

export type ProviderCapability = 'supportChat' | 'supportEmbedding'

export function getProviderOptionsByCapability(
  providers: readonly LLMProvider[],
  capability: ProviderCapability,
): Record<string, string> {
  return Object.fromEntries(
    providers
      .filter((provider) => PROVIDER_TYPES_INFO[provider.type][capability])
      .map((provider) => [provider.id, provider.id]),
  )
}

export function validateCustomModelBase({
  id,
  providerId,
  existingModels,
  providers,
}: {
  id: string
  providerId: string
  existingModels: readonly { id: string }[]
  providers: readonly { id: string }[]
}): string | null {
  if (existingModels.some((model) => model.id === id)) {
    return 'Model with this ID already exists. Try a different ID.'
  }

  if (!providers.some((provider) => provider.id === providerId)) {
    return 'Provider with this ID does not exist'
  }

  return null
}

export async function submitCustomModelForm({
  id,
  providerId,
  getExistingModels,
  getProviders,
  onSubmit,
  onValidationError,
}: {
  id: string
  providerId: string
  getExistingModels: () => readonly { id: string }[]
  getProviders: () => readonly { id: string }[]
  onSubmit: () => Promise<void> | void
  onValidationError: (message: string) => void
}): Promise<boolean> {
  const validationError = validateCustomModelBase({
    id,
    providerId,
    existingModels: getExistingModels(),
    providers: getProviders(),
  })
  if (validationError) {
    onValidationError(validationError)
    return false
  }

  await onSubmit()
  return true
}

type CustomModelFormModalProps = {
  id: string
  idPlaceholder: string
  onIdChange: (value: string) => void
  providerId: string
  getProviders: () => readonly LLMProvider[]
  providerCapability: ProviderCapability
  onProviderChange: (provider: LLMProvider) => void
  model: string
  onModelChange: (value: string) => void
  getExistingModels: () => readonly { id: string }[]
  onSubmit: () => Promise<void> | void
  onClose: () => void
  children?: ReactNode
}

export function CustomModelFormModal({
  id,
  idPlaceholder,
  onIdChange,
  providerId,
  getProviders,
  providerCapability,
  onProviderChange,
  model,
  onModelChange,
  getExistingModels,
  onSubmit,
  onClose,
  children,
}: CustomModelFormModalProps) {
  const handleSubmit = async () => {
    await submitCustomModelForm({
      id,
      providerId,
      getExistingModels,
      getProviders,
      onSubmit,
      onValidationError: (message) => {
        new Notice(message)
      },
    })
  }

  return (
    <>
      <ObsidianSetting
        name="ID"
        desc="Choose an ID to identify this model in your settings. This is just for your reference."
        required
      >
        <ObsidianTextInput
          value={id}
          placeholder={idPlaceholder}
          onChange={onIdChange}
        />
      </ObsidianSetting>

      <ObsidianSetting name="Provider ID" required>
        <ObsidianDropdown
          value={providerId}
          options={getProviderOptionsByCapability(
            getProviders(),
            providerCapability,
          )}
          onChange={(value: string) => {
            const provider = getProviders().find((p) => p.id === value)
            if (!provider) {
              new Notice(`Provider with ID ${value} not found`)
              return
            }
            onProviderChange(provider)
          }}
        />
      </ObsidianSetting>

      <ObsidianSetting name="Model Name" required>
        <ObsidianTextInput
          value={model}
          placeholder="Enter the model name"
          onChange={onModelChange}
        />
      </ObsidianSetting>

      {children}

      <ObsidianSetting>
        <ObsidianButton text="Add" onClick={handleSubmit} cta />
        <ObsidianButton text="Cancel" onClick={onClose} />
      </ObsidianSetting>
    </>
  )
}
