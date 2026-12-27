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

  it('returns async onConfirm promises directly so ConfirmModal can await errors', async () => {
    const error = new Error('Save failed')
    const options = buildDeleteCliConfirmOptions({ name: 'Obsidian CLI' }, () =>
      Promise.reject(error),
    )

    expect(options.busyText).toBe('Deleting...')
    expect(options.successNotice).toBe('Deleted CLI connection "Obsidian CLI"')
    expect(options.errorMessage).toBe(
      'Failed to delete CLI connection "Obsidian CLI"',
    )
    await expect(options.onConfirm()).rejects.toThrow('Save failed')
  })
})

describe('CliForm Google Workspace setup guide', () => {
  const plugin = {} as SmartComposerPlugin

  it('renders PowerShell setup guide, docs link, commands, and copy buttons for gwscli', () => {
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

    expect(html).toContain('Setup (Windows PowerShell)')
    expect(html).toContain(GWSCLI_DOCS_URL)
    for (const step of GWSCLI_SETUP_STEPS) {
      for (const item of step.commands) {
        const escapedCommand = escapeHtml(item.command)
        expect(html).toContain(escapedCommand)
        expect(html).toContain(`aria-label="Copy command: ${escapedCommand}"`)
      }
    }
    expect(html).toContain('gwscli auth login --bundle=readonly')
    expect(html).toContain('gwscli auth login &lt;service&gt;')
    expect(html).toContain('gwscli auth status')
    expect(html).not.toContain('Fixed arguments')
    expect(html).not.toContain('Working folder')
  })

  it('does not render Google Workspace setup guide for obsidian or custom connections', () => {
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

    expect(obsidianHtml).not.toContain('Setup (Windows PowerShell)')
    expect(obsidianHtml).not.toContain('install.ps1')
    expect(customHtml).not.toContain('Setup (Windows PowerShell)')
    expect(customHtml).not.toContain('install.ps1')
  })
})
