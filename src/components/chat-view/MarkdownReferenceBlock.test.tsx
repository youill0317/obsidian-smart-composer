import { App, Notice, TFile } from 'obsidian'
import { ComponentProps, act } from 'react'
import { createRoot } from 'react-dom/client'

import { useApp } from '../../contexts/app-context'
import { useOptionalChatView } from '../../contexts/chat-view-context'
import { readTFileContent } from '../../utils/obsidian'

import MarkdownReferenceBlock from './MarkdownReferenceBlock'

jest.mock('../../contexts/app-context', () => ({
  useApp: jest.fn(),
}))

jest.mock('../../contexts/chat-view-context', () => ({
  useOptionalChatView: jest.fn(),
}))

jest.mock('../../utils/obsidian', () => {
  const actual = jest.requireActual<typeof import('../../utils/obsidian')>(
    '../../utils/obsidian',
  )
  return {
    ...actual,
    readTFileContent: jest.fn(),
  }
})

jest.mock('./ObsidianMarkdown', () => ({
  ObsidianMarkdown: ({
    content,
    sourcePath,
  }: {
    content: string
    sourcePath?: string
  }) => (
    <div data-testid="obsidian-markdown" data-source-path={sourcePath ?? ''}>
      {content}
    </div>
  ),
}))

jest.mock('./SyntaxHighlighterWrapper', () => ({
  MemoizedSyntaxHighlighterWrapper: ({ children }: { children: string }) => (
    <pre data-testid="syntax-highlighter">{children}</pre>
  ),
}))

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
  innerHTML = ''
  _listeners: Record<string, ((...args: unknown[]) => void)[]> = {}
  _text = ''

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
    if (k === 'class') {
      this.className = String(v)
    }
    this.attributes.set(k, String(v))
  }

  setAttributeNS(_ns: string | null, k: string, v: string) {
    this.setAttribute(k, v)
  }

  removeAttribute(k: string) {
    if (k === 'class') {
      this.className = ''
    }
    this.attributes.delete(k)
  }

  getAttribute(k: string) {
    if (k === 'class') {
      return this.className || (this.attributes.get(k) ?? null)
    }
    return this.attributes.get(k) ?? null
  }

  addEventListener(type: string, fn: (...args: unknown[]) => void) {
    ;(this._listeners[type] ||= []).push(fn)
  }

  removeEventListener(type: string, fn: (...args: unknown[]) => void) {
    if (!this._listeners[type]) return
    this._listeners[type] = this._listeners[type].filter((f) => f !== fn)
  }

  querySelectorAll() {
    return []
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
  return doc
}

function findNodes(
  root: NodeShim,
  predicate: (node: NodeShim) => boolean,
): NodeShim[] {
  const results: NodeShim[] = []
  const walk = (node: NodeShim) => {
    if (predicate(node)) {
      results.push(node)
    }
    for (const child of node.childNodes) {
      walk(child)
    }
  }
  walk(root)
  return results
}

function hasClass(node: NodeShim, className: string): boolean {
  return node.className.split(/\s+/).includes(className)
}

function invokeReactOnClick(node: NodeShim) {
  const reactPropsKey = Object.keys(node).find((key) =>
    key.startsWith('__reactProps$'),
  )
  if (!reactPropsKey) {
    throw new Error(`No React props found on node ${node.nodeName}`)
  }
  const props = (node as unknown as Record<string, unknown>)[reactPropsKey] as {
    onClick?: (event?: unknown) => void
  }
  if (!props.onClick) {
    throw new Error(`No onClick handler found on node ${node.nodeName}`)
  }
  props.onClick({ nativeEvent: {} })
}

function createMockFile(path: string): TFile {
  const file = Object.create(TFile.prototype) as TFile
  Object.assign(file, { path })
  return file
}

async function flushMicrotasks() {
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
  })
}

async function renderBlock(
  props: ComponentProps<typeof MarkdownReferenceBlock>,
) {
  const doc = installDomShim()
  const container = doc.createElement('div')
  doc.body.appendChild(container)
  const root = createRoot(container as unknown as Element)

  await act(async () => {
    root.render(<MarkdownReferenceBlock {...props} />)
  })

  return {
    container,
    rerender: async (
      nextProps: ComponentProps<typeof MarkdownReferenceBlock>,
    ) => {
      await act(async () => {
        root.render(<MarkdownReferenceBlock {...nextProps} />)
      })
    },
    unmount: async () => {
      await act(async () => {
        root.unmount()
      })
    },
  }
}

describe('MarkdownReferenceBlock', () => {
  const mockReadTFileContent = readTFileContent as jest.Mock
  let getFileByPath: jest.Mock
  let openFile: jest.Mock
  let mockApp: App

  beforeEach(() => {
    jest.clearAllMocks()
    getFileByPath = jest.fn()
    openFile = jest.fn()
    mockApp = {
      vault: {
        getFileByPath,
      },
      workspace: {
        getLeavesOfType: jest.fn(() => []),
        setActiveLeaf: jest.fn(),
        getLeaf: jest.fn(() => ({ openFile })),
        trigger: jest.fn(),
        getActiveFile: jest.fn(() => null),
      },
    } as unknown as App
    ;(useApp as jest.Mock).mockReturnValue(mockApp)
    ;(useOptionalChatView as jest.Mock).mockReturnValue(undefined)
  })

  it('renders sliced content, filename, line range, and raw-text toggle when file and lines exist', async () => {
    const file = createMockFile('notes/guide.md')
    getFileByPath.mockReturnValue(file)
    mockReadTFileContent.mockResolvedValue('Line 1\nLine 2\nLine 3\nLine 4')

    const { container, unmount } = await renderBlock({
      filename: 'notes/guide.md',
      startLine: 2,
      endLine: 3,
    })

    const blocks = findNodes(container, (n) => hasClass(n, 'smtcmp-code-block'))
    expect(blocks).toHaveLength(1)

    const header = findNodes(container, (n) =>
      hasClass(n, 'smtcmp-code-block-header'),
    )[0]
    expect(header.textContent).toContain('notes/guide.md')
    expect(header.textContent).toContain('Lines 2-3')

    const markdown = findNodes(
      container,
      (n) => n.getAttribute('data-testid') === 'obsidian-markdown',
    )[0]
    expect(markdown.textContent).toBe('Line 2\nLine 3')
    expect(markdown.getAttribute('data-source-path')).toBe('notes/guide.md')

    const toggleButton = findNodes(container, (n) =>
      hasClass(n, 'smtcmp-code-block-header-button'),
    )[0]
    expect(toggleButton).toBeDefined()
    expect(toggleButton.textContent).toContain('View Raw Text')

    await act(async () => {
      invokeReactOnClick(toggleButton)
    })

    const raw = findNodes(
      container,
      (n) => n.getAttribute('data-testid') === 'syntax-highlighter',
    )[0]
    expect(raw.textContent).toBe('Line 2\nLine 3')
    expect(toggleButton.textContent).toContain('View Formatted')

    await unmount()
  })

  it('displays a single line number in the header when startLine equals endLine', async () => {
    const file = createMockFile('notes/single.md')
    getFileByPath.mockReturnValue(file)
    mockReadTFileContent.mockResolvedValue('Alpha\nBeta\nGamma')

    const { container, unmount } = await renderBlock({
      filename: 'notes/single.md',
      startLine: 2,
      endLine: 2,
    })

    const lineRange = findNodes(container, (n) =>
      hasClass(n, 'smtcmp-code-block-header-line-range'),
    )[0]
    expect(lineRange.textContent).toBe('Line 2')

    const markdown = findNodes(
      container,
      (n) => n.getAttribute('data-testid') === 'obsidian-markdown',
    )[0]
    expect(markdown.textContent).toBe('Beta')

    await unmount()
  })

  it('renders a muted missing-file fallback, hides the toggle button, and triggers Notice on header click', async () => {
    getFileByPath.mockReturnValue(null)

    const { container, unmount } = await renderBlock({
      filename: 'notes/deleted.md',
      startLine: 10,
      endLine: 15,
    })

    const blocks = findNodes(container, (n) => hasClass(n, 'smtcmp-code-block'))
    expect(blocks).toHaveLength(1)

    const header = findNodes(container, (n) =>
      hasClass(n, 'smtcmp-code-block-header'),
    )[0]
    expect(header.textContent).toContain('notes/deleted.md')
    expect(header.textContent).toContain('Lines 10-15')

    const fallback = findNodes(container, (n) =>
      hasClass(n, 'smtcmp-code-block-fallback'),
    )
    expect(fallback).toHaveLength(1)
    expect(fallback[0].textContent).toContain('File not found')

    const toggleButtons = findNodes(container, (n) =>
      hasClass(n, 'smtcmp-code-block-header-button'),
    )
    expect(toggleButtons).toHaveLength(0)

    const fileLinkButton = findNodes(container, (n) =>
      hasClass(n, 'smtcmp-file-link-button'),
    )[0]
    expect(() => invokeReactOnClick(fileLinkButton)).not.toThrow()
    expect(Notice).toHaveBeenCalledTimes(1)
    expect(Notice).toHaveBeenCalledWith(
      expect.stringContaining('notes/deleted.md'),
    )

    await unmount()
  })

  it('renders a muted empty-range fallback and hides the toggle button when note is shorter than startLine', async () => {
    const file = createMockFile('notes/short.md')
    getFileByPath.mockReturnValue(file)
    mockReadTFileContent.mockResolvedValue('Only line 1\nOnly line 2')

    const { container, unmount } = await renderBlock({
      filename: 'notes/short.md',
      startLine: 5,
      endLine: 10,
    })

    const header = findNodes(container, (n) =>
      hasClass(n, 'smtcmp-code-block-header'),
    )[0]
    expect(header.textContent).toContain('notes/short.md')
    expect(header.textContent).toContain('Lines 5-10')

    const fallback = findNodes(container, (n) =>
      hasClass(n, 'smtcmp-code-block-fallback'),
    )
    expect(fallback).toHaveLength(1)
    expect(fallback[0].textContent).toContain('no longer available')

    const toggleButtons = findNodes(container, (n) =>
      hasClass(n, 'smtcmp-code-block-header-button'),
    )
    expect(toggleButtons).toHaveLength(0)

    const fileLinkButton = findNodes(container, (n) =>
      hasClass(n, 'smtcmp-file-link-button'),
    )[0]
    invokeReactOnClick(fileLinkButton)
    expect(openFile).toHaveBeenCalledWith(file, { eState: { line: 4 } })

    await unmount()
  })

  it('renders a muted read-error fallback and hides the toggle button when readTFileContent rejects', async () => {
    const file = createMockFile('notes/unreadable.md')
    getFileByPath.mockReturnValue(file)
    mockReadTFileContent.mockRejectedValue(new Error('Disk read failed'))

    const { container, unmount } = await renderBlock({
      filename: 'notes/unreadable.md',
      startLine: 1,
      endLine: 3,
    })

    const fallback = findNodes(container, (n) =>
      hasClass(n, 'smtcmp-code-block-fallback'),
    )
    expect(fallback).toHaveLength(1)
    expect(fallback[0].textContent).toContain('Unable to load')

    const toggleButtons = findNodes(container, (n) =>
      hasClass(n, 'smtcmp-code-block-header-button'),
    )
    expect(toggleButtons).toHaveLength(0)

    await unmount()
  })

  it('ignores stale async reads when props change or component unmounts', async () => {
    const fileA = createMockFile('notes/a.md')
    const fileB = createMockFile('notes/b.md')
    getFileByPath.mockImplementation((path: string) =>
      path === 'notes/a.md' ? fileA : fileB,
    )

    let resolveA!: (value: string) => void
    let resolveB!: (value: string) => void
    mockReadTFileContent.mockImplementation((file: TFile) => {
      if (file === fileA) {
        return new Promise<string>((resolve) => {
          resolveA = resolve
        })
      }
      return new Promise<string>((resolve) => {
        resolveB = resolve
      })
    })

    const { container, rerender, unmount } = await renderBlock({
      filename: 'notes/a.md',
      startLine: 1,
      endLine: 1,
    })

    await rerender({
      filename: 'notes/b.md',
      startLine: 1,
      endLine: 1,
    })

    // Resolve B first, then stale A resolves later
    resolveB('Content from B')
    await flushMicrotasks()

    resolveA('Stale content from A')
    await flushMicrotasks()

    const markdown = findNodes(
      container,
      (n) => n.getAttribute('data-testid') === 'obsidian-markdown',
    )[0]
    expect(markdown.textContent).toBe('Content from B')
    expect(markdown.getAttribute('data-source-path')).toBe('notes/b.md')

    // Now test unmount cancellation with a pending read
    let resolveC!: (value: string) => void
    mockReadTFileContent.mockImplementationOnce(
      () =>
        new Promise<string>((resolve) => {
          resolveC = resolve
        }),
    )

    await rerender({
      filename: 'notes/a.md',
      startLine: 1,
      endLine: 2,
    })
    await unmount()

    resolveC('Resolved after unmount')
    await flushMicrotasks()
  })
})
