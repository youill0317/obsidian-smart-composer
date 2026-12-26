import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

import SmartComposerPlugin from '../../../main'
import { LLMProvider } from '../../../types/provider.types'

import {
  ProviderFormComponent,
  buildProviderForConnectionTest,
} from './ProviderFormModal'

jest.mock('../../common/ObsidianSetting', () => ({
  ObsidianSetting: ({
    name,
    children,
  }: {
    name?: string
    children?: React.ReactNode
  }) => <div data-setting-name={name ?? ''}>{children}</div>,
}))

jest.mock('../../common/ObsidianButton', () => ({
  ObsidianButton: ({
    text,
    disabled,
    cta,
  }: {
    text?: string
    disabled?: boolean
    cta?: boolean
  }) => (
    <button
      type="button"
      data-cta={cta ? 'true' : 'false'}
      disabled={!!disabled}
    >
      {text}
    </button>
  ),
}))

jest.mock('../../common/ObsidianTextInput', () => ({
  ObsidianTextInput: ({
    value,
    placeholder,
    type,
  }: {
    value: string
    placeholder?: string
    type?: string
  }) => (
    <input
      type={type ?? 'text'}
      value={value}
      placeholder={placeholder}
      readOnly
    />
  ),
}))

jest.mock('../../common/ObsidianDropdown', () => ({
  ObsidianDropdown: ({ value }: { value: string }) => (
    <select defaultValue={value} />
  ),
}))

jest.mock('../../common/ObsidianToggle', () => ({
  ObsidianToggle: ({ value }: { value: boolean }) => (
    <input type="checkbox" checked={value} readOnly />
  ),
}))

jest.mock('../../common/ReactModal', () => ({
  ReactModal: class {},
}))

jest.mock('./OpenAIPlanSetting', () => ({
  OpenAIPlanSetting: () => <div data-testid="openai-plan-setting" />,
}))

const mockPlugin = {
  settings: {
    providers: [],
    chatModels: [],
    embeddingModels: [],
  },
  setSettings: jest.fn(),
} as unknown as SmartComposerPlugin

describe('ProviderFormComponent', () => {
  it('renders Test connection button alongside Save and Cancel without initial status badge', () => {
    const provider: LLMProvider = {
      type: 'openai',
      id: 'openai',
      apiKey: 'sk-test',
    }

    const html = renderToStaticMarkup(
      <ProviderFormComponent
        plugin={mockPlugin}
        provider={provider}
        onClose={jest.fn()}
      />,
    )

    expect(html).toContain('>Test connection</button>')
    expect(html).toContain('>Save</button>')
    expect(html).toContain('>Cancel</button>')
    expect(html).not.toContain('smtcmp-provider-test-status')
  })

  it('renders Test connection button for new custom providers and local providers', () => {
    const newProviderHtml = renderToStaticMarkup(
      <ProviderFormComponent
        plugin={mockPlugin}
        provider={null}
        onClose={jest.fn()}
      />,
    )

    expect(newProviderHtml).toContain('>Test connection</button>')
    expect(newProviderHtml).toContain('>Add</button>')

    const ollamaHtml = renderToStaticMarkup(
      <ProviderFormComponent
        plugin={mockPlugin}
        provider={{ type: 'ollama', id: 'ollama' }}
        onClose={jest.fn()}
      />,
    )

    expect(ollamaHtml).toContain('>Test connection</button>')
    expect(ollamaHtml).toContain('>Save</button>')
  })
})

describe('buildProviderForConnectionTest', () => {
  it('preserves saved credentials and credentialsSecretId when API key was not edited', () => {
    const initialProvider: LLMProvider = {
      type: 'openai',
      id: 'openai',
      credentialsSecretId: 'smart-composer-openai',
    }
    const formData: LLMProvider = {
      type: 'openai',
      id: 'openai',
      baseUrl: 'https://proxy.example.com/v1',
      credentialsSecretId: 'smart-composer-openai',
    }
    const savedProviders: LLMProvider[] = [
      {
        type: 'openai',
        id: 'openai',
        apiKey: 'sk-saved-keychain-value',
        credentialsSecretId: 'smart-composer-openai',
      },
    ]

    const result = buildProviderForConnectionTest({
      formData,
      initialProvider,
      apiKeyChanged: false,
      savedProviders,
    })

    expect(result).toEqual({
      type: 'openai',
      id: 'openai',
      baseUrl: 'https://proxy.example.com/v1',
      apiKey: 'sk-saved-keychain-value',
      credentialsSecretId: 'smart-composer-openai',
    })
  })

  it('uses newly typed API key when apiKeyChanged is true and drops credentialsSecretId when cleared', () => {
    const initialProvider: LLMProvider = {
      type: 'openai',
      id: 'openai',
      credentialsSecretId: 'smart-composer-openai',
    }
    const savedProviders: LLMProvider[] = [
      {
        type: 'openai',
        id: 'openai',
        credentialsSecretId: 'smart-composer-openai',
      },
    ]

    const typed = buildProviderForConnectionTest({
      formData: {
        type: 'openai',
        id: 'openai',
        apiKey: 'sk-unsaved-replacement',
        credentialsSecretId: 'smart-composer-openai',
      },
      initialProvider,
      apiKeyChanged: true,
      savedProviders,
    })
    expect(typed.apiKey).toBe('sk-unsaved-replacement')

    const cleared = buildProviderForConnectionTest({
      formData: {
        type: 'openai',
        id: 'openai',
        apiKey: '   ',
        credentialsSecretId: 'smart-composer-openai',
      },
      initialProvider,
      apiKeyChanged: true,
      savedProviders,
    })
    expect(cleared.apiKey).toBe('   ')
    expect(cleared.credentialsSecretId).toBeUndefined()
  })
})
