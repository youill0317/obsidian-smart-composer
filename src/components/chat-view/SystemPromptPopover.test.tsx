import { App, TFile } from 'obsidian'

import {
  getPresetDisplayName,
  isNonDefaultSystemPromptConfig,
  listSystemPromptPresetFiles,
  normalizeSystemPromptConfig,
  normalizeVaultFolderPath,
} from '../../utils/chat/systemPrompt'

import { getSystemPromptSummaryLabel } from './SystemPromptPopover'

jest.mock('../../contexts/app-context', () => ({
  useApp: jest.fn(),
}))

jest.mock('../../contexts/settings-context', () => ({
  useSettings: jest.fn(),
}))

describe('systemPrompt helpers and SystemPromptPopover labels', () => {
  it('normalizes vault folder paths and lists sorted markdown presets', () => {
    expect(normalizeVaultFolderPath(' /Prompts\\System/ ')).toBe(
      'Prompts/System',
    )
    expect(normalizeVaultFolderPath('/')).toBe('')
    expect(normalizeVaultFolderPath('.')).toBe('')

    const app = {
      vault: {
        getMarkdownFiles: () =>
          [
            { path: 'Prompts/System/Writing.md' },
            { path: 'Prompts/System/Analysis.md' },
            { path: 'Prompts/System/Sub/Deep.md' },
            { path: 'Prompts/Other/Ignore.md' },
            { path: 'Prompts/SystemExtra/Ignore.md' },
          ] as TFile[],
      },
    } as unknown as App

    const files = listSystemPromptPresetFiles(app, 'Prompts/System/')
    expect(files.map((f) => f.path)).toEqual([
      'Prompts/System/Analysis.md',
      'Prompts/System/Sub/Deep.md',
      'Prompts/System/Writing.md',
    ])
    expect(
      getPresetDisplayName('Prompts/System/Sub/Deep.md', 'Prompts/System'),
    ).toBe('Sub/Deep')
  })

  it('normalizes systemPromptConfig and detects non-default configurations', () => {
    expect(normalizeSystemPromptConfig(undefined)).toBeUndefined()
    expect(normalizeSystemPromptConfig({ mode: 'default' })).toBeUndefined()
    expect(
      normalizeSystemPromptConfig({
        mode: 'default',
        disableBuiltInPrompt: true,
      }),
    ).toEqual({
      mode: 'default',
      disableBuiltInPrompt: true,
    })
    expect(
      normalizeSystemPromptConfig({
        mode: 'preset',
        presetPath: '  Prompts/Editor.md  ',
      }),
    ).toEqual({
      mode: 'preset',
      presetPath: 'Prompts/Editor.md',
    })
    expect(
      normalizeSystemPromptConfig({
        mode: 'preset',
        presetPath: '   ',
      }),
    ).toBeUndefined()

    expect(isNonDefaultSystemPromptConfig(undefined)).toBe(false)
    expect(isNonDefaultSystemPromptConfig({ mode: 'default' })).toBe(false)
    expect(
      isNonDefaultSystemPromptConfig({
        mode: 'default',
        disableBuiltInPrompt: true,
      }),
    ).toBe(true)
    expect(isNonDefaultSystemPromptConfig({ mode: 'off' })).toBe(true)
  })

  it('formats concise trigger labels for each prompt mode', () => {
    expect(getSystemPromptSummaryLabel(undefined, 'Prompts')).toBe(
      'System Prompt',
    )
    expect(
      getSystemPromptSummaryLabel(
        { mode: 'default', disableBuiltInPrompt: true },
        'Prompts',
      ),
    ).toBe('System Prompt: Default (built-in off)')
    expect(
      getSystemPromptSummaryLabel(
        { mode: 'preset', presetPath: 'Prompts/Researcher.md' },
        'Prompts',
      ),
    ).toBe('System Prompt: Researcher')
    expect(
      getSystemPromptSummaryLabel(
        { mode: 'custom', customPrompt: 'Be thorough' },
        'Prompts',
      ),
    ).toBe('System Prompt: Custom')
    expect(getSystemPromptSummaryLabel({ mode: 'off' }, 'Prompts')).toBe(
      'System Prompt: Off',
    )
  })
})
