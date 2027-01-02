import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

import SmartComposerPlugin from '../../../main'
import { DEFAULT_GWSCLI, DEFAULT_OBSIDIAN_CLI } from '../../../types/cli.types'

import {
  CliForm,
  GWSCLI_DOCS_URL,
  GWSCLI_SETUP_STEPS,
  buildDeleteCliConfirmOptions,
} from './CliSection'

jest.mock('obsidian', () => ({
  FileSystemAdapter: class {},
  Notice: jest.fn(),
}))
jest.mock('../../common/ReactModal', () => ({
  ReactModal: class ReactModal {},
}))
jest.mock('../../../contexts/settings-context', () => ({
  useSettings: jest.fn(),
}))
jest.mock('../../common/ObsidianSetting', () => ({
  ObsidianSetting: ({
    name,
    children,
  }: {
    name?: string
    children?: React.ReactNode
  }) => createElement('div', { 'data-setting-name': name }, children),
}))
jest.mock('../../common/ObsidianTextInput', () => ({
  ObsidianTextInput: ({ value }: { value: string }) =>
    createElement('input', { value, readOnly: true }),
}))
jest.mock('../../common/ObsidianTextArea', () => ({
  ObsidianTextArea: ({ value }: { value: string }) =>
    createElement('textarea', { value, readOnly: true }),
}))
jest.mock('../../common/ObsidianDropdown', () => ({
  ObsidianDropdown: ({ value }: { value: string }) =>
    createElement('select', { value, readOnly: true }),
}))
jest.mock('../../common/ObsidianButton', () => ({
  ObsidianButton: ({ text }: { text: string }) =>
    createElement('button', { type: 'button' }, text),
}))

describe('CliSection confirmation options', () => {
  it('names the CLI connection and runs onConfirm only when confirmed', () => {
    const onConfirm = jest.fn()
    const options = buildDeleteCliConfirmOptions(
      { name: 'Obsidian CLI' },
      onConfirm,
    )

    expect(options.title).toBe('Delete CLI Connection')
    expect(options.ctaText).toBe('Delete')
    expect(options.message).toBe(
      'Are you sure you want to delete CLI connection "Obsidian CLI"?',
    )
    expect(onConfirm).not.toHaveBeenCalled()

    options.onConfirm()
    expect(onConfirm).toHaveBeenCalledTimes(1)
  })
})

describe('CliForm Google Workspace setup guide', () => {
  const plugin = {} as SmartComposerPlugin

  it('renders session-only setup guide, Keychain OAuth JSON controls, and write-service toggles for gwscli', () => {
    const html = renderToStaticMarkup(
      createElement(CliForm, {
        plugin,
        connection: DEFAULT_GWSCLI,
        onClose: jest.fn(),
      }),
    )

    const escapeHtml = (value: string) =>
      value
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/'/g, '&#x27;')

    expect(html).toContain('Setup (Session-only authentication)')
    expect(html).toContain(GWSCLI_DOCS_URL)
    for (const step of GWSCLI_SETUP_STEPS) {
      for (const item of step.commands) {
        const escapedCommand = escapeHtml(item.command)
        expect(html).toContain(escapedCommand)
        expect(html).toContain(`aria-label="Copy command: ${escapedCommand}"`)
      }
    }
    expect(html).toContain('install.ps1')
    expect(html).not.toContain('gwscli auth setup')
    expect(html).not.toContain('gwscli auth login')
    expect(html).not.toContain('gwscli auth status')
    expect(html).not.toContain('gwscli auth reset')
    expect(html).not.toContain('%APPDATA%\\gwscli')
    expect(html).toContain(
      'without revoking your Google Cloud project grant on other devices',
    )
    expect(html).not.toContain('cleared and revoked when Obsidian closes')
    expect(html).toContain('Google OAuth Client JSON (Obsidian Keychain)')
    expect(html).toContain('Choose JSON file')
    expect(html).toContain('Paste OAuth client JSON')
    expect(html).toContain('Authorized Scopes')
    expect(html).toContain('Drive')
    expect(html).toContain('Gmail')
    expect(html).toContain('Calendar')
    expect(html).toContain('Chat')
    expect(html).not.toContain('Fixed arguments')
    expect(html).not.toContain('Working folder')
  })

  it('shows masked Keychain summary when gwscli OAuth client is configured', () => {
    const html = renderToStaticMarkup(
      createElement(CliForm, {
        plugin,
        connection: {
          ...DEFAULT_GWSCLI,
          credentialsSecretId: 'smart-composer-cli-gwscli',
          gwscliOAuthClient: {
            clientId: '1234567890abcdef.apps.googleusercontent.com',
            clientSecret: 'never-render-this-secret',
            authUri: 'https://accounts.google.com/o/oauth2/v2/auth',
            tokenUri: 'https://oauth2.googleapis.com/token',
            projectId: 'my-demo-project',
          },
          gwscliWriteServices: ['drive'],
        },
        onClose: jest.fn(),
      }),
    )

    expect(html).toContain('123456...cdef.apps.googleusercontent.com')
    expect(html).toContain('my-demo-project')
    expect(html).toContain('smart-composer-cli-gwscli')
    expect(html).toContain('Replace')
    expect(html).toContain('Remove')
    expect(html).not.toContain('never-render-this-secret')
  })

  it('does not render Google Workspace setup guide or Keychain controls for obsidian or custom connections', () => {
    const obsidianHtml = renderToStaticMarkup(
      createElement(CliForm, {
        plugin,
        connection: DEFAULT_OBSIDIAN_CLI,
        onClose: jest.fn(),
      }),
    )
    const customHtml = renderToStaticMarkup(
      createElement(CliForm, {
        plugin,
        connection: {
          ...DEFAULT_OBSIDIAN_CLI,
          id: 'custom-cli',
          name: 'Custom CLI',
          preset: 'custom',
          command: 'mytool.exe',
          batchArgumentMode: 'forwarded',
        },
        onClose: jest.fn(),
      }),
    )

    expect(obsidianHtml).not.toContain('Setup (Session-only authentication)')
    expect(obsidianHtml).not.toContain('install.ps1')
    expect(obsidianHtml).not.toContain('Google OAuth Client JSON')
    expect(customHtml).not.toContain('Setup (Session-only authentication)')
    expect(customHtml).not.toContain('install.ps1')
    expect(customHtml).not.toContain('Google OAuth Client JSON')
  })
})
