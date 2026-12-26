import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

import { getProviderClient } from '../../../core/llm/manager'
import SmartComposerPlugin from '../../../main'
import { smartComposerSettingsSchema } from '../../../settings/schema/setting.types'
import { LLMProvider } from '../../../types/provider.types'

import {
  ConnectionTestStatus,
  ProviderFormComponent,
  getApiKeyDescription,
  supportsConnectionTest,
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
    cta,
  }: {
    text?: string
    disabled?: boolean
    cta?: boolean
  }) => (
    <button
      type="button"
      data-cta={cta ? 'true' : 'false'}
      disabled={Boolean(disabled)}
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
      value={value}
      placeholder={placeholder}
      type={type ?? 'text'}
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

jest.mock('../../common/ReactModal', () => ({
  ReactModal: class {},
}))

jest.mock('./OpenAIPlanSetting', () => ({
  OpenAIPlanSetting: () => <div data-testid="openai-plan-setting" />,
}))

const mockedGetProviderClient = jest.mocked(getProviderClient)

function createMockPlugin() {
  const settings = smartComposerSettingsSchema.parse({})
  const setSettings = jest.fn().mockResolvedValue(undefined)
  const plugin = {
    settings,
    setSettings,
  } as unknown as SmartComposerPlugin
  return { plugin, settings, setSettings }
}

describe('ProviderFormModal', () => {
  beforeEach(() => {
    jest.clearAllMocks()
  })

  describe('API key helper copy', () => {
    it('returns required copy when requireApiKey is true and optional copy when false', () => {
      expect(getApiKeyDescription(true)).toBe('Required for this provider')
      expect(getApiKeyDescription(false)).toBe('(leave blank if not required)')
    })

    it('renders required-key copy for providers that require an API key', () => {
      const { plugin } = createMockPlugin()
      const openaiProvider: LLMProvider = {
        type: 'openai',
        id: 'openai',
        apiKey: '',
      }

      const html = renderToStaticMarkup(
        <ProviderFormComponent
          plugin={plugin}
          provider={openaiProvider}
          onClose={jest.fn()}
        />,
      )

      expect(html).toContain('data-setting-name="API Key"')
      expect(html).toContain('data-setting-desc="Required for this provider"')
      expect(html).toContain('data-setting-required="true"')
      expect(html).not.toContain('(leave blank if not required)')
      expect(html).toContain('>Test connection</button>')
      expect(html).toContain('>Save</button>')
      expect(html).toContain('data-testid="openai-plan-setting"')
    })

    it('renders optional-key copy for providers that do not require an API key', () => {
      const { plugin } = createMockPlugin()
      const ollamaProvider: LLMProvider = {
        type: 'ollama',
        id: 'ollama',
        apiKey: '',
        baseUrl: 'http://127.0.0.1:11434',
      }

      const html = renderToStaticMarkup(
        <ProviderFormComponent
          plugin={plugin}
          provider={ollamaProvider}
          onClose={jest.fn()}
        />,
      )

      expect(html).toContain('data-setting-name="API Key"')
      expect(html).toContain(
        'data-setting-desc="(leave blank if not required)"',
      )
      expect(html).toContain('data-setting-required="false"')
      expect(html).toContain('>Test connection</button>')
    })

    it('renders optional-key copy and Test connection button when adding a new openai-compatible provider', () => {
      const { plugin } = createMockPlugin()

      const html = renderToStaticMarkup(
        <ProviderFormComponent
          plugin={plugin}
          provider={null}
          onClose={jest.fn()}
        />,
      )

      expect(html).toContain(
        'data-setting-desc="(leave blank if not required)"',
      )
      expect(html).toContain('>Test connection</button>')
      expect(html).toContain('>Add</button>')
    })

    it('hides Test connection button for providers without a model-independent endpoint', () => {
      const { plugin } = createMockPlugin()
      const voyageProvider: LLMProvider = {
        type: 'voyage',
        id: 'voyage',
        apiKey: '',
      }

      const html = renderToStaticMarkup(
        <ProviderFormComponent
          plugin={plugin}
          provider={voyageProvider}
          onClose={jest.fn()}
        />,
      )

      expect(supportsConnectionTest('voyage')).toBe(false)
      expect(supportsConnectionTest('perplexity')).toBe(false)
      expect(supportsConnectionTest('microsoft-ai')).toBe(false)
      expect(supportsConnectionTest('openai-plan')).toBe(false)
      expect(supportsConnectionTest('openai-compatible')).toBe(true)
      expect(supportsConnectionTest('ollama')).toBe(true)
      expect(html).not.toContain('>Test connection</button>')
      expect(html).toContain('>Save</button>')
    })
  })

  describe('ConnectionTestStatus', () => {
    it('renders nothing when idle', () => {
      expect(
        renderToStaticMarkup(
          <ConnectionTestStatus state={{ status: 'idle' }} />,
        ),
      ).toBe('')
    })

    it('renders inline testing, success, and error states', () => {
      const testingHtml = renderToStaticMarkup(
        <ConnectionTestStatus state={{ status: 'testing' }} />,
      )
      expect(testingHtml).toContain('smtcmp-provider-connection-test--testing')
      expect(testingHtml).toContain('Testing connection...')

      const successHtml = renderToStaticMarkup(
        <ConnectionTestStatus
          state={{ status: 'success', message: 'Connection succeeded.' }}
        />,
      )
      expect(successHtml).toContain('smtcmp-provider-connection-test--success')
      expect(successHtml).toContain('role="status"')
      expect(successHtml).toContain('Connection succeeded.')

      const errorHtml = renderToStaticMarkup(
        <ConnectionTestStatus
          state={{ status: 'error', message: 'Invalid API key' }}
        />,
      )
      expect(errorHtml).toContain('smtcmp-provider-connection-test--error')
      expect(errorHtml).toContain('Invalid API key')
    })
  })

  describe('testProviderConnection', () => {
    it('validates unsaved credentials via providerClient.testConnection without saving settings or generating completions', async () => {
      const { plugin, setSettings } = createMockPlugin()
      const testConnection = jest.fn().mockResolvedValue(undefined)
      const generateResponse = jest.fn()
      mockedGetProviderClient.mockReturnValue({
        testConnection,
        generateResponse,
      } as unknown as ReturnType<typeof getProviderClient>)

      const unsavedFormData: LLMProvider = {
        type: 'openai',
        id: 'openai',
        apiKey: 'sk-unsaved-test-key',
        baseUrl: 'https://custom.openai.example/v1',
      }
      const abortController = new AbortController()

      await testProviderConnection({
        plugin,
        formData: unsavedFormData,
        signal: abortController.signal,
      })

      expect(mockedGetProviderClient).toHaveBeenCalledTimes(1)
      const callArg = mockedGetProviderClient.mock.calls[0][0]
      expect(callArg.providerId).toBe('openai')
      expect(callArg.setSettings).toBeUndefined()
      const passedProvider = callArg.settings.providers.find(
        (p) => p.id === 'openai',
      )
      expect(passedProvider?.apiKey).toBe('sk-unsaved-test-key')
      expect(passedProvider?.baseUrl).toBe('https://custom.openai.example/v1')
      expect(testConnection).toHaveBeenCalledWith({
        signal: abortController.signal,
      })
      expect(generateResponse).not.toHaveBeenCalled()
      expect(setSettings).not.toHaveBeenCalled()
    })

    it('allows testing local or optional-key providers with a blank API key and configured baseUrl', async () => {
      const { plugin, setSettings } = createMockPlugin()
      const testConnection = jest.fn().mockResolvedValue(undefined)
      const generateResponse = jest.fn()
      mockedGetProviderClient.mockReturnValue({
        testConnection,
        generateResponse,
      } as unknown as ReturnType<typeof getProviderClient>)

      const localFormData: LLMProvider = {
        type: 'openai-compatible',
        id: '',
        apiKey: '',
        baseUrl: 'http://127.0.0.1:8080/v1',
      }

      await testProviderConnection({
        plugin,
        formData: localFormData,
      })

      expect(mockedGetProviderClient).toHaveBeenCalledTimes(1)
      const callArg = mockedGetProviderClient.mock.calls[0][0]
      const passedProvider = callArg.settings.providers.find(
        (p) => p.id === callArg.providerId,
      )
      expect(passedProvider?.apiKey).toBe('')
      expect(passedProvider?.baseUrl).toBe('http://127.0.0.1:8080/v1')
      expect(testConnection).toHaveBeenCalledTimes(1)
      expect(generateResponse).not.toHaveBeenCalled()
      expect(setSettings).not.toHaveBeenCalled()
    })

    it('fails without saving when requireApiKey is true and API key is blank', async () => {
      const { plugin, setSettings } = createMockPlugin()

      await expect(
        testProviderConnection({
          plugin,
          formData: {
            type: 'anthropic',
            id: 'anthropic',
            apiKey: '   ',
          },
        }),
      ).rejects.toThrow('API key is required.')

      expect(mockedGetProviderClient).not.toHaveBeenCalled()
      expect(setSettings).not.toHaveBeenCalled()
    })

    it('rejects unsupported providers without calling getProviderClient or saving settings', async () => {
      const { plugin, setSettings } = createMockPlugin()

      await expect(
        testProviderConnection({
          plugin,
          formData: {
            type: 'voyage',
            id: 'voyage',
            apiKey: 'pa-unsaved-voyage-key',
          },
        }),
      ).rejects.toThrow(
        'Connection testing is not supported for this provider.',
      )

      expect(mockedGetProviderClient).not.toHaveBeenCalled()
      expect(setSettings).not.toHaveBeenCalled()
    })

    it('surfaces network or credential errors without modifying persisted settings', async () => {
      const { plugin, setSettings } = createMockPlugin()
      const testConnection = jest
        .fn()
        .mockRejectedValue(new Error('401 Incorrect API key provided'))
      mockedGetProviderClient.mockReturnValue({
        testConnection,
      } as unknown as ReturnType<typeof getProviderClient>)

      await expect(
        testProviderConnection({
          plugin,
          formData: {
            type: 'openai',
            id: 'openai',
            apiKey: 'sk-invalid',
          },
        }),
      ).rejects.toThrow('401 Incorrect API key provided')

      expect(setSettings).not.toHaveBeenCalled()
      const persistedOpenAI = plugin.settings.providers.find(
        (p) => p.id === 'openai',
      )
      expect(persistedOpenAI?.apiKey).not.toBe('sk-invalid')
    })
  })
})
