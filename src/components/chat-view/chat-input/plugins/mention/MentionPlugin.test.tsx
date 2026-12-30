import { TFile, TFolder } from 'obsidian'
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'

import { TypeaheadPopoverMenu } from '../shared/TypeaheadPopoverMenu'

import MentionPlugin, {
  MentionTypeaheadOption,
  getMentionOptionTitle,
  renderMentionOptionContent,
} from './MentionPlugin'

let capturedOnQueryChange: ((query: string | null) => void) | undefined

jest.mock('@lexical/react/LexicalComposerContext', () => ({
  useLexicalComposerContext: () => [{}],
}))

jest.mock('../typeahead-menu/LexicalTypeaheadMenuPlugin', () => ({
  LexicalTypeaheadMenuPlugin: ({
    onQueryChange,
  }: {
    onQueryChange: (query: string | null) => void
  }) => {
    capturedOnQueryChange = onQueryChange
    return null
  },
  useBasicTypeaheadTriggerMatch: () => () => null,
}))

jest.mock('react-dom', () => ({
  ...jest.requireActual<typeof import('react-dom')>('react-dom'),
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

describe('MentionPlugin warmup trigger', () => {
  class MinimalNode {
    nodeType: number
    nodeName: string
    tagName?: string
    childNodes: MinimalNode[] = []
    parentNode: MinimalNode | null = null
    ownerDocument: MinimalDoc | null = null

    constructor(nodeType: number, nodeName: string) {
      this.nodeType = nodeType
      this.nodeName = nodeName
    }

    appendChild(child: MinimalNode) {
      child.parentNode = this
      this.childNodes.push(child)
      return child
    }

    removeChild(child: MinimalNode) {
      const idx = this.childNodes.indexOf(child)
      if (idx !== -1) this.childNodes.splice(idx, 1)
      child.parentNode = null
      return child
    }

    addEventListener() {}
    removeEventListener() {}
  }

  class MinimalDoc extends MinimalNode {
    defaultView = globalThis
    body: MinimalNode
    activeElement: MinimalNode

    constructor() {
      super(9, '#document')
      this.body = new MinimalNode(1, 'BODY')
      this.body.ownerDocument = this
      this.activeElement = this.body
    }

    createElement(tag: string) {
      const el = new MinimalNode(1, tag.toUpperCase())
      el.ownerDocument = this
      el.tagName = tag.toUpperCase()
      return el
    }
  }

  it('calls onMentionTrigger before the first search when the @ mention query becomes active', () => {
    const doc = new MinimalDoc()
    const g = globalThis as Record<string, unknown>
    g.window = globalThis
    g.document = doc
    g.HTMLElement = MinimalNode
    g.Element = MinimalNode
    g.Node = MinimalNode
    g.HTMLIFrameElement = class HTMLIFrameElement extends MinimalNode {}
    g.IS_REACT_ACT_ENVIRONMENT = true

    capturedOnQueryChange = undefined
    const callOrder: string[] = []
    const onMentionTrigger = jest.fn(() => {
      callOrder.push('onMentionTrigger')
    })
    const searchResultByQuery = jest.fn((query: string) => {
      callOrder.push(`search:${query}`)
      return []
    })

    const container = doc.createElement('div') as unknown as HTMLElement
    const root = createRoot(container)

    act(() => {
      root.render(
        <MentionPlugin
          searchResultByQuery={searchResultByQuery}
          onMentionTrigger={onMentionTrigger}
        />,
      )
    })

    // Inactive before '@' is typed
    expect(onMentionTrigger).not.toHaveBeenCalled()
    expect(searchResultByQuery).not.toHaveBeenCalled()
    expect(capturedOnQueryChange).toBeDefined()

    // Typing '@' sets queryString to '' (active) and triggers warmup BEFORE first search
    act(() => {
      capturedOnQueryChange?.('')
    })
    expect(onMentionTrigger).toHaveBeenCalledTimes(1)
    expect(callOrder).toEqual(['onMentionTrigger', 'search:'])

    // Continuing to type '@n' keeps query active without re-triggering
    act(() => {
      capturedOnQueryChange?.('n')
    })
    expect(onMentionTrigger).toHaveBeenCalledTimes(1)
    expect(callOrder).toEqual(['onMentionTrigger', 'search:', 'search:n'])

    // Closing and re-opening '@' triggers warmup again BEFORE the new search
    act(() => {
      capturedOnQueryChange?.(null)
    })
    act(() => {
      capturedOnQueryChange?.('a')
    })
    expect(onMentionTrigger).toHaveBeenCalledTimes(2)
    expect(callOrder).toEqual([
      'onMentionTrigger',
      'search:',
      'search:n',
      'onMentionTrigger',
      'search:a',
    ])

    act(() => {
      root.unmount()
    })
  })
})
