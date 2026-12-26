import { TFile, TFolder } from 'obsidian'
import { renderToStaticMarkup } from 'react-dom/server'

import {
  MentionTypeaheadOption,
  MentionsTypeaheadMenuItem,
} from './MentionPlugin'

describe('MentionsTypeaheadMenuItem', () => {
  it('renders parent folder path and full-path title tooltip for nested files', () => {
    const option = new MentionTypeaheadOption({
      type: 'file',
      file: {
        name: 'README.md',
        path: 'projects/alpha/README.md',
      } as TFile,
    })

    const html = renderToStaticMarkup(
      <MentionsTypeaheadMenuItem
        index={0}
        isSelected={true}
        onClick={() => {}}
        onMouseEnter={() => {}}
        option={option}
      />,
    )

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

    const html = renderToStaticMarkup(
      <MentionsTypeaheadMenuItem
        index={1}
        isSelected={false}
        onClick={() => {}}
        onMouseEnter={() => {}}
        option={option}
      />,
    )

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

    const folderHtml = renderToStaticMarkup(
      <MentionsTypeaheadMenuItem
        index={2}
        isSelected={false}
        onClick={() => {}}
        onMouseEnter={() => {}}
        option={folderOption}
      />,
    )

    expect(folderHtml).toContain('title="projects/alpha"')
    expect(folderHtml).toContain(
      '<span class="text smtcmp-mention-popover-folder-path">projects/alpha</span>',
    )

    const vaultOption = new MentionTypeaheadOption({
      type: 'vault',
    })

    const vaultHtml = renderToStaticMarkup(
      <MentionsTypeaheadMenuItem
        index={3}
        isSelected={false}
        onClick={() => {}}
        onMouseEnter={() => {}}
        option={vaultOption}
      />,
    )

    expect(vaultHtml).not.toContain(' title="')
    expect(vaultHtml).not.toContain('smtcmp-mention-popover-folder-path')
  })
})
