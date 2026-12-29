import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'

import { useApp } from '../../contexts/app-context'

import SimilaritySearchResults, {
  SimiliartySearchItem,
} from './SimilaritySearchResults'

jest.mock('../../contexts/app-context', () => ({
  useApp: jest.fn(),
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
  _listeners: Record<string, ((event: unknown) => void)[]> = {}

  constructor(nodeType: number, nodeName: string) {
    this.nodeType = nodeType
    this.nodeName = nodeName
  }

  get firstChild() {
    return this.childNodes[0] ?? null
  }

  get nextSibling(): NodeShim | null {
    if (!this.parentNode) return null
    const idx = this.parentNode.childNodes.indexOf(this)
    return this.parentNode.childNodes[idx + 1] ?? null
  }

  get textContent(): string {
    if (this.nodeType === 3) return this.nodeValue ?? ''
    return this.childNodes.map((child) => child.textContent).join('')
  }

  set textContent(value: string) {
    this.childNodes = []
    if (value) {
      const textNode = new NodeShim(3, '#text')
      textNode.nodeValue = value
      textNode.parentNode = this
      textNode.ownerDocument = this.ownerDocument
      this.childNodes.push(textNode)
    }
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
    if (k === 'class') this.className = String(v)
  }

  setAttributeNS(_ns: string | null, k: string, v: string) {
    this.setAttribute(k, v)
  }

  getAttribute(k: string) {
    return this.attributes.get(k) ?? null
  }

  removeAttribute(k: string) {
    this.attributes.delete(k)
  }

  addEventListener(type: string, fn: (event: unknown) => void) {
    ;(this._listeners[type] ||= []).push(fn)
  }

  removeEventListener(type: string, fn: (event: unknown) => void) {
    if (!this._listeners[type]) return
    this._listeners[type] = this._listeners[type].filter((f) => f !== fn)
  }

  dispatchEvent(event: {
    type: string
    target?: unknown
    currentTarget?: unknown
    bubbles?: boolean
    preventDefault?: () => void
    stopPropagation?: () => void
  }) {
    event.target = event.target ?? this
    event.preventDefault = event.preventDefault ?? jest.fn()
    event.stopPropagation = event.stopPropagation ?? jest.fn()
    for (const fn of [...(this._listeners[event.type] ?? [])]) {
      event.currentTarget = this
      fn(event)
    }
    if (event.bubbles) {
      let current: NodeShim | null = this.parentNode
      while (current) {
        event.currentTarget = current
        for (const fn of [...(current._listeners[event.type] ?? [])]) {
          fn(event)
        }
        current = current.parentNode
      }
    }
    return true
  }

  findAll(predicate: (node: NodeShim) => boolean): NodeShim[] {
    const results: NodeShim[] = []
    const visit = (node: NodeShim) => {
      if (predicate(node)) results.push(node)
      for (const child of node.childNodes) {
        visit(child)
      }
    }
    visit(this)
    return results
  }
}

class DocumentShim extends NodeShim {
  documentElement: NodeShim
  body: NodeShim
  activeElement: NodeShim | null = null
  defaultView: typeof globalThis

  constructor() {
    super(9, '#document')
    this.documentElement = this.createElement('html')
    this.body = this.createElement('body')
    this.activeElement = this.body
    this.defaultView = globalThis
    this.documentElement.appendChild(this.body)
    this.appendChild(this.documentElement)
  }

  createElement(tag: string) {
    const el = new NodeShim(1, tag.toUpperCase())
    el.tagName = tag.toUpperCase()
    el.ownerDocument = this
    return el
  }

  createElementNS(_ns: string, tag: string) {
    return this.createElement(tag)
  }

  createTextNode(text: string) {
    const node = new NodeShim(3, '#text')
    node.nodeValue = String(text)
    node.ownerDocument = this
    return node
  }

  createComment(text: string) {
    const node = new NodeShim(8, '#comment')
    node.nodeValue = String(text)
    node.ownerDocument = this
    return node
  }
}

function invokeReactOnClick(node: NodeShim) {
  const reactPropsKey = Object.keys(node).find((key) =>
    key.startsWith('__reactProps$'),
  )
  if (!reactPropsKey) {
    throw new Error(`No React props found on node ${node.nodeName}`)
  }
  const props = (node as unknown as Record<string, unknown>)[reactPropsKey] as {
    onClick?: () => void
  }
  props.onClick?.()
}

function installDomGlobals() {
  const g = globalThis as Record<string, unknown>
  const prev = {
    window: g.window,
    document: g.document,
    Node: g.Node,
    Element: g.Element,
    HTMLElement: g.HTMLElement,
    HTMLIFrameElement: g.HTMLIFrameElement,
    IS_REACT_ACT_ENVIRONMENT: g.IS_REACT_ACT_ENVIRONMENT,
  }
  const doc = new DocumentShim()
  class IFrameShim extends NodeShim {}
  g.document = doc
  g.window = globalThis
  g.Node = NodeShim
  g.Element = NodeShim
  g.HTMLElement = NodeShim
  g.HTMLIFrameElement = IFrameShim
  g.IS_REACT_ACT_ENVIRONMENT = true

  return {
    doc,
    restore() {
      for (const [k, v] of Object.entries(prev)) {
        if (v === undefined) Reflect.deleteProperty(g, k)
        else g[k] = v
      }
    },
  }
}

describe('SimiliartySearchItem', () => {
  beforeEach(() => {
    ;(useApp as jest.Mock).mockReturnValue({})
  })

  it('renders basename, muted parent folder path, and full-path tooltip for nested files while omitting folder path for root files', () => {
    const nestedHtml = renderToStaticMarkup(
      <SimiliartySearchItem
        chunk={{
          id: 1,
          path: 'projects/alpha/README.md',
          mtime: 1000,
          content: 'alpha content',
          model: 'text-embedding-3-small',
          dimension: 1536,
          metadata: { startLine: 12, endLine: 48 },
          similarity: 0.892,
        }}
      />,
    )

    expect(nestedHtml).toContain('title="projects/alpha/README.md"')
    expect(nestedHtml).toContain(
      '<span class="smtcmp-similarity-search-item__filename">README.md</span><span class="smtcmp-similarity-search-item__folder">projects/alpha</span>',
    )
    expect(nestedHtml).toContain('12 - 48')
    expect(nestedHtml).toContain('smtcmp-similarity-search-item__toggle')
    expect(nestedHtml).toContain('aria-expanded="false"')
    expect(nestedHtml).not.toContain('alpha content')

    const rootHtml = renderToStaticMarkup(
      <SimiliartySearchItem
        chunk={{
          id: 2,
          path: 'README.md',
          mtime: 1000,
          content: 'root content',
          model: 'text-embedding-3-small',
          dimension: 1536,
          metadata: { startLine: 1, endLine: 10 },
          similarity: 0.75,
        }}
      />,
    )

    expect(rootHtml).toContain('title="README.md"')
    expect(rootHtml).toContain(
      '<span class="smtcmp-similarity-search-item__filename">README.md</span></span><span class="smtcmp-similarity-search-item__line-numbers">1 - 10</span>',
    )
    expect(rootHtml).not.toContain('smtcmp-similarity-search-item__folder')
  })

  it('omits the excerpt toggle when chunk content is empty or whitespace-only', () => {
    const emptyHtml = renderToStaticMarkup(
      <SimiliartySearchItem
        chunk={{
          id: 3,
          path: 'notes/legacy.md',
          mtime: 1000,
          content: '   \n\t  ',
          model: 'text-embedding-3-small',
          dimension: 1536,
          metadata: { startLine: 1, endLine: 5 },
          similarity: 0.712,
        }}
      />,
    )

    expect(emptyHtml).not.toContain('smtcmp-similarity-search-item__toggle')
    expect(emptyHtml).not.toContain('smtcmp-similarity-search-item__excerpt')
  })

  it('toggles inline excerpt visibility without nesting buttons', () => {
    const env = installDomGlobals()
    const container = env.doc.createElement('div')
    env.doc.body.appendChild(container)
    const root = createRoot(container as unknown as Element)

    try {
      act(() => {
        root.render(
          <SimiliartySearchItem
            chunk={{
              id: 4,
              path: 'notes/rag.md',
              mtime: 1000,
              content: 'Matched excerpt line 1\nMatched excerpt line 2',
              model: 'text-embedding-3-small',
              dimension: 1536,
              metadata: { startLine: 20, endLine: 35 },
              similarity: 0.915,
            }}
          />,
        )
      })

      const buttons = container.findAll((node) => node.tagName === 'BUTTON')
      expect(buttons).toHaveLength(2)
      for (const button of buttons) {
        const nestedButtons = button
          .findAll((node) => node !== button && node.tagName === 'BUTTON')
          .filter(Boolean)
        expect(nestedButtons).toHaveLength(0)
      }

      const toggleButton = buttons.find((node) =>
        node.className.includes('smtcmp-similarity-search-item__toggle'),
      )
      expect(toggleButton).toBeDefined()
      expect(toggleButton?.getAttribute('aria-expanded')).toBe('false')
      expect(
        container.findAll((node) =>
          node.className.includes('smtcmp-similarity-search-item__excerpt'),
        ),
      ).toHaveLength(0)

      act(() => {
        if (toggleButton) invokeReactOnClick(toggleButton)
      })

      expect(toggleButton?.getAttribute('aria-expanded')).toBe('true')
      const excerptPanels = container.findAll((node) =>
        node.className.includes('smtcmp-similarity-search-item__excerpt'),
      )
      expect(excerptPanels).toHaveLength(1)
      expect(excerptPanels[0].textContent).toBe(
        'Matched excerpt line 1\nMatched excerpt line 2',
      )
      expect(excerptPanels[0].getAttribute('id')).toBe(
        toggleButton?.getAttribute('aria-controls'),
      )

      act(() => {
        if (toggleButton) invokeReactOnClick(toggleButton)
      })

      expect(toggleButton?.getAttribute('aria-expanded')).toBe('false')
      expect(
        container.findAll((node) =>
          node.className.includes('smtcmp-similarity-search-item__excerpt'),
        ),
      ).toHaveLength(0)
    } finally {
      act(() => {
        root.unmount()
      })
      env.restore()
    }
  })
})

describe('SimilaritySearchResults zero-result feedback', () => {
  beforeEach(() => {
    ;(useApp as jest.Mock).mockReturnValue({})
  })

  it('displays a concise inline explanation inside the disclosure when zero snippets match or embedding fails', () => {
    const env = installDomGlobals()
    const container = env.doc.createElement('div')
    env.doc.body.appendChild(container)
    const root = createRoot(container as unknown as Element)

    try {
      act(() => {
        root.render(
          <SimilaritySearchResults
            similaritySearchResults={[]}
            emptyReason="Embedding failed while retrieving snippets from the mentioned files: Provider error"
          />,
        )
      })

      const trigger = container.findAll((node) =>
        node.className.includes('smtcmp-similarity-search-results__trigger'),
      )[0]
      expect(trigger).toBeDefined()
      expect(trigger.textContent).toContain('Show Referenced Documents (0)')

      // Collapsed by default: inline note is hidden until expanded
      expect(
        container.findAll((node) =>
          node.className.includes('smtcmp-similarity-search-results__empty'),
        ),
      ).toHaveLength(0)

      act(() => {
        invokeReactOnClick(trigger)
      })

      const emptyNodes = container.findAll((node) =>
        node.className.includes('smtcmp-similarity-search-results__empty'),
      )
      expect(emptyNodes).toHaveLength(1)
      expect(emptyNodes[0].textContent).toBe(
        'Embedding failed while retrieving snippets from the mentioned files: Provider error',
      )

      // Falls back to default threshold message when emptyReason is omitted
      act(() => {
        root.render(<SimilaritySearchResults similaritySearchResults={[]} />)
      })

      const defaultEmptyNodes = container.findAll((node) =>
        node.className.includes('smtcmp-similarity-search-results__empty'),
      )
      expect(defaultEmptyNodes).toHaveLength(1)
      expect(defaultEmptyNodes[0].textContent).toContain(
        'minimum similarity threshold',
      )

      // Shows explicit one-time opt-in button when excludedCount > 0 in empty state
      const onSearchExcludedOnce = jest.fn()
      act(() => {
        root.render(
          <SimilaritySearchResults
            similaritySearchResults={[]}
            emptyReason="1 mentioned note is excluded by RAG include/exclude patterns."
            excludedCount={1}
            onSearchExcludedOnce={onSearchExcludedOnce}
          />,
        )
      })

      const emptyActionButtons = container.findAll((node) =>
        node.className.includes(
          'smtcmp-similarity-search-results__excluded-action',
        ),
      )
      expect(emptyActionButtons).toHaveLength(1)
      expect(emptyActionButtons[0].textContent).toBe('Search excluded once')

      act(() => {
        invokeReactOnClick(emptyActionButtons[0])
      })
      expect(onSearchExcludedOnce).toHaveBeenCalledTimes(1)

      // Shows skipped-notes footer + opt-in button when some results matched and others were excluded
      act(() => {
        root.render(
          <SimilaritySearchResults
            similaritySearchResults={[
              {
                id: 7,
                path: 'Projects/roadmap.md',
                mtime: 100,
                content: 'Roadmap content',
                model: 'openai/text-embedding-3-small',
                dimension: 3,
                metadata: { startLine: 1, endLine: 5 },
                similarity: 0.88,
              },
            ]}
            excludedCount={2}
            onSearchExcludedOnce={onSearchExcludedOnce}
          />,
        )
      })

      const excludedNotes = container.findAll((node) =>
        node.className.includes(
          'smtcmp-similarity-search-results__excluded-note',
        ),
      )
      expect(excludedNotes).toHaveLength(1)
      expect(excludedNotes[0].textContent).toContain(
        '2 excluded notes skipped by RAG patterns.',
      )

      const nonEmptyActionButtons = container.findAll((node) =>
        node.className.includes(
          'smtcmp-similarity-search-results__excluded-action',
        ),
      )
      expect(nonEmptyActionButtons).toHaveLength(1)
      act(() => {
        invokeReactOnClick(nonEmptyActionButtons[0])
      })
      expect(onSearchExcludedOnce).toHaveBeenCalledTimes(2)
    } finally {
      act(() => {
        root.unmount()
      })
      env.restore()
    }
  })
})
