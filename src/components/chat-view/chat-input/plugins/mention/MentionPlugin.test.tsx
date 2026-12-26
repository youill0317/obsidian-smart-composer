import { TFile, TFolder } from 'obsidian'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

import { TypeaheadPopoverMenu } from '../shared/TypeaheadPopoverMenu'

import {
  MentionTypeaheadOption,
  getMentionOptionTitle,
  renderMentionOptionContent,
} from './MentionPlugin'

jest.mock('react-dom', () => ({
  createPortal: jest.fn((children: React.ReactNode) => children),
}))

describe('MentionPlugin popover option rendering', () => {
  const anchorElement = {} as HTMLElement

  function renderOption(option: MentionTypeaheadOption, isSelected = false) {
    return renderToStaticMarkup(
      <TypeaheadPopoverMenu
        anchorElement={anchorElement}
        options={[option]}
        selectedIndex={isSelected ? 0 : null}
        selectOptionAndCleanUp={() => {}}
        setHighlightedIndex={() => {}}
        popoverClassName="smtcmp-mention-popover"
        getOptionTitle={getMentionOptionTitle}
        renderOptionContent={renderMentionOptionContent}
      />,
    )
  }

  it('renders parent folder path and full-path title tooltip for nested files', () => {
    const option = new MentionTypeaheadOption({
      type: 'file',
      file: {
        name: 'README.md',
        path: 'projects/alpha/README.md',
      } as TFile,
    })

    const html = renderOption(option, true)

    expect(html).toContain('title="projects/alpha/README.md"')
    expect(html).toContain(
      '<span class="text smtcmp-mention-popover-item-name">README.md</span>',
    )
    expect(html).toContain(
      '<span class="text smtcmp-mention-popover-folder-path">projects/alpha</span>',
    )
  })

  it('omits folder path label for vault-root files while keeping full-path title tooltip', () => {
    const option = new MentionTypeaheadOption({
      type: 'file',
      file: {
        name: 'README.md',
        path: 'README.md',
      } as TFile,
    })

    const html = renderOption(option)

    expect(html).toContain('title="README.md"')
    expect(html).toContain(
      '<span class="text smtcmp-mention-popover-item-name">README.md</span>',
    )
    expect(html).not.toContain('smtcmp-mention-popover-folder-path')
  })

  it('renders folder path and title tooltip for folder options and omits them for vault', () => {
    const folderOption = new MentionTypeaheadOption({
      type: 'folder',
      folder: {
        name: 'alpha',
        path: 'projects/alpha',
      } as TFolder,
    })

    const folderHtml = renderOption(folderOption)

    expect(folderHtml).toContain('title="projects/alpha"')
    expect(folderHtml).toContain(
      '<span class="text smtcmp-mention-popover-folder-path">projects/alpha</span>',
    )

    const vaultOption = new MentionTypeaheadOption({
      type: 'vault',
    })

    const vaultHtml = renderOption(vaultOption)

    expect(vaultHtml).not.toContain(' title="')
    expect(vaultHtml).not.toContain('smtcmp-mention-popover-folder-path')
  })
})
