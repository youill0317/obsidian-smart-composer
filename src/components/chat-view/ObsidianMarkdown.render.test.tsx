import { MarkdownRenderer } from 'obsidian'
import { act } from 'react'
import { createRoot } from 'react-dom/client'

import { ObsidianMarkdown } from './ObsidianMarkdown'

const mockOpenLinkText = jest.fn()
const mockTrigger = jest.fn()

jest.mock('../../contexts/app-context', () => ({
  useApp: () => ({
    workspace: {
      getActiveFile: () => ({ path: 'notes/active.md' }),
      openLinkText: mockOpenLinkText,
      trigger: mockTrigger,
    },
  }),
}))

jest.mock('../../contexts/chat-view-context', () => ({
  useChatView: () => ({}),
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
  _innerHTML = ''
  innerHTMLWrites: string[] = []
  replaceChildrenCalls = 0
  _listeners: Record<string, ((...args: unknown[]) => void)[]> = {}
  _text = ''

  constructor(nodeType: number, nodeName: string) {
    this.nodeType = nodeType
    this.nodeName = nodeName
  }

  get innerHTML() {
    return this._innerHTML
  }

  set innerHTML(value: string) {
    this.innerHTMLWrites.push(value)
    this._innerHTML = value
    if (value === '') {
      this.childNodes = []
      this._text = ''
    }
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

  replaceChildren(...nodes: NodeShim[]) {
    this.replaceChildrenCalls += 1
    for (const existing of [...this.childNodes]) {
      existing.parentNode = null
    }
    this.childNodes = []
    this._text = ''
    for (const node of nodes) {
      this.appendChild(node)
    }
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

  addEventListener(type: string, fn: (...args: unknown[]) => void) {
    ;(this._listeners[type] ||= []).push(fn)
  }

  removeEventListener(type: string, fn: (...args: unknown[]) => void) {
    if (!this._listeners[type]) return
    this._listeners[type] = this._listeners[type].filter((f) => f !== fn)
  }

  querySelectorAll(selector: string): NodeShim[] {
    const results: NodeShim[] = []
    const walk = (node: NodeShim) => {
      for (const child of node.childNodes) {
        if (
          selector === 'a.internal-link' &&
          child.tagName === 'A' &&
          child.className.split(/\s+/).includes('internal-link')
        ) {
          results.push(child)
        }
        walk(child)
      }
    }
    walk(this)
    return results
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

type Deferred = {
  promise: Promise<void>
  resolve: () => void
  reject: (error: unknown) => void
}

function createDeferred(): Deferred {
  let resolve!: () => void
  let reject!: (error: unknown) => void
  const promise = new Promise<void>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function appendRenderedParagraph(el: HTMLElement, text: string) {
  const doc = el.ownerDocument
  const p = doc.createElement('p')
  p.textContent = text
  el.appendChild(p)
}

describe('ObsidianMarkdown offscreen swap and async cancellation', () => {
  let renderSpy: jest.SpyInstance

  beforeEach(() => {
    mockOpenLinkText.mockClear()
    mockTrigger.mockClear()
    renderSpy = jest.spyOn(MarkdownRenderer, 'render')
  })

  afterEach(() => {
    renderSpy.mockRestore()
  })

  it('never wipes containerRef.current.innerHTML up front and swaps offscreen nodes atomically with links wired', async () => {
    const doc = installDomShim()
    const host = doc.createElement('div')
    doc.body.appendChild(host)
    const root = createRoot(host as unknown as HTMLElement)

    const secondDeferred = createDeferred()
    let callCount = 0

    renderSpy.mockImplementation(
      async (_app, markdown: string, el: HTMLElement) => {
        callCount += 1
        if (callCount === 1) {
          appendRenderedParagraph(el, markdown)
          const link = el.ownerDocument.createElement('a')
          link.className = 'internal-link'
          link.setAttribute('href', 'TargetNote')
          link.textContent = 'TargetNote'
          el.appendChild(link)
          return
        }
        await secondDeferred.promise
        appendRenderedParagraph(el, markdown)
      },
    )

    await act(async () => {
      root.render(<ObsidianMarkdown content="First pass" />)
    })

    const markdownContainer = host.childNodes[0]
    expect(markdownContainer.innerHTMLWrites).toEqual([])
    expect(markdownContainer.replaceChildrenCalls).toBe(1)
    expect(markdownContainer.textContent).toContain('First pass')

    // Verify rendered target passed to MarkdownRenderer.render was a detached offscreen div
    const firstRenderTarget = renderSpy.mock.calls[0][2] as NodeShim
    expect(firstRenderTarget).not.toBe(markdownContainer)
    expect(firstRenderTarget.parentNode).toBeNull()

    // Verify setupMarkdownLinks wired click handler on offscreen element before swap
    const links = markdownContainer.querySelectorAll('a.internal-link')
    expect(links).toHaveLength(1)
    const clickHandler = links[0]._listeners.click?.[0]
    expect(clickHandler).toBeDefined()
    const preventDefault = jest.fn()
    clickHandler?.({ preventDefault })
    expect(preventDefault).toHaveBeenCalledTimes(1)
    expect(mockOpenLinkText).toHaveBeenCalledWith(
      'TargetNote',
      'notes/active.md',
      false,
    )

    // Start second render: while it is still pending, previous content MUST stay visible (zero blank flicker)
    await act(async () => {
      root.render(<ObsidianMarkdown content="Second pass" />)
    })

    expect(markdownContainer.innerHTMLWrites).toEqual([])
    expect(markdownContainer.textContent).toContain('First pass')
    expect(markdownContainer.replaceChildrenCalls).toBe(1)

    // Resolve second render: live DOM atomically swaps to second pass
    await act(async () => {
      secondDeferred.resolve()
      await secondDeferred.promise
    })

    expect(markdownContainer.innerHTMLWrites).toEqual([])
    expect(markdownContainer.replaceChildrenCalls).toBe(2)
    expect(markdownContainer.childNodes).toHaveLength(1)
    expect(markdownContainer.textContent).toBe('Second pass')

    act(() => {
      root.unmount()
    })
  })

  it('serializes in-flight renders, coalesces intermediate updates, and commits completed renders progressively', async () => {
    const doc = installDomShim()
    const host = doc.createElement('div')
    doc.body.appendChild(host)
    const root = createRoot(host as unknown as HTMLElement)

    let inFlight = 0
    let maxInFlight = 0
    const deferreds: { markdown: string; deferred: Deferred }[] = []

    renderSpy.mockImplementation(
      async (_app, markdown: string, el: HTMLElement) => {
        inFlight += 1
        maxInFlight = Math.max(maxInFlight, inFlight)
        const deferred = createDeferred()
        deferreds.push({ markdown, deferred })
        try {
          await deferred.promise
          appendRenderedParagraph(el, markdown)
        } finally {
          inFlight -= 1
        }
      },
    )

    // Render 1 starts
    await act(async () => {
      root.render(<ObsidianMarkdown content="chunk-1" />)
    })

    const markdownContainer = host.childNodes[0]
    expect(deferreds).toHaveLength(1)
    expect(deferreds[0].markdown).toBe('chunk-1')

    // Chunks 2, 3, 4 arrive while chunk-1 is still in flight
    await act(async () => {
      root.render(<ObsidianMarkdown content="chunk-2" />)
    })
    await act(async () => {
      root.render(<ObsidianMarkdown content="chunk-3" />)
    })
    await act(async () => {
      root.render(<ObsidianMarkdown content="chunk-4" />)
    })

    // Still at most 1 render in flight; chunk-2 and chunk-3 are coalesced into chunk-4
    expect(maxInFlight).toBe(1)
    expect(renderSpy).toHaveBeenCalledTimes(1)

    // Resolve chunk-1: its completed DOM commits progressively and chunk-4 starts immediately
    await act(async () => {
      deferreds[0].deferred.resolve()
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(markdownContainer.replaceChildrenCalls).toBe(1)
    expect(markdownContainer.childNodes).toHaveLength(1)
    expect(markdownContainer.textContent).toBe('chunk-1')
    expect(renderSpy).toHaveBeenCalledTimes(2)
    expect(deferreds[1].markdown).toBe('chunk-4')

    // Resolve latest chunk-4: atomically swapped with no duplicate nodes
    await act(async () => {
      deferreds[1].deferred.resolve()
      await deferreds[1].deferred.promise
    })

    expect(maxInFlight).toBe(1)
    expect(markdownContainer.replaceChildrenCalls).toBe(2)
    expect(markdownContainer.childNodes).toHaveLength(1)
    expect(markdownContainer.textContent).toBe('chunk-4')

    act(() => {
      root.unmount()
    })
  })

  it('keeps updating visible DOM during a sustained stream when newer tokens arrive before every render finishes', async () => {
    const doc = installDomShim()
    const host = doc.createElement('div')
    doc.body.appendChild(host)
    const root = createRoot(host as unknown as HTMLElement)

    const deferreds: { markdown: string; deferred: Deferred }[] = []
    renderSpy.mockImplementation(
      async (_app, markdown: string, el: HTMLElement) => {
        const deferred = createDeferred()
        deferreds.push({ markdown, deferred })
        await deferred.promise
        appendRenderedParagraph(el, markdown)
      },
    )

    await act(async () => {
      root.render(<ObsidianMarkdown content="step-1" />)
    })
    const markdownContainer = host.childNodes[0]

    // Newer tokens arrive while step-1 is still rendering
    await act(async () => {
      root.render(<ObsidianMarkdown content="step-2" />)
    })
    await act(async () => {
      root.render(<ObsidianMarkdown content="step-3" />)
    })

    // step-1 finishes -> visible DOM updates to step-1 instead of staying blank
    await act(async () => {
      deferreds[0].deferred.resolve()
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(markdownContainer.textContent).toBe('step-1')
    expect(deferreds).toHaveLength(2)
    expect(deferreds[1].markdown).toBe('step-3')

    // More tokens arrive while step-3 is rendering
    await act(async () => {
      root.render(<ObsidianMarkdown content="step-4" />)
    })
    await act(async () => {
      root.render(<ObsidianMarkdown content="step-5" />)
    })

    // step-3 finishes -> visible DOM advances to step-3 instead of staying stale on step-1
    await act(async () => {
      deferreds[1].deferred.resolve()
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(markdownContainer.textContent).toBe('step-3')
    expect(deferreds).toHaveLength(3)
    expect(deferreds[2].markdown).toBe('step-5')

    // Final step-5 finishes -> visible DOM matches final content
    await act(async () => {
      deferreds[2].deferred.resolve()
      await deferreds[2].deferred.promise
    })
    expect(markdownContainer.textContent).toBe('step-5')
    expect(markdownContainer.childNodes).toHaveLength(1)
    expect(markdownContainer.innerHTMLWrites).toEqual([])

    act(() => {
      root.unmount()
    })
  })

  it('discards offscreen DOM if component unmounts while MarkdownRenderer.render is in flight', async () => {
    const doc = installDomShim()
    const host = doc.createElement('div')
    doc.body.appendChild(host)
    const root = createRoot(host as unknown as HTMLElement)

    const pending = createDeferred()
    renderSpy.mockImplementation(
      async (_app, markdown: string, el: HTMLElement) => {
        await pending.promise
        appendRenderedParagraph(el, markdown)
      },
    )

    await act(async () => {
      root.render(<ObsidianMarkdown content="unmounting content" />)
    })

    const markdownContainer = host.childNodes[0]

    act(() => {
      root.unmount()
    })

    await act(async () => {
      pending.resolve()
      await pending.promise
    })

    expect(markdownContainer.replaceChildrenCalls).toBe(0)
    expect(markdownContainer.childNodes).toHaveLength(0)
  })

  it('recovers from a rejected render and still swaps the queued latest content', async () => {
    const consoleErrorSpy = jest
      .spyOn(console, 'error')
      .mockImplementation(() => {})
    const doc = installDomShim()
    const host = doc.createElement('div')
    doc.body.appendChild(host)
    const root = createRoot(host as unknown as HTMLElement)

    const firstDeferred = createDeferred()
    let call = 0
    renderSpy.mockImplementation(
      async (_app, markdown: string, el: HTMLElement) => {
        call += 1
        if (call === 1) {
          await firstDeferred.promise
          return
        }
        appendRenderedParagraph(el, markdown)
      },
    )

    await act(async () => {
      root.render(<ObsidianMarkdown content="broken chunk" />)
    })

    const markdownContainer = host.childNodes[0]

    await act(async () => {
      root.render(<ObsidianMarkdown content="recovered chunk" />)
    })

    await act(async () => {
      firstDeferred.reject(new Error('render failed'))
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(renderSpy).toHaveBeenCalledTimes(2)
    expect(markdownContainer.replaceChildrenCalls).toBe(1)
    expect(markdownContainer.textContent).toBe('recovered chunk')

    consoleErrorSpy.mockRestore()
    act(() => {
      root.unmount()
    })
  })
})
