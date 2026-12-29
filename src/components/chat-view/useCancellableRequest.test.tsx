import { act } from 'react'
import { createRoot } from 'react-dom/client'

import {
  CancellableRequest,
  useCancellableRequest,
} from './useCancellableRequest'

class MinimalNodeShim {
  nodeType: number
  nodeName: string
  tagName?: string
  nodeValue: string | null = null
  childNodes: MinimalNodeShim[] = []
  parentNode: MinimalNodeShim | null = null
  ownerDocument: MinimalDocumentShim | null = null

  constructor(nodeType: number, nodeName: string) {
    this.nodeType = nodeType
    this.nodeName = nodeName
  }

  get firstChild() {
    return this.childNodes[0] ?? null
  }

  get nextSibling(): MinimalNodeShim | null {
    if (!this.parentNode) return null
    const idx = this.parentNode.childNodes.indexOf(this)
    return this.parentNode.childNodes[idx + 1] ?? null
  }

  appendChild(child: MinimalNodeShim) {
    if (child.parentNode) child.parentNode.removeChild(child)
    child.parentNode = this
    this.childNodes.push(child)
    return child
  }

  insertBefore(child: MinimalNodeShim, before: MinimalNodeShim | null) {
    if (child.parentNode) child.parentNode.removeChild(child)
    child.parentNode = this
    const idx = before ? this.childNodes.indexOf(before) : -1
    if (idx === -1) this.childNodes.push(child)
    else this.childNodes.splice(idx, 0, child)
    return child
  }

  removeChild(child: MinimalNodeShim) {
    const idx = this.childNodes.indexOf(child)
    if (idx !== -1) this.childNodes.splice(idx, 1)
    child.parentNode = null
    return child
  }

  addEventListener() {}

  removeEventListener() {}
}

class MinimalDocumentShim extends MinimalNodeShim {
  documentElement: MinimalNodeShim
  body: MinimalNodeShim
  activeElement: MinimalNodeShim
  defaultView: typeof globalThis

  constructor() {
    super(9, '#document')
    this.documentElement = new MinimalNodeShim(1, 'HTML')
    this.body = new MinimalNodeShim(1, 'BODY')
    this.documentElement.ownerDocument = this
    this.body.ownerDocument = this
    this.activeElement = this.body
    this.defaultView = globalThis
  }

  createElement(tag: string) {
    const el = new MinimalNodeShim(1, tag.toUpperCase())
    el.ownerDocument = this
    el.tagName = tag.toUpperCase()
    return el
  }

  createTextNode(text: string) {
    const t = new MinimalNodeShim(3, '#text')
    t.nodeValue = String(text)
    t.ownerDocument = this
    return t
  }
}

function setupHook() {
  const doc = new MinimalDocumentShim()
  const g = globalThis as Record<string, unknown>
  g.window = globalThis
  g.document = doc
  g.HTMLElement = MinimalNodeShim
  g.Element = MinimalNodeShim
  g.Node = MinimalNodeShim
  g.HTMLIFrameElement = class HTMLIFrameElement extends MinimalNodeShim {}
  g.IS_REACT_ACT_ENVIRONMENT = true

  const container = doc.createElement('div')
  const root = createRoot(container as unknown as Element)

  let latest!: CancellableRequest

  function Harness({ tick: _tick }: { tick: number }) {
    latest = useCancellableRequest()
    return null
  }

  act(() => {
    root.render(<Harness tick={0} />)
  })

  return {
    getCurrent: () => latest,
    rerender: (tick: number) => {
      act(() => {
        root.render(<Harness tick={tick} />)
      })
    },
    unmount: () => {
      act(() => {
        root.unmount()
      })
    },
  }
}

describe('useCancellableRequest', () => {
  it('tracks active state through start and finish', () => {
    const { getCurrent, unmount } = setupHook()
    const request = getCurrent()

    expect(request.isActive()).toBe(false)

    const run = request.start()
    expect(request.isActive()).toBe(true)
    expect(run.signal.aborted).toBe(false)
    expect(run.isCurrent()).toBe(true)

    expect(run.finish()).toBe(true)
    expect(request.isActive()).toBe(false)
    expect(run.isCurrent()).toBe(false)
    expect(run.finish()).toBe(false)

    unmount()
  })

  it('aborts the active signal and prevents stale finally cleanup on cancel', () => {
    const { getCurrent, unmount } = setupHook()
    const request = getCurrent()

    const run = request.start()
    expect(request.isActive()).toBe(true)

    request.cancel()
    expect(run.signal.aborted).toBe(true)
    expect(run.isCurrent()).toBe(false)
    expect(request.isActive()).toBe(false)
    expect(run.finish()).toBe(false)

    // Calling cancel when idle is a safe no-op.
    request.cancel()
    expect(request.isActive()).toBe(false)

    unmount()
  })

  it('aborts the previous run when superseded and ignores stale finish calls', () => {
    const { getCurrent, unmount } = setupHook()
    const request = getCurrent()

    const first = request.start()
    expect(first.isCurrent()).toBe(true)
    expect(request.isActive()).toBe(true)

    const second = request.start()
    expect(first.signal.aborted).toBe(true)
    expect(first.isCurrent()).toBe(false)
    expect(second.signal.aborted).toBe(false)
    expect(second.isCurrent()).toBe(true)
    expect(request.isActive()).toBe(true)

    // Stale finally from the first run must not clear the second run.
    expect(first.finish()).toBe(false)
    expect(second.isCurrent()).toBe(true)
    expect(request.isActive()).toBe(true)

    // Finishing the active second run clears the slot.
    expect(second.finish()).toBe(true)
    expect(second.isCurrent()).toBe(false)
    expect(request.isActive()).toBe(false)

    unmount()
  })

  it('keeps returned handle and callbacks referentially stable across re-renders', () => {
    const { getCurrent, rerender, unmount } = setupHook()
    const initial = getCurrent()

    rerender(1)
    const afterRerender = getCurrent()

    expect(afterRerender).toBe(initial)
    expect(afterRerender.start).toBe(initial.start)
    expect(afterRerender.cancel).toBe(initial.cancel)
    expect(afterRerender.isActive).toBe(initial.isActive)

    unmount()
  })
})
