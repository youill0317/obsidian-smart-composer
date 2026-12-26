import { act } from 'react'
import { createRoot } from 'react-dom/client'

import CompactionDivider from './CompactionDivider'

jest.mock('./ObsidianMarkdown', () => ({
  ObsidianMarkdown: ({
    content,
    scale,
  }: {
    content: string
    scale?: string
  }) => (
    <div className="mock-obsidian-markdown" data-scale={scale ?? ''}>
      {content}
    </div>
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

function getClassName(node: NodeShim): string {
  return node.className || (node.attributes.get('class') ?? '')
}

function findNode(
  root: NodeShim,
  predicate: (node: NodeShim) => boolean,
): NodeShim | null {
  if (predicate(root)) return root
  for (const child of root.childNodes) {
    const match = findNode(child, predicate)
    if (match) return match
  }
  return null
}

function triggerReactClick(node: NodeShim) {
  const propsKey = Object.keys(node).find((k) => k.startsWith('__reactProps$'))
  if (!propsKey) throw new Error('React props key not found on node')
  const props = (node as unknown as Record<string, { onClick?: () => void }>)[
    propsKey
  ]
  props.onClick?.()
}

describe('CompactionDivider', () => {
  it('renders a non-interactive separator when summary is absent or blank', () => {
    const doc = installDomShim()
    const container = doc.createElement('div')
    const root = createRoot(container as unknown as Element)

    act(() => {
      root.render(<CompactionDivider label="Compacting conversation…" />)
    })

    const separator = findNode(
      container,
      (n) => n.attributes.get('role') === 'separator',
    )
    expect(separator).not.toBeNull()
    expect(separator?.attributes.get('aria-label')).toBe(
      'Compacting conversation…',
    )
    expect(findNode(container, (n) => n.tagName === 'BUTTON')).toBeNull()

    act(() => {
      root.render(
        <CompactionDivider label="Conversation compacted" summary="   " />,
      )
    })
    expect(findNode(container, (n) => n.tagName === 'BUTTON')).toBeNull()

    act(() => {
      root.unmount()
    })
  })

  it('toggles an inline summary panel and displays customInstructions above the summary', () => {
    const doc = installDomShim()
    const container = doc.createElement('div')
    const root = createRoot(container as unknown as Element)

    act(() => {
      root.render(
        <CompactionDivider
          label="Conversation compacted"
          summary="Kept decisions about `src/api.ts`."
          customInstructions="Focus on API changes"
        />,
      )
    })

    const toggleButton = findNode(container, (n) => n.tagName === 'BUTTON')
    expect(toggleButton).not.toBeNull()
    expect(toggleButton?.attributes.get('aria-expanded')).toBe('false')
    expect(container.textContent).toContain('Conversation compacted')
    expect(container.textContent).not.toContain('Kept decisions')
    expect(container.textContent).not.toContain('Focus on API changes')

    act(() => {
      if (toggleButton) triggerReactClick(toggleButton)
    })

    expect(toggleButton?.attributes.get('aria-expanded')).toBe('true')
    const panel = findNode(
      container,
      (n) => getClassName(n) === 'smtcmp-compaction-divider-panel',
    )
    expect(panel).not.toBeNull()
    expect(panel?.childNodes.length).toBe(2)
    expect(panel?.childNodes[0]?.textContent).toContain('Focus on API changes')
    expect(panel?.childNodes[1]?.textContent).toContain(
      'Kept decisions about `src/api.ts`.',
    )
    expect(panel?.childNodes[1]?.attributes.get('data-scale')).toBe('xs')

    act(() => {
      if (toggleButton) triggerReactClick(toggleButton)
    })

    expect(toggleButton?.attributes.get('aria-expanded')).toBe('false')
    expect(
      findNode(
        container,
        (n) => getClassName(n) === 'smtcmp-compaction-divider-panel',
      ),
    ).toBeNull()

    act(() => {
      root.unmount()
    })
  })

  it('omits the custom instructions block when customInstructions is absent', () => {
    const doc = installDomShim()
    const container = doc.createElement('div')
    const root = createRoot(container as unknown as Element)

    act(() => {
      root.render(
        <CompactionDivider
          label="Earlier messages compacted"
          summary="Summary without instructions"
        />,
      )
    })

    const toggleButton = findNode(container, (n) => n.tagName === 'BUTTON')
    expect(toggleButton).not.toBeNull()

    act(() => {
      if (toggleButton) triggerReactClick(toggleButton)
    })

    expect(
      findNode(
        container,
        (n) => getClassName(n) === 'smtcmp-compaction-divider-instructions',
      ),
    ).toBeNull()
    expect(container.textContent).toContain('Summary without instructions')

    act(() => {
      root.unmount()
    })
  })
})
