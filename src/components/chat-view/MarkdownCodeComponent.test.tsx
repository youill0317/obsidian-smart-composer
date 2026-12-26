import { act } from 'react'
import { createRoot } from 'react-dom/client'

import MarkdownCodeComponent from './MarkdownCodeComponent'

jest.mock('../../contexts/dark-mode-context', () => ({
  useDarkModeContext: () => ({ isDarkMode: false }),
}))

jest.mock('../common/FileLinkButton', () => ({
  FileLinkButton: ({ children }: { children: string }) => (
    <span>{children}</span>
  ),
}))

jest.mock('./ObsidianMarkdown', () => ({
  ObsidianMarkdown: ({ content }: { content: string }) => <div>{content}</div>,
}))

jest.mock('./SyntaxHighlighterWrapper', () => ({
  MemoizedSyntaxHighlighterWrapper: ({ children }: { children: string }) => (
    <pre>{children}</pre>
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
    this.attributes.set(k, String(v))
  }

  setAttributeNS(_ns: string | null, k: string, v: string) {
    this.attributes.set(k, String(v))
  }

  removeAttribute(k: string) {
    this.attributes.delete(k)
  }

  getAttribute(k: string) {
    return this.attributes.get(k) ?? null
  }

  addEventListener() {}
  removeEventListener() {}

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
    if (predicate(node)) results.push(node)
    for (const child of node.childNodes) walk(child)
  }
  walk(root)
  return results
}

function invokeReactOnClick(node: NodeShim) {
  const reactPropsKey = Object.keys(node).find((key) =>
    key.startsWith('__reactProps$'),
  )
  if (!reactPropsKey) throw new Error('No React props found')
  const props = (node as unknown as Record<string, unknown>)[reactPropsKey] as {
    onClick?: () => void
  }
  props.onClick?.()
}

describe('MarkdownCodeComponent direct actions', () => {
  beforeEach(() => {
    jest.useFakeTimers()
  })

  afterEach(() => {
    jest.useRealTimers()
  })

  it('renders Insert and New Note buttons in both header and footer toolbars and invokes callbacks', async () => {
    const doc = installDomShim()
    const container = doc.createElement('div')
    const root = createRoot(container as unknown as HTMLElement)

    const onApply = jest.fn()
    const onInsertAtCursor = jest.fn(() => true)
    const onCreateNote = jest.fn().mockResolvedValue(true)

    await act(async () => {
      root.render(
        <MarkdownCodeComponent
          onApply={onApply}
          onInsertAtCursor={onInsertAtCursor}
          onCreateNote={onCreateNote}
          isApplying={false}
          filename="Notes/Summary.md"
        >
          {'# Summary\nKey takeaways'}
        </MarkdownCodeComponent>,
      )
    })

    const insertButtons = findNodes(
      container,
      (node) =>
        node.tagName === 'BUTTON' &&
        node.getAttribute('aria-label') === 'Insert at cursor',
    )
    const createButtons = findNodes(
      container,
      (node) =>
        node.tagName === 'BUTTON' &&
        node.getAttribute('aria-label') === 'Create new note',
    )

    expect(insertButtons).toHaveLength(2)
    expect(createButtons).toHaveLength(2)

    // Verify all header/footer action labels use smtcmp-code-block-header-button-label
    for (const button of [...insertButtons, ...createButtons]) {
      const buttonClass =
        button.className || (button.getAttribute('class') ?? '')
      expect(buttonClass).toContain('smtcmp-code-block-header-button')
      const labels = findNodes(button, (node) =>
        (node.className || (node.getAttribute('class') ?? '')).includes(
          'smtcmp-code-block-header-button-label',
        ),
      )
      expect(labels).toHaveLength(1)
    }

    await act(async () => {
      invokeReactOnClick(insertButtons[0])
      await Promise.resolve()
    })
    expect(onInsertAtCursor).toHaveBeenCalledWith('# Summary\nKey takeaways')
    expect(onApply).not.toHaveBeenCalled()

    await act(async () => {
      invokeReactOnClick(createButtons[1])
      await Promise.resolve()
    })
    expect(onCreateNote).toHaveBeenCalledWith(
      '# Summary\nKey takeaways',
      'Notes/Summary.md',
    )
    expect(onApply).not.toHaveBeenCalled()

    act(() => {
      jest.runAllTimers()
    })

    await act(async () => {
      root.unmount()
    })
  })
})
