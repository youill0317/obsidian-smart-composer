import { act, useRef } from 'react'
import { createRoot } from 'react-dom/client'

import { useAutoScroll } from './useAutoScroll'

class NodeShim {
  nodeType: number
  nodeName: string
  tagName?: string
  nodeValue: string | null = null
  childNodes: NodeShim[] = []
  parentNode: NodeShim | null = null
  ownerDocument: DocumentShim | null = null
  _listeners: Record<string, ((...args: unknown[]) => void)[]> = {}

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

  addEventListener(type: string, fn: (...args: unknown[]) => void) {
    ;(this._listeners[type] ||= []).push(fn)
  }

  removeEventListener(type: string, fn: (...args: unknown[]) => void) {
    if (!this._listeners[type]) return
    this._listeners[type] = this._listeners[type].filter((f) => f !== fn)
  }

  dispatchEvent(type: string) {
    for (const fn of this._listeners[type] ?? []) {
      fn()
    }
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

function createScrollContainer(initial: {
  scrollHeight: number
  scrollTop: number
  clientHeight: number
}) {
  const listeners: Record<string, ((...args: unknown[]) => void)[]> = {}
  let scrollHeightValue = initial.scrollHeight
  let scrollTopValue = initial.scrollTop
  let scrollHeightReads = 0
  let scrollTopWrites = 0

  const container = {
    clientHeight: initial.clientHeight,
    get scrollHeight() {
      scrollHeightReads += 1
      return scrollHeightValue
    },
    set scrollHeight(value: number) {
      scrollHeightValue = value
    },
    get scrollTop() {
      return scrollTopValue
    },
    set scrollTop(value: number) {
      scrollTopWrites += 1
      scrollTopValue = value
      for (const fn of listeners.scroll ?? []) {
        fn()
      }
    },
    addEventListener(type: string, fn: (...args: unknown[]) => void) {
      ;(listeners[type] ||= []).push(fn)
    },
    removeEventListener(type: string, fn: (...args: unknown[]) => void) {
      if (!listeners[type]) return
      listeners[type] = listeners[type].filter((f) => f !== fn)
    },
    dispatchScroll() {
      for (const fn of listeners.scroll ?? []) {
        fn()
      }
    },
    getMetrics() {
      return {
        scrollHeightReads,
        scrollTopWrites,
        scrollTop: scrollTopValue,
      }
    },
    resetMetrics() {
      scrollHeightReads = 0
      scrollTopWrites = 0
    },
  }

  return container
}

describe('useAutoScroll', () => {
  const g = globalThis as Record<string, unknown>
  const originalRaf = globalThis.requestAnimationFrame
  const originalCancelRaf = globalThis.cancelAnimationFrame
  let nextFrameId = 1
  let pendingFrames: Map<number, FrameRequestCallback>
  let cancelledFrameIds: number[]

  beforeEach(() => {
    const doc = new DocumentShim()
    g.window = globalThis
    g.document = doc
    g.HTMLElement = NodeShim
    g.Element = NodeShim
    g.Node = NodeShim
    g.HTMLIFrameElement = class HTMLIFrameElement extends NodeShim {}
    g.IS_REACT_ACT_ENVIRONMENT = true

    nextFrameId = 1
    pendingFrames = new Map()
    cancelledFrameIds = []
    g.requestAnimationFrame = jest.fn((cb: FrameRequestCallback) => {
      const id = nextFrameId++
      pendingFrames.set(id, cb)
      return id
    })
    g.cancelAnimationFrame = jest.fn((id: number) => {
      cancelledFrameIds.push(id)
      pendingFrames.delete(id)
    })
  })

  afterEach(() => {
    g.requestAnimationFrame = originalRaf
    g.cancelAnimationFrame = originalCancelRaf
    jest.restoreAllMocks()
  })

  function flushFrames() {
    const entries = Array.from(pendingFrames.entries())
    pendingFrames.clear()
    for (const [, cb] of entries) {
      cb(16)
    }
  }

  function mountHook(
    scrollContainer: ReturnType<typeof createScrollContainer>,
  ) {
    const doc = g.document as DocumentShim
    const host = doc.createElement('div')
    const root = createRoot(host as unknown as Element)
    let hookResult: ReturnType<typeof useAutoScroll> | null = null

    function TestHarness() {
      const ref = useRef<HTMLElement>(scrollContainer as unknown as HTMLElement)
      hookResult = useAutoScroll({ scrollContainerRef: ref })
      return null
    }

    act(() => {
      root.render(<TestHarness />)
    })

    if (!hookResult) {
      throw new Error('useAutoScroll did not initialize')
    }

    return {
      result: hookResult as ReturnType<typeof useAutoScroll>,
      unmount: () => {
        act(() => {
          root.unmount()
        })
      },
    }
  }

  it('coalesces repeated autoScrollToBottom calls within one frame to one scrollHeight read and one scrollTop write', () => {
    const container = createScrollContainer({
      scrollHeight: 1200,
      scrollTop: 500,
      clientHeight: 400,
    })
    const { result, unmount } = mountHook(container)

    for (let i = 0; i < 25; i++) {
      result.autoScrollToBottom()
    }

    expect(pendingFrames.size).toBe(1)
    expect(container.getMetrics()).toEqual({
      scrollHeightReads: 0,
      scrollTopWrites: 0,
      scrollTop: 500,
    })

    flushFrames()

    expect(pendingFrames.size).toBe(0)
    expect(container.getMetrics()).toEqual({
      scrollHeightReads: 1,
      scrollTopWrites: 1,
      scrollTop: 1200,
    })

    // A subsequent frame after new content arrives schedules cleanly again
    container.scrollHeight = 1600
    container.resetMetrics()
    result.autoScrollToBottom()
    result.autoScrollToBottom()
    expect(pendingFrames.size).toBe(1)
    flushFrames()

    expect(container.getMetrics()).toEqual({
      scrollHeightReads: 1,
      scrollTopWrites: 1,
      scrollTop: 1600,
    })

    unmount()
  })

  it('cancels any pending animation frame on unmount', () => {
    const container = createScrollContainer({
      scrollHeight: 1000,
      scrollTop: 200,
      clientHeight: 400,
    })
    const { result, unmount } = mountHook(container)

    result.autoScrollToBottom()
    expect(pendingFrames.size).toBe(1)
    const scheduledId = Array.from(pendingFrames.keys())[0]

    unmount()

    expect(cancelledFrameIds).toContain(scheduledId)
    expect(pendingFrames.size).toBe(0)
    expect(container.getMetrics().scrollTopWrites).toBe(0)
  })

  it('respects user scroll-away before a scheduled frame executes and resumes on forceScrollToBottom', () => {
    let now = 1000
    jest.spyOn(Date, 'now').mockImplementation(() => now)

    const container = createScrollContainer({
      scrollHeight: 1000,
      scrollTop: 600,
      clientHeight: 400,
    })
    const { result, unmount } = mountHook(container)

    // Schedule auto-scroll, then user scrolls up before the frame fires
    container.scrollHeight = 1200
    result.autoScrollToBottom()
    expect(pendingFrames.size).toBe(1)

    now = 2000
    container.scrollTop = 100
    container.resetMetrics()

    flushFrames()
    // Should not yank the user back to bottom
    expect(container.getMetrics()).toEqual({
      scrollHeightReads: 0,
      scrollTopWrites: 0,
      scrollTop: 100,
    })

    // Further autoScrollToBottom calls remain paused
    result.autoScrollToBottom()
    expect(pendingFrames.size).toBe(0)

    // forceScrollToBottom overrides pause and scrolls immediately
    result.forceScrollToBottom()
    expect(container.getMetrics()).toEqual({
      scrollHeightReads: 1,
      scrollTopWrites: 1,
      scrollTop: 1200,
    })

    unmount()
  })
})
