import { App } from 'obsidian'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

import { useSettings } from '../../../contexts/settings-context'
import SmartComposerPlugin from '../../../main'
import { smartComposerSettingsSchema } from '../../../settings/schema/setting.types'
import { LLMProvider } from '../../../types/provider.types'

import {
  ProvidersSection,
  getProviderCredentialLabel,
  getProviderTypeLabel,
} from './ProvidersSection'

jest.mock('../../../contexts/settings-context', () => ({
  useSettings: jest.fn(),
}))

jest.mock('../../common/ObsidianButton', () => ({
  ObsidianButton: ({ text }: { text?: string }) => (
    <button type="button">{text}</button>
  ),
}))

const mockedUseSettings = jest.mocked(useSettings)

describe('ProvidersSection', () => {
  beforeEach(() => {
    jest.clearAllMocks()
  })

  it('formats ChatGPT Plan type and credential labels accurately', () => {
    const disconnectedPlan: LLMProvider = {
      type: 'openai-plan',
      id: 'openai-plan',
    }
    const connectedPlan: LLMProvider = {
      type: 'openai-plan',
      id: 'openai-plan',
      oauth: {
        accessToken: 'access-token',
        refreshToken: 'refresh-token',
        expiresAt: Date.now() + 60_000,
        idToken: 'id-token',
        scopes: ['openid'],
      },
    }

    expect(getProviderTypeLabel(disconnectedPlan)).toBe('ChatGPT Plan')
    expect(getProviderCredentialLabel(disconnectedPlan)).toBe(
      'Connect ChatGPT Plan',
    )
    expect(getProviderCredentialLabel(connectedPlan)).toBe('Connected')
  })

  it('surfaces ChatGPT Plan directly in the providers table alongside API providers', () => {
    const settings = smartComposerSettingsSchema.parse({})
    mockedUseSettings.mockReturnValue({
      settings,
      setSettings: jest.fn(),
    })

    const html = renderToStaticMarkup(
      <ProvidersSection app={{} as App} plugin={{} as SmartComposerPlugin} />,
    )

    expect(html).toContain('<td>openai-plan</td>')
    expect(html).toContain('<td>ChatGPT Plan</td>')
    expect(html).toContain('Connect ChatGPT Plan')
    expect(html).toContain('<td>openai</td>')
    expect(html).toContain('<td>OpenAI</td>')
    expect(html).toContain('Set API key')
  })

  it('shows Connected for ChatGPT Plan when OAuth token is present and masked key for API providers', () => {
    const baseSettings = smartComposerSettingsSchema.parse({})
    const settings = {
      ...baseSettings,
      providers: baseSettings.providers.map((p) => {
        if (p.type === 'openai-plan') {
          return {
            ...p,
            oauth: {
              accessToken: 'access-token',
              refreshToken: 'refresh-token',
              expiresAt: Date.now() + 60_000,
              idToken: 'id-token',
              scopes: ['openid'],
            },
          }
        }
        if (p.id === 'openai') {
          return { ...p, apiKey: 'sk-test-key' }
        }
        return p
      }),
    }
    mockedUseSettings.mockReturnValue({
      settings,
      setSettings: jest.fn(),
    })

    const html = renderToStaticMarkup(
      <ProvidersSection app={{} as App} plugin={{} as SmartComposerPlugin} />,
    )

    expect(html).toContain('<td>openai-plan</td>')
    expect(html).toContain('<td>ChatGPT Plan</td>')
    expect(html).toContain('>Connected</td>')
    expect(html).toContain('>••••••••</td>')
  })
})
