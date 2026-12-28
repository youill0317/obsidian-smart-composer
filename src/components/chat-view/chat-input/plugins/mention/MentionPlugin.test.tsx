import {
  $createParagraphNode,
  $createTextNode,
  $getRoot,
  $nodesOfType,
  LexicalEditor,
  TextNode,
  createEditor,
} from 'lexical'
import { App, Notice, TFile, TFolder } from 'obsidian'
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'

import { MAX_BATCH_CONTEXT_FILES } from '../../../../../utils/chat/batch-context'
import { TypeaheadPopoverMenu } from '../shared/TypeaheadPopoverMenu'

import { MentionNode } from './MentionNode'
import NewMentionsPlugin, {
  BatchContextTypeaheadOption,
  MentionPopoverOption,
  MentionTypeaheadOption,
  getBatchContextQuickActions,
  getMentionOptionTitle,
  renderMentionOptionContent,
} from './MentionPlugin'

let activeMockEditor: LexicalEditor | null = null
let capturedOnQueryChange: ((query: string | null) => void) | null = null
let capturedOnSelectOption:
  | ((
      option: MentionPopoverOption,
      nodeToReplace: TextNode | null,
      closeMenu: () => void,
    ) => void)
  | null = null
let capturedOptions: MentionPopoverOption[] = []

jest.mock('react-dom', () => ({
  ...jest.requireActual<typeof import('react-dom')>('react-dom'),
  createPortal: jest.fn((children: React.ReactNode) => children),
}))

jest.mock('@lexical/react/LexicalComposerContext', () => ({
  useLexicalComposerContext: () => [activeMockEditor],
}))

jest.mock('../typeahead-menu/LexicalTypeaheadMenuPlugin', () => {
  const actual = jest.requireActual<
    typeof import('../typeahead-menu/LexicalTypeaheadMenuPlugin')
  >('../typeahead-menu/LexicalTypeaheadMenuPlugin')
  return {
    useBasicTypeaheadTriggerMatch: actual.useBasicTypeaheadTriggerMatch,
    LexicalTypeaheadMenuPlugin: ({
      onQueryChange,
      onSelectOption,
      options,
    }: {
      onQueryChange: typeof capturedOnQueryChange
      onSelectOption: typeof capturedOnSelectOption
      options: MentionPopoverOption[]
    }) => {
      capturedOnQueryChange = onQueryChange
      capturedOnSelectOption = onSelectOption
      capturedOptions = options
      return null
    },
  }
})

function createMockFile(path: string): TFile {
  const file = Object.create(TFile.prototype) as TFile
  const name = path.split('/').pop() ?? path
  Object.assign(file, {
    path,
    name,
    basename: name.replace(/\.[^.]+$/, ''),
    extension: name.includes('.') ? (name.split('.').pop() ?? '') : '',
  })
  return file
}

function createMockApp({
  openFiles = [],
  activeFile = null,
  filesByPath = {},
  resolvedLinks = {},
}: {
  openFiles?: TFile[]
  activeFile?: TFile | null
  filesByPath?: Record<string, TFile>
  resolvedLinks?: Record<string, Record<string, number>>
}): App {
  return {
    workspace: {
      getLeavesOfType: jest.fn(() =>
        openFiles.map((file) => ({
          view: { file },
        })),
      ),
      getActiveFile: jest.fn(() => activeFile),
    },
    vault: {
      getFileByPath: jest.fn((path: string) => filesByPath[path] ?? null),
    },
    metadataCache: {
      resolvedLinks,
    },
  } as unknown as App
}

class NodeShim {
  nodeType: number
  nodeName: string
  tagName?: string
  childNodes: NodeShim[] = []
  parentNode: NodeShim | null = null
  ownerDocument: DocumentShim | null = null

  constructor(nodeType: number, nodeName: string) {
    this.nodeType = nodeType
    this.nodeName = nodeName
  }

  appendChild(child: NodeShim) {
    child.parentNode = this
    this.childNodes.push(child)
    return child
  }

  removeChild(child: NodeShim) {
    const idx = this.childNodes.indexOf(child)
    if (idx !== -1) this.childNodes.splice(idx, 1)
    child.parentNode = null
    return child
  }

  addEventListener() {}
  removeEventListener() {}
}

class DocumentShim extends NodeShim {
  documentElement: NodeShim
  body: NodeShim
  activeElement: NodeShim
  defaultView: typeof globalThis

  constructor() {
    super(9, '#document')
    this.documentElement = new NodeShim(1, 'HTML')
    this.body = new NodeShim(1, 'BODY')
    this.documentElement.ownerDocument = this
    this.body.ownerDocument = this
    this.activeElement = this.body
    this.defaultView = globalThis
  }

  createElement(tag: string) {
    const el = new NodeShim(1, tag.toUpperCase())
    el.tagName = tag.toUpperCase()
    el.ownerDocument = this
    return el
  }

  createTextNode() {
    const text = new NodeShim(3, '#text')
    text.ownerDocument = this
    return text
  }
}

describe('MentionPlugin popover option rendering', () => {
  const anchorElement = {} as HTMLElement

  function renderOption(option: MentionPopoverOption, isSelected = false) {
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

  it('renders batch quick-action options with scope metadata and tooltip description', () => {
    const option = new BatchContextTypeaheadOption({
      source: 'open-tabs',
      name: 'Open tabs',
      description: 'Add all open Markdown tabs to chat',
      meta: 'Markdown tabs',
    })

    const html = renderOption(option)

    expect(html).toContain('title="Add all open Markdown tabs to chat"')
    expect(html).toContain(
      '<span class="text smtcmp-mention-popover-item-name">Open tabs</span>',
    )
    expect(html).toContain(
      '<span class="text smtcmp-mention-popover-item-meta">Markdown tabs</span>',
    )

    const backlinksOption = new BatchContextTypeaheadOption({
      source: 'backlinks',
      name: 'Backlinks',
      description: 'Add incoming backlinks to the active note to chat',
      meta: 'Active note',
    })

    const backlinksHtml = renderOption(backlinksOption)
    expect(backlinksHtml).toContain(
      '<span class="text smtcmp-mention-popover-item-meta">Active note</span>',
    )
  })
})

describe('getBatchContextQuickActions', () => {
  it('shows applicable actions for empty query and filters by query without scanning resolvedLinks', () => {
    const hub = createMockFile('Hub.md')
    const linked = createMockFile('Notes/Linked.md')
    const resolvedLinksGetter = jest.fn(() => ({
      [hub.path]: { [linked.path]: 1 },
    }))
    const app = createMockApp({
      openFiles: [hub, linked],
      activeFile: hub,
      filesByPath: {
        [hub.path]: hub,
        [linked.path]: linked,
      },
    })
    Object.defineProperty(app.metadataCache, 'resolvedLinks', {
      get: resolvedLinksGetter,
    })

    const getFileByPathSpy = jest.spyOn(app.vault, 'getFileByPath')

    const emptyQueryActions = getBatchContextQuickActions(app, '')
    expect(emptyQueryActions.map((o) => o.name)).toEqual([
      'Open tabs',
      'Linked notes',
      'Backlinks',
    ])

    const backlinksQueryActions = getBatchContextQuickActions(app, 'back')
    expect(backlinksQueryActions.map((o) => o.name)).toEqual(['Backlinks'])

    const nonMatchingActions = getBatchContextQuickActions(app, 'zzzzz')
    expect(nonMatchingActions).toEqual([])

    expect(resolvedLinksGetter).not.toHaveBeenCalled()
    expect(getFileByPathSpy).not.toHaveBeenCalled()
  })

  it('omits active-note actions on empty query when no Markdown file is active', () => {
    const noteA = createMockFile('Notes/A.md')
    const app = createMockApp({
      openFiles: [noteA],
      activeFile: null,
    })

    expect(getBatchContextQuickActions(app, '').map((o) => o.name)).toEqual([
      'Open tabs',
    ])
  })
})

describe('MentionPlugin batch quick-action selection', () => {
  let root: ReturnType<typeof createRoot>

  beforeEach(() => {
    const doc = new DocumentShim()
    const g = globalThis as Record<string, unknown>
    g.document = doc
    g.window = globalThis
    g.HTMLElement = NodeShim
    g.Element = NodeShim
    g.Node = NodeShim
    g.HTMLIFrameElement = class HTMLIFrameElement extends NodeShim {}
    g.IS_REACT_ACT_ENVIRONMENT = true

    const container = doc.createElement('div')
    doc.body.appendChild(container)
    root = createRoot(container as unknown as HTMLElement)

    activeMockEditor = createEditor({
      namespace: 'MentionPluginTest',
      nodes: [MentionNode],
      onError: (error) => {
        throw error
      },
    })
    capturedOnQueryChange = null
    capturedOnSelectOption = null
    capturedOptions = []
    ;(Notice as jest.Mock).mockClear()
  })

  afterEach(() => {
    act(() => {
      root.unmount()
    })
    activeMockEditor = null
  })

  it('removes trigger text without inserting MentionNode and expands open tabs into MentionableFile chips', async () => {
    const noteA = createMockFile('Notes/A.md')
    const noteB = createMockFile('Notes/B.md')
    const app = createMockApp({
      openFiles: [noteB, noteA, noteA],
    })
    const onAddBatchMentionables = jest.fn()

    act(() => {
      root.render(
        <NewMentionsPlugin
          app={app}
          searchResultByQuery={() => []}
          onAddBatchMentionables={onAddBatchMentionables}
        />,
      )
    })

    act(() => {
      capturedOnQueryChange?.('')
    })

    const openTabsOption = capturedOptions.find(
      (option): option is BatchContextTypeaheadOption =>
        option instanceof BatchContextTypeaheadOption &&
        option.source === 'open-tabs',
    )
    if (!openTabsOption) {
      throw new Error('Expected Open tabs quick action')
    }

    let triggerNode: TextNode | null = null
    activeMockEditor?.update(
      () => {
        const paragraph = $createParagraphNode()
        const prefix = $createTextNode('Compare ')
        triggerNode = $createTextNode('@').setMode('segmented')
        paragraph.append(prefix, triggerNode)
        $getRoot().append(paragraph)
      },
      { discrete: true },
    )

    const closeMenu = jest.fn()
    await act(async () => {
      capturedOnSelectOption?.(openTabsOption, triggerNode, closeMenu)
      await Promise.resolve()
    })

    expect(closeMenu).toHaveBeenCalledTimes(1)
    expect(onAddBatchMentionables).toHaveBeenCalledTimes(1)
    expect(onAddBatchMentionables).toHaveBeenCalledWith([
      { type: 'file', file: noteA },
      { type: 'file', file: noteB },
    ])
    expect(Notice).not.toHaveBeenCalled()

    activeMockEditor?.getEditorState().read(() => {
      expect($getRoot().getTextContent()).toBe('Compare ')
      expect($nodesOfType(MentionNode)).toHaveLength(0)
    })
  })

  it('shows a Notice when batch selection is capped or empty', () => {
    const hub = createMockFile('Hub.md')
    const filesByPath: Record<string, TFile> = { [hub.path]: hub }
    const outgoing: Record<string, number> = {}
    for (let i = 1; i <= 23; i += 1) {
      const file = createMockFile(`Notes/N-${String(i).padStart(2, '0')}.md`)
      filesByPath[file.path] = file
      outgoing[file.path] = 1
    }

    const app = createMockApp({
      activeFile: hub,
      filesByPath,
      resolvedLinks: {
        [hub.path]: outgoing,
      },
    })
    const onAddBatchMentionables = jest.fn()

    act(() => {
      root.render(
        <NewMentionsPlugin
          app={app}
          searchResultByQuery={() => []}
          onAddBatchMentionables={onAddBatchMentionables}
        />,
      )
    })

    act(() => {
      capturedOnQueryChange?.('linked')
    })

    const linkedOption = capturedOptions.find(
      (option): option is BatchContextTypeaheadOption =>
        option instanceof BatchContextTypeaheadOption &&
        option.source === 'linked-notes',
    )
    if (!linkedOption) {
      throw new Error('Expected Linked notes quick action')
    }

    act(() => {
      capturedOnSelectOption?.(linkedOption, null, jest.fn())
    })

    expect(onAddBatchMentionables).toHaveBeenCalledTimes(1)
    expect(onAddBatchMentionables.mock.calls[0][0]).toHaveLength(
      MAX_BATCH_CONTEXT_FILES,
    )
    expect(Notice).toHaveBeenCalledWith(
      `Added 20 linked notes to chat (3 skipped due to the ${MAX_BATCH_CONTEXT_FILES}-note limit).`,
    )

    // Selecting empty backlinks shows a Notice and does not add chips
    ;(Notice as jest.Mock).mockClear()
    onAddBatchMentionables.mockClear()

    act(() => {
      capturedOnQueryChange?.('backlinks')
    })
    const backlinksOption = capturedOptions.find(
      (option): option is BatchContextTypeaheadOption =>
        option instanceof BatchContextTypeaheadOption &&
        option.source === 'backlinks',
    )
    if (!backlinksOption) {
      throw new Error('Expected Backlinks quick action')
    }

    act(() => {
      capturedOnSelectOption?.(backlinksOption, null, jest.fn())
    })

    expect(onAddBatchMentionables).not.toHaveBeenCalled()
    expect(Notice).toHaveBeenCalledWith('No eligible backlinks to add to chat.')
  })

  it('omits batch quick actions when onAddBatchMentionables is not provided', () => {
    const noteA = createMockFile('Notes/A.md')
    const app = createMockApp({
      openFiles: [noteA],
    })

    act(() => {
      root.render(
        <NewMentionsPlugin app={app} searchResultByQuery={() => []} />,
      )
    })

    act(() => {
      capturedOnQueryChange?.('')
    })

    expect(capturedOptions).toEqual([])
  })
})
