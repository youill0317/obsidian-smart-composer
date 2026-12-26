import { TFile } from 'obsidian'
import { act } from 'react'
import { createRoot } from 'react-dom/client'

import { RAGSetupException } from '../../core/rag/ragErrors'
import { openMarkdownFile } from '../../utils/obsidian'

import { QueryProgressState } from './QueryProgress'
import { VaultSearchPanel, VaultSearchResultChunk } from './VaultSearchPanel'

jest.mock('path-browserify', () => ({
  __esModule: true,
  default:
    jest.requireActual<typeof import('path-browserify')>('path-browserify'),
}))

// Minimal DOM shim for React 18 createRoot in Jest node environment.
class NodeShim {
  nodeType: number
  nodeName: string
  tagName?: string
  nodeValue: string | null = null
  childNodes: NodeShim[] = []
  parentNode: NodeShim | null = null
  ownerDocument: DocumentShim | null = null
  style: Record<string, string> = {}
  attributes = new Map<string, string>()
  className = ''
  value = ''
  disabled = false
  _listeners: Record<string, ((...args: unknown[]) => void)[]> = {}
  _text = ''
  focused = false

  constructor(nodeType: number, nodeName: string) {
    this.nodeType = nodeType
    this.nodeName = nodeName
  }

  get firstChild() {
    return this.childNodes[0] ?? null
  }

  get nextSibling(): NodeShim | null {
    if (!this.parentNode) return null
    const i = this.parentNode.childNodes.indexOf(this)
    return this.parentNode.childNodes[i + 1] ?? null
  }

  appendChild(child: NodeShim) {
    if (child.parentNode) child.parentNode.removeChild(child)
    child.parentNode = this
    this.childNodes.push(child)
    return child
  }

  insertBefore(child: NodeShim, before: NodeShim | null) {
    if (child.parentNode) child.parentNode.removeChild(child)
    child.parentNode = this
    const idx = before ? this.childNodes.indexOf(before) : -1
    if (idx === -1) this.childNodes.push(child)
    else this.childNodes.splice(idx, 0, child)
    return child
  }

  removeChild(child: NodeShim) {
    const idx = this.childNodes.indexOf(child)
    if (idx !== -1) this.childNodes.splice(idx, 1)
    child.parentNode = null
    return child
  }

  setAttribute(k: string, v: string) {
    this.attributes.set(k, String(v))
  }

  setAttributeNS(_ns: string | null, k: string, v: string) {
    this.attributes.set(k, String(v))
  }

  removeAttribute(k: string) {
    this.attributes.delete(k)
  }

  addEventListener(type: string, fn: (...args: unknown[]) => void) {
    ;(this._listeners[type] ||= []).push(fn)
  }

  removeEventListener(type: string, fn: (...args: unknown[]) => void) {
    if (!this._listeners[type]) return
    this._listeners[type] = this._listeners[type].filter((f) => f !== fn)
  }

  focus() {
    this.focused = true
    if (this.ownerDocument) {
      this.ownerDocument.activeElement = this
    }
  }

  set textContent(v: string) {
    this.childNodes = []
    this._text = v
  }

  get textContent(): string {
    return (
      this._text ||
      this.childNodes
        .map((c) =>
          c.textContent !== '' ? c.textContent : (c.nodeValue ?? ''),
        )
        .join('')
    )
  }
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
    el.ownerDocument = this
    el.tagName = tag.toUpperCase()
    return el
  }

  createElementNS(_ns: string, tag: string) {
    return this.createElement(tag)
  }

  createTextNode(text: string) {
    const t = new NodeShim(3, '#text')
    t.nodeValue = String(text)
    t.ownerDocument = this
    return t
  }

  createComment(text: string) {
    const c = new NodeShim(8, '#comment')
    c.nodeValue = String(text)
    c.ownerDocument = this
    return c
  }
}

function installDomShim() {
  const doc = new DocumentShim()
  const g = globalThis as Record<string, unknown>
  g.window = globalThis
  g.document = doc
  g.HTMLElement = NodeShim
  g.Element = NodeShim
  g.Node = NodeShim
  g.HTMLIFrameElement = class HTMLIFrameElement extends NodeShim {}
  g.IS_REACT_ACT_ENVIRONMENT = true
  g.requestAnimationFrame = (cb: () => void) => {
    cb()
    return 0
  }
  return doc
}

function getReactProps(node: NodeShim | null): Record<string, unknown> | null {
  if (!node) return null
  const key = Object.keys(node).find((k) => k.startsWith('__reactProps$'))
  if (!key) return null
  return (node as unknown as Record<string, Record<string, unknown>>)[key]
}

function getClassName(node: NodeShim): string {
  return node.attributes.get('class') ?? node.className
}

function isDisabled(node: NodeShim | null): boolean {
  if (!node) return false
  return node.disabled || node.attributes.has('disabled')
}

function findNodes(
  root: NodeShim,
  predicate: (node: NodeShim) => boolean,
): NodeShim[] {
  const matches: NodeShim[] = []
  const visit = (node: NodeShim) => {
    if (predicate(node)) matches.push(node)
    for (const child of node.childNodes) {
      visit(child)
    }
  }
  visit(root)
  return matches
}

function findNode(
  root: NodeShim,
  predicate: (node: NodeShim) => boolean,
): NodeShim | null {
  return findNodes(root, predicate)[0] ?? null
}

let activeFile: TFile | null = null
const workspaceListeners = new Map<string, Set<() => void>>()
const mockOpenSettings = jest.fn()
const mockProcessQuery = jest.fn<
  Promise<VaultSearchResultChunk[]>,
  [
    {
      query: string
      onQueryProgressChange?: (state: QueryProgressState) => void
    },
  ]
>()
const mockFindRelatedNotesLocally = jest.fn<
  Promise<{ indexed: boolean; results: VaultSearchResultChunk[] }>,
  [{ filePath: string }]
>()
const mockUpdateVaultIndex = jest.fn<
  Promise<{ indexedFiles: number; failedFiles: unknown[] }>,
  [
    { reindexAll: boolean; scope?: { files: string[]; folders: string[] } },
    ((state: QueryProgressState) => void)?,
  ]
>()
const mockGetRAGEngine = jest.fn()

jest.mock('../../contexts/app-context', () => {
  const app = {
    workspace: {
      getActiveFile: () => activeFile,
      on: jest.fn((event: string, cb: () => void) => {
        const set = workspaceListeners.get(event) ?? new Set()
        set.add(cb)
        workspaceListeners.set(event, set)
      }),
      off: jest.fn((event: string, cb: () => void) => {
        workspaceListeners.get(event)?.delete(cb)
      }),
    },
  }
  return { useApp: () => app }
})

jest.mock('../../contexts/plugin-context', () => ({
  usePlugin: () => ({
    openSettings: mockOpenSettings,
  }),
}))

jest.mock('../../contexts/rag-context', () => ({
  useRAG: () => ({
    getRAGEngine: mockGetRAGEngine,
  }),
}))

jest.mock('../../contexts/settings-context', () => ({
  useSettings: () => ({
    settings: {
      embeddingModelId: 'openai/text-embedding-3-small',
      embeddingModels: [
        {
          id: 'openai/text-embedding-3-small',
          providerId: 'openai',
          providerType: 'openai',
          model: 'text-embedding-3-small',
          dimension: 1536,
        },
      ],
      providers: [
        {
          id: 'openai',
          type: 'openai',
        },
      ],
    },
  }),
}))

jest.mock('../../utils/obsidian', () => ({
  openMarkdownFile: jest.fn(),
}))

function createMockChunk(
  overrides: Partial<VaultSearchResultChunk> = {},
): VaultSearchResultChunk {
  return {
    id: 1,
    path: 'projects/alpha/design.md',
    mtime: 1000,
    content: 'Architecture overview',
    model: 'text-embedding-3-small',
    dimension: 1536,
    metadata: { startLine: 14, endLine: 32 },
    similarity: 0.876,
    ...overrides,
  }
}

function createMockTFile(path: string, extension = 'md'): TFile {
  const name = path.split('/').pop() ?? path
  const basename = name.replace(/\.[^.]+$/, '')
  return {
    path,
    name,
    basename,
    extension,
  } as unknown as TFile
}

describe('VaultSearchPanel', () => {
  let doc: DocumentShim
  let container: NodeShim
  let root: ReturnType<typeof createRoot>

  beforeEach(() => {
    doc = installDomShim()
    container = doc.createElement('div')
    doc.body.appendChild(container)
    root = createRoot(container as unknown as HTMLElement)

    activeFile = createMockTFile('notes/current.md')
    workspaceListeners.clear()
    jest.clearAllMocks()
    mockGetRAGEngine.mockResolvedValue({
      processQuery: mockProcessQuery,
      findRelatedNotesLocally: mockFindRelatedNotesLocally,
      updateVaultIndex: mockUpdateVaultIndex,
    })
  })

  afterEach(() => {
    act(() => {
      root.unmount()
    })
  })

  function renderPanel(props?: {
    attachedFilePaths?: ReadonlySet<string>
    onAttachFile?: (filePath: string) => void
    onClose?: () => void
  }) {
    const onAttachFile = props?.onAttachFile ?? jest.fn()
    const onClose = props?.onClose ?? jest.fn()
    act(() => {
      root.render(
        <VaultSearchPanel
          attachedFilePaths={props?.attachedFilePaths ?? new Set()}
          onAttachFile={onAttachFile}
          onClose={onClose}
        />,
      )
    })
    return { onAttachFile, onClose }
  }

  function setSearchQuery(value: string) {
    const input = findNode(container, (n) => n.tagName === 'INPUT')
    expect(input).not.toBeNull()
    const props = getReactProps(input)
    const onChange = props?.onChange as
      | ((e: { target: { value: string } }) => void)
      | undefined
    act(() => {
      onChange?.({ target: { value } })
    })
  }

  async function submitSearchForm() {
    const form = findNode(container, (n) => n.tagName === 'FORM')
    expect(form).not.toBeNull()
    const props = getReactProps(form)
    const onSubmit = props?.onSubmit as
      | ((e: { preventDefault: () => void }) => void)
      | undefined
    await act(async () => {
      onSubmit?.({ preventDefault: jest.fn() })
      await Promise.resolve()
      await Promise.resolve()
    })
  }

  it('runs free-text semantic search via RAGEngine.processQuery, shows progress, opens matched file, and attaches file', async () => {
    let resolveQuery!: (chunks: VaultSearchResultChunk[]) => void
    let capturedProgressCallback:
      | ((state: QueryProgressState) => void)
      | undefined

    mockProcessQuery.mockImplementation(
      ({ onQueryProgressChange }) =>
        new Promise<VaultSearchResultChunk[]>((resolve) => {
          capturedProgressCallback = onQueryProgressChange
          resolveQuery = resolve
        }),
    )

    const { onAttachFile } = renderPanel()
    setSearchQuery('distributed consensus')
    await submitSearchForm()

    expect(mockProcessQuery).toHaveBeenCalledTimes(1)
    expect(mockProcessQuery).toHaveBeenCalledWith(
      expect.objectContaining({
        query: 'distributed consensus',
      }),
    )

    // Verify indexing progress feedback renders inline
    act(() => {
      capturedProgressCallback?.({
        type: 'indexing',
        indexProgress: {
          totalFiles: 3,
          completedChunks: 5,
          totalChunks: 10,
        },
      })
    })
    expect(container.textContent).toContain('Indexing 3 files (5/10 chunks)')

    const chunk = createMockChunk()
    await act(async () => {
      resolveQuery([chunk])
      await Promise.resolve()
    })

    expect(container.textContent).toContain('0.876')
    expect(container.textContent).toContain('design.md')
    expect(container.textContent).toContain('projects/alpha')
    expect(container.textContent).toContain('14 - 32')

    // Click result row to open note at startLine
    const resultBtn = findNode(
      container,
      (n) =>
        n.tagName === 'BUTTON' &&
        getClassName(n).includes('smtcmp-similarity-search-item'),
    )
    expect(resultBtn).not.toBeNull()
    act(() => {
      const onClick = getReactProps(resultBtn)?.onClick as
        | ((e: unknown) => void)
        | undefined
      onClick?.({})
    })
    expect(openMarkdownFile).toHaveBeenCalledWith(
      expect.anything(),
      'projects/alpha/design.md',
      14,
    )

    // Click attach button to add MentionableFile
    const attachBtn = findNode(
      container,
      (n) =>
        n.tagName === 'BUTTON' &&
        getClassName(n).includes('smtcmp-vault-search-attach-btn'),
    )
    expect(attachBtn).not.toBeNull()
    act(() => {
      const onClick = getReactProps(attachBtn)?.onClick as
        | (() => void)
        | undefined
      onClick?.()
    })
    expect(onAttachFile).toHaveBeenCalledWith('projects/alpha/design.md')
  })

  it('finds related notes for an indexed active Markdown file locally without calling processQuery or updateVaultIndex', async () => {
    mockFindRelatedNotesLocally.mockResolvedValue({
      indexed: true,
      results: [
        createMockChunk({
          id: 2,
          path: 'notes/related.md',
          similarity: 0.842,
          metadata: { startLine: 5, endLine: 20 },
        }),
      ],
    })

    renderPanel()

    const relatedBtn = findNode(
      container,
      (n) =>
        n.tagName === 'BUTTON' &&
        getClassName(n).includes('smtcmp-vault-search-related-btn'),
    )
    expect(relatedBtn).not.toBeNull()
    expect(isDisabled(relatedBtn)).toBe(false)

    await act(async () => {
      const onClick = getReactProps(relatedBtn)?.onClick as
        | (() => void)
        | undefined
      onClick?.()
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(mockFindRelatedNotesLocally).toHaveBeenCalledWith({
      filePath: 'notes/current.md',
    })
    expect(mockProcessQuery).not.toHaveBeenCalled()
    expect(mockUpdateVaultIndex).not.toHaveBeenCalled()
    expect(container.textContent).toContain('related.md')
    expect(container.textContent).toContain(
      'Related to current (1) · Local index',
    )
  })

  it('discloses provider transfer and requires opt-in before indexing an unindexed active note', async () => {
    mockFindRelatedNotesLocally
      .mockResolvedValueOnce({ indexed: false, results: [] })
      .mockResolvedValueOnce({
        indexed: true,
        results: [
          createMockChunk({
            id: 4,
            path: 'notes/after-index.md',
            similarity: 0.888,
          }),
        ],
      })
    mockUpdateVaultIndex.mockResolvedValue({
      indexedFiles: 1,
      failedFiles: [],
    })

    renderPanel()

    const relatedBtn = findNode(
      container,
      (n) =>
        n.tagName === 'BUTTON' &&
        getClassName(n).includes('smtcmp-vault-search-related-btn'),
    )
    await act(async () => {
      const onClick = getReactProps(relatedBtn)?.onClick as
        | (() => void)
        | undefined
      onClick?.()
      await Promise.resolve()
      await Promise.resolve()
    })

    // No remote call happens until the user opts in
    expect(mockProcessQuery).not.toHaveBeenCalled()
    expect(mockUpdateVaultIndex).not.toHaveBeenCalled()
    expect(container.textContent).toContain(
      '"current.md" is not in the local index yet.',
    )
    expect(container.textContent).toContain('No note text was sent.')
    expect(container.textContent).toContain(
      'saved contents (not unsaved edits) to OpenAI',
    )

    // User explicitly opts in to index the saved note
    const indexBtn = findNodes(container, (n) => n.tagName === 'BUTTON').find(
      (b) => b.textContent.includes('Index saved note & search'),
    )
    expect(indexBtn).toBeDefined()

    await act(async () => {
      const onClick = getReactProps(indexBtn ?? null)?.onClick as
        | (() => void)
        | undefined
      onClick?.()
      await Promise.resolve()
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(mockUpdateVaultIndex).toHaveBeenCalledWith(
      {
        reindexAll: false,
        scope: { files: ['notes/current.md'], folders: [] },
      },
      expect.any(Function),
    )
    expect(mockProcessQuery).not.toHaveBeenCalled()
    expect(container.textContent).toContain('after-index.md')
    expect(container.textContent).toContain(
      'Related to current (1) · Local index',
    )
  })

  it('disables related-notes action when no Markdown file is active and does not auto-search on file switch', () => {
    activeFile = null
    renderPanel()

    const relatedBtn = findNode(
      container,
      (n) =>
        n.tagName === 'BUTTON' &&
        getClassName(n).includes('smtcmp-vault-search-related-btn'),
    )
    expect(isDisabled(relatedBtn)).toBe(true)
    expect(container.textContent).toContain('No active Markdown note')

    // Switching to a PDF keeps it disabled and never triggers processQuery
    activeFile = createMockTFile('docs/paper.pdf', 'pdf')
    act(() => {
      workspaceListeners.get('active-leaf-change')?.forEach((cb) => cb())
    })
    expect(isDisabled(relatedBtn)).toBe(true)
    expect(mockProcessQuery).not.toHaveBeenCalled()

    // Switching to a Markdown note enables the button without triggering processQuery
    activeFile = createMockTFile('notes/idea.md', 'md')
    act(() => {
      workspaceListeners.get('file-open')?.forEach((cb) => cb())
    })
    expect(isDisabled(relatedBtn)).toBe(false)
    expect(mockProcessQuery).not.toHaveBeenCalled()
  })

  it('ignores stale async responses when a newer search supersedes an older one', async () => {
    let resolveFirst!: (chunks: VaultSearchResultChunk[]) => void
    let resolveSecond!: (chunks: VaultSearchResultChunk[]) => void

    mockProcessQuery
      .mockImplementationOnce(
        () =>
          new Promise<VaultSearchResultChunk[]>((resolve) => {
            resolveFirst = resolve
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise<VaultSearchResultChunk[]>((resolve) => {
            resolveSecond = resolve
          }),
      )

    renderPanel()

    setSearchQuery('first query')
    await submitSearchForm()

    setSearchQuery('second query')
    await submitSearchForm()

    // Resolve the second query first
    await act(async () => {
      resolveSecond([
        createMockChunk({ id: 2, path: 'notes/second-result.md' }),
      ])
      await Promise.resolve()
    })
    expect(container.textContent).toContain('second-result.md')

    // Now resolve the stale first query — it must be ignored
    await act(async () => {
      resolveFirst([createMockChunk({ id: 1, path: 'notes/stale-result.md' })])
      await Promise.resolve()
    })
    expect(container.textContent).toContain('second-result.md')
    expect(container.textContent).not.toContain('stale-result.md')
  })

  it('shows inline error with Open RAG Settings and Retry buttons when embedding provider is not configured', async () => {
    mockProcessQuery.mockRejectedValueOnce(
      new RAGSetupException({
        code: 'provider-not-configured',
        title: 'Embedding provider not configured',
        message: 'OpenAI API key is missing.',
        canOpenSettings: true,
        canRetry: true,
      }),
    )

    renderPanel()
    setSearchQuery('test query')
    await submitSearchForm()

    expect(container.textContent).toContain('Embedding provider not configured')
    expect(container.textContent).toContain('OpenAI API key is missing.')

    const buttons = findNodes(container, (n) => n.tagName === 'BUTTON')
    const settingsBtn = buttons.find((b) =>
      b.textContent.includes('Open RAG Settings'),
    )
    const retryBtn = buttons.find((b) => b.textContent.includes('Retry'))
    expect(settingsBtn).toBeDefined()
    expect(retryBtn).toBeDefined()

    act(() => {
      const onClick = getReactProps(settingsBtn ?? null)?.onClick as
        | (() => void)
        | undefined
      onClick?.()
    })
    expect(mockOpenSettings).toHaveBeenCalledWith('rag')

    // Retry re-runs the failed search
    mockProcessQuery.mockResolvedValueOnce([
      createMockChunk({ id: 3, path: 'notes/recovered.md' }),
    ])
    await act(async () => {
      const onClick = getReactProps(retryBtn ?? null)?.onClick as
        | (() => void)
        | undefined
      onClick?.()
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(mockProcessQuery).toHaveBeenCalledTimes(2)
    expect(container.textContent).toContain('recovered.md')
  })
})
