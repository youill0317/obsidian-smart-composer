import { TFile, TFolder } from 'obsidian'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

import { TypeaheadPopoverMenu } from '../shared/TypeaheadPopoverMenu'

import {
  MentionTypeaheadOption,
  checkForAtSignMentions,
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

  it('renders heading options with heading text, file path, and full path#heading tooltip', () => {
    const headingOption = new MentionTypeaheadOption({
      type: 'heading',
      file: {
        name: 'ProjectPlan.md',
        path: 'projects/ProjectPlan.md',
        extension: 'md',
      } as TFile,
      heading: 'Roadmap',
      level: 2,
      startLine: 15,
    })

    const html = renderOption(headingOption, true)

    expect(html).toContain('title="projects/ProjectPlan.md#Roadmap"')
    expect(html).toContain(
      '<span class="text smtcmp-mention-popover-item-name">Roadmap</span>',
    )
    expect(html).toContain(
      '<span class="text smtcmp-mention-popover-folder-path">projects/ProjectPlan.md</span>',
    )
  })
})

describe('checkForAtSignMentions heading trigger matching', () => {
  it('matches active-file heading shortcuts (@# and @#heading)', () => {
    expect(checkForAtSignMentions('@#', 0)).toEqual({
      leadOffset: 0,
      matchingString: '#',
      replaceableString: '@#',
    })
    expect(checkForAtSignMentions('See @#Roadmap', 0)).toEqual({
      leadOffset: 4,
      matchingString: '#Roadmap',
      replaceableString: '@#Roadmap',
    })
    expect(checkForAtSignMentions('(@#API: Overview', 0)).toEqual({
      leadOffset: 1,
      matchingString: '#API: Overview',
      replaceableString: '@#API: Overview',
    })
  })

  it('matches note heading queries (@note# and @note#heading)', () => {
    expect(checkForAtSignMentions('@ProjectPlan#', 0)).toEqual({
      leadOffset: 0,
      matchingString: 'ProjectPlan#',
      replaceableString: '@ProjectPlan#',
    })
    expect(checkForAtSignMentions('Check @ProjectPlan#Q1 Goals', 0)).toEqual({
      leadOffset: 6,
      matchingString: 'ProjectPlan#Q1 Goals',
      replaceableString: '@ProjectPlan#Q1 Goals',
    })
    expect(
      checkForAtSignMentions('@projects/Plan.md#1.2 - Architecture', 0),
    ).toEqual({
      leadOffset: 0,
      matchingString: 'projects/Plan.md#1.2 - Architecture',
      replaceableString: '@projects/Plan.md#1.2 - Architecture',
    })
  })

  it('does not match mid-word @ addresses containing #', () => {
    expect(checkForAtSignMentions('user@example.com#section', 0)).toBeNull()
  })
})
