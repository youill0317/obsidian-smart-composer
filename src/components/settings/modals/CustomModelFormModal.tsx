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

type CustomModelFormModalProps = {
  id: string
  idPlaceholder: string
  onIdChange: (value: string) => void
  providerId: string
  providers: readonly LLMProvider[]
  providerCapability: ProviderCapability
  onProviderChange: (provider: LLMProvider) => void
  model: string
  onModelChange: (value: string) => void
  existingModels: readonly { id: string }[]
  onSubmit: () => Promise<void> | void
  onClose: () => void
  children?: ReactNode
}

export function CustomModelFormModal({
  id,
  idPlaceholder,
  onIdChange,
  providerId,
  providers,
  providerCapability,
  onProviderChange,
  model,
  onModelChange,
  existingModels,
  onSubmit,
  onClose,
  children,
}: CustomModelFormModalProps) {
  const handleSubmit = async () => {
    const validationError = validateCustomModelBase({
      id,
      providerId,
      existingModels,
      providers,
    })
    if (validationError) {
      new Notice(validationError)
      return
    }

    await onSubmit()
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
            providers,
            providerCapability,
          )}
          onChange={(value: string) => {
            const provider = providers.find((p) => p.id === value)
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
