import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

import { getProviderClient } from '../../../core/llm/manager'
import SmartComposerPlugin from '../../../main'
import { smartComposerSettingsSchema } from '../../../settings/schema/setting.types'
import { LLMProvider } from '../../../types/provider.types'

import {
  ProviderFormComponent,
  getApiKeyDescription,
  testProviderConnection,
} from './ProviderFormModal'

jest.mock('../../../core/llm/manager', () => ({
  getProviderClient: jest.fn(),
}))

jest.mock('../../common/ObsidianSetting', () => ({
  ObsidianSetting: ({
    name,
    desc,
    required,
    children,
  }: {
    name?: string
    desc?: string
    required?: boolean
    children?: React.ReactNode
  }) => (
    <div
      data-setting-name={name ?? ''}
      data-setting-desc={desc ?? ''}
      data-setting-required={required ? 'true' : 'false'}
    >
      {children}
    </div>
  ),
}))

jest.mock('../../common/ObsidianButton', () => ({
  ObsidianButton: ({
    text,
    disabled,
  }: {
    text?: string
    disabled?: boolean
  }) => (
    <button type="button" disabled={disabled}>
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
    <select value={value} onChange={() => undefined} />
  ),
}))

jest.mock('../../common/ObsidianToggle', () => ({
  ObsidianToggle: ({ value }: { value: boolean }) => (
    <input type="checkbox" checked={value} readOnly />
  ),
}))

jest.mock('./OpenAIPlanSetting', () => ({
  OpenAIPlanSetting: () => (
    <div data-testid="openai-plan-setting">ChatGPT Plan</div>
  ),
}))

const mockedGetProviderClient = jest.mocked(getProviderClient)

describe('ProviderFormModal', () => {
  beforeEach(() => {
    jest.clearAllMocks()
  })

  describe('getApiKeyDescription', () => {
    it('indicates the API key is required when requireApiKey is true', () => {
      const desc = getApiKeyDescription(true)
      expect(desc).toBe('API key is required')
      expect(desc.toLowerCase()).not.toContain('leave blank')
    })

    it('mentions leaving blank only when requireApiKey is false', () => {
      expect(getApiKeyDescription(false)).toBe('(leave blank if not required)')
    })
  })

  describe('testProviderConnection', () => {
    it('validates unsaved credentials via getProviderClient without saving settings', async () => {
      const testConnection = jest.fn().mockResolvedValue(undefined)
      mockedGetProviderClient.mockReturnValue({
        testConnection,
      } as unknown as ReturnType<typeof getProviderClient>)

      const settings = smartComposerSettingsSchema.parse({})
      const unsavedProvider: LLMProvider = {
        type: 'openai',
        id: 'openai',
        apiKey: 'sk-unsaved-test-key',
      }
      const controller = new AbortController()

      await testProviderConnection({
        provider: unsavedProvider,
        settings,
        signal: controller.signal,
      })

      expect(mockedGetProviderClient).toHaveBeenCalledTimes(1)
      const callArg = mockedGetProviderClient.mock.calls[0][0]
      expect(callArg.providerId).toBe('openai')
      expect(callArg.setSettings).toBeUndefined()
      expect(
        callArg.settings.providers.find((p) => p.id === 'openai')?.apiKey,
      ).toBe('sk-unsaved-test-key')
      // Original settings snapshot remains untouched.
      expect(
        settings.providers.find((p) => p.id === 'openai')?.apiKey,
      ).toBeUndefined()
      expect(testConnection).toHaveBeenCalledWith({
        signal: controller.signal,
        chatModel: expect.objectContaining({
          providerId: 'openai',
          providerType: 'openai',
        }),
      })
    })

    it('supports testing an unsaved custom provider before an ID is entered', async () => {
      const testConnection = jest.fn().mockResolvedValue(undefined)
      mockedGetProviderClient.mockReturnValue({
        testConnection,
      } as unknown as ReturnType<typeof getProviderClient>)

      const settings = smartComposerSettingsSchema.parse({})
      const draftProvider: LLMProvider = {
        type: 'openai-compatible',
        id: '',
        baseUrl: 'http://localhost:8080/v1',
        apiKey: '',
      }

      await testProviderConnection({
        provider: draftProvider,
        settings,
      })

      expect(mockedGetProviderClient).toHaveBeenCalledTimes(1)
      expect(testConnection).toHaveBeenCalledTimes(1)
    })

    it('throws schema validation error without calling getProviderClient when required fields are missing', async () => {
      const settings = smartComposerSettingsSchema.parse({})
      const invalidProvider: LLMProvider = {
        type: 'openai-compatible',
        id: 'custom',
        baseUrl: '',
        apiKey: '',
      }

      await expect(
        testProviderConnection({
          provider: invalidProvider,
          settings,
        }),
      ).rejects.toThrow('base URL is required')
      expect(mockedGetProviderClient).not.toHaveBeenCalled()
    })

    it('propagates client connection errors without saving settings', async () => {
      const testConnection = jest
        .fn()
        .mockRejectedValue(new Error('OpenAI API key is invalid.'))
      mockedGetProviderClient.mockReturnValue({
        testConnection,
      } as unknown as ReturnType<typeof getProviderClient>)

      const settings = smartComposerSettingsSchema.parse({})

      await expect(
        testProviderConnection({
          provider: {
            type: 'openai',
            id: 'openai',
            apiKey: 'sk-invalid',
          },
          settings,
        }),
      ).rejects.toThrow('OpenAI API key is invalid.')
      expect(
        settings.providers.find((p) => p.id === 'openai')?.apiKey,
      ).toBeUndefined()
    })
  })

  describe('ProviderFormComponent rendering', () => {
    const createMockPlugin = () =>
      ({
        settings: smartComposerSettingsSchema.parse({}),
        setSettings: jest.fn(),
        addSettingsChangeListener: jest.fn(() => () => undefined),
      }) as unknown as SmartComposerPlugin

    it('renders required API key description, Test connection before Save, and no duplicate OpenAIPlanSetting for openai', () => {
      const html = renderToStaticMarkup(
        <ProviderFormComponent
          plugin={createMockPlugin()}
          provider={{ type: 'openai', id: 'openai', apiKey: '' }}
          onClose={jest.fn()}
        />,
      )

      expect(html).toContain(
        'data-setting-name="API Key" data-setting-desc="API key is required" data-setting-required="true"',
      )
      expect(html).not.toContain('data-testid="openai-plan-setting"')
      const testIdx = html.indexOf('>Test connection</button>')
      const saveIdx = html.indexOf('>Save</button>')
      expect(testIdx).toBeGreaterThan(-1)
      expect(saveIdx).toBeGreaterThan(testIdx)
    })

    it('renders optional API key description for providers that do not require an API key', () => {
      const html = renderToStaticMarkup(
        <ProviderFormComponent
          plugin={createMockPlugin()}
          provider={{ type: 'ollama', id: 'ollama' }}
          onClose={jest.fn()}
        />,
      )

      expect(html).toContain(
        'data-setting-name="API Key" data-setting-desc="(leave blank if not required)" data-setting-required="false"',
      )
      expect(html).toContain('>Test connection</button>')
    })

    it('renders OpenAIPlanSetting and Close button when editing openai-plan directly', () => {
      const html = renderToStaticMarkup(
        <ProviderFormComponent
          plugin={createMockPlugin()}
          provider={{ type: 'openai-plan', id: 'openai-plan' }}
          onClose={jest.fn()}
        />,
      )

      expect(html).toContain('data-testid="openai-plan-setting"')
      expect(html).toContain('>Close</button>')
      expect(html).not.toContain('data-setting-name="API Key"')
      expect(html).not.toContain('>Test connection</button>')
      expect(html).not.toContain('>Save</button>')
    })
  })
})
