import { act, useRef } from 'react'
import { createRoot } from 'react-dom/client'

import {
  SCROLL_AWAY_FROM_BOTTOM_THRESHOLD,
  useAutoScroll,
} from './useAutoScroll'

class ScrollNodeShim {
  nodeType: number
  nodeName: string
  tagName?: string
  nodeValue: string | null = null
  childNodes: ScrollNodeShim[] = []
  parentNode: ScrollNodeShim | null = null
  ownerDocument: ScrollDocumentShim | null = null
  style: Record<string, string> = {}
  attributes = new Map<string, string>()
  className = ''
  _scrollTop = 0
  scrollTopWrites = 0
  scrollHeight = 0
  clientHeight = 0
  _listeners: Record<string, ((event: unknown) => void)[]> = {}

  constructor(nodeType: number, nodeName: string) {
    this.nodeType = nodeType
    this.nodeName = nodeName
  }

  get scrollTop(): number {
    return this._scrollTop
  }

  set scrollTop(value: number) {
    const maxScrollTop = Math.max(0, this.scrollHeight - this.clientHeight)
    this._scrollTop = Math.max(0, Math.min(value, maxScrollTop))
    this.scrollTopWrites++
  }

  get firstChild() {
    return this.childNodes[0] ?? null
  }

  get nextSibling(): ScrollNodeShim | null {
    if (!this.parentNode) return null
    const idx = this.parentNode.childNodes.indexOf(this)
    return this.parentNode.childNodes[idx + 1] ?? null
  }

  appendChild(child: ScrollNodeShim) {
    if (child.parentNode) child.parentNode.removeChild(child)
    child.parentNode = this
    this.childNodes.push(child)
    return child
  }

  insertBefore(child: ScrollNodeShim, before: ScrollNodeShim | null) {
    if (child.parentNode) child.parentNode.removeChild(child)
    child.parentNode = this
    const idx = before ? this.childNodes.indexOf(before) : -1
    if (idx === -1) this.childNodes.push(child)
    else this.childNodes.splice(idx, 0, child)
    return child
  }

  removeChild(child: ScrollNodeShim) {
    const idx = this.childNodes.indexOf(child)
    if (idx !== -1) this.childNodes.splice(idx, 1)
    child.parentNode = null
    return child
  }

  setAttribute(k: string, v: string) {
    this.attributes.set(k, String(v))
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

  dispatch(type: string, event: Record<string, unknown> = {}) {
    for (const fn of [...(this._listeners[type] ?? [])]) {
      fn({ type, target: this, ...event })
    }
  }
}

class ScrollDocumentShim extends ScrollNodeShim {
  documentElement: ScrollNodeShim
  body: ScrollNodeShim
  activeElement: ScrollNodeShim
  defaultView: typeof globalThis

  constructor() {
    super(9, '#document')
    this.documentElement = new ScrollNodeShim(1, 'HTML')
    this.body = new ScrollNodeShim(1, 'BODY')
    this.documentElement.ownerDocument = this
    this.body.ownerDocument = this
    this.activeElement = this.body
    this.defaultView = globalThis
  }

  createElement(tag: string) {
    const el = new ScrollNodeShim(1, tag.toUpperCase())
    el.ownerDocument = this
    el.tagName = tag.toUpperCase()
    return el
  }

  createTextNode(text: string) {
    const t = new ScrollNodeShim(3, '#text')
    t.nodeValue = String(text)
    t.ownerDocument = this
    return t
  }
}

type HookResult = ReturnType<typeof useAutoScroll>

function createRafController() {
  let nextId = 1
  const callbacks = new Map<number, () => void>()
  const cancelledIds: number[] = []

  const requestAnimationFrame = jest.fn((cb: () => void) => {
    const id = nextId++
    callbacks.set(id, cb)
    return id
  })

  const cancelAnimationFrame = jest.fn((id: number) => {
    cancelledIds.push(id)
    callbacks.delete(id)
  })

  const flushFrame = () => {
    const entries = [...callbacks.entries()]
    callbacks.clear()
    for (const [, cb] of entries) {
      cb()
    }
  }

  return {
    requestAnimationFrame,
    cancelAnimationFrame,
    flushFrame,
    pendingCount: () => callbacks.size,
    pendingIds: () => [...callbacks.keys()],
    cancelledIds,
  }
}

function setupUseAutoScrollTest() {
  const doc = new ScrollDocumentShim()
  const raf = createRafController()
  const g = globalThis as Record<string, unknown>
  g.window = globalThis
  g.document = doc
  g.HTMLElement = ScrollNodeShim
  g.Element = ScrollNodeShim
  g.Node = ScrollNodeShim
  g.HTMLIFrameElement = class HTMLIFrameElement extends ScrollNodeShim {}
  g.IS_REACT_ACT_ENVIRONMENT = true
  g.requestAnimationFrame = raf.requestAnimationFrame
  g.cancelAnimationFrame = raf.cancelAnimationFrame

  const container = doc.createElement('div')
  const root = createRoot(container as unknown as Element)

  let latestHook!: HookResult
  let scrollEl: ScrollNodeShim | null = null
  let renderCount = 0

  function Harness() {
    renderCount++
    const scrollRef = useRef<HTMLDivElement>(null)
    latestHook = useAutoScroll({ scrollContainerRef: scrollRef })
    return (
      <div
        ref={(node) => {
          ;(
            scrollRef as React.MutableRefObject<HTMLDivElement | null>
          ).current = node
          scrollEl = node as unknown as ScrollNodeShim | null
        }}
      />
    )
  }

  act(() => {
    root.render(<Harness />)
  })

  if (!scrollEl) {
    throw new Error('Scroll element was not mounted')
  }

  return {
    raf,
    scrollEl: scrollEl as ScrollNodeShim,
    getHook: () => latestHook,
    getRenderCount: () => renderCount,
    resetRenderCount: () => {
      renderCount = 0
    },
    unmount: () => {
      act(() => {
        root.unmount()
      })
    },
  }
}

describe('useAutoScroll', () => {
  it('pauses auto-scroll on the first upward wheel gesture during a 10ms streaming cadence', () => {
    const { raf, scrollEl, getHook, unmount } = setupUseAutoScrollTest()

    scrollEl.clientHeight = 400
    scrollEl.scrollHeight = 1000
    act(() => {
      getHook().forceScrollToBottom()
    })
    expect(scrollEl.scrollTop).toBe(600)
    expect(getHook().isScrolledAway).toBe(false)

    // Simulate fast chunks arriving every 10ms
    let now = 1000
    const dateNowSpy = jest.spyOn(Date, 'now').mockImplementation(() => now)

    try {
      // Chunk 1 at t=1000
      scrollEl.scrollHeight = 1040
      act(() => {
        getHook().autoScrollToBottom()
        raf.flushFrame()
      })
      expect(scrollEl.scrollTop).toBe(640)

      // 10ms later, user scrolls up via mouse wheel
      now += 10
      act(() => {
        scrollEl.dispatch('wheel', { deltaY: -40 })
        scrollEl.scrollTop = 580
        scrollEl.dispatch('scroll')
      })

      expect(getHook().isScrolledAway).toBe(true)
      expect(scrollEl.scrollTop).toBe(580)

      // Subsequent chunks every 10ms must NOT snap the viewport back to the bottom
      for (let i = 0; i < 5; i++) {
        now += 10
        scrollEl.scrollHeight += 40
        act(() => {
          getHook().autoScrollToBottom()
          raf.flushFrame()
        })
      }

      expect(scrollEl.scrollTop).toBe(580)
      expect(getHook().isScrolledAway).toBe(true)
    } finally {
      dateNowSpy.mockRestore()
      unmount()
    }
  })

  it('pauses auto-scroll on upward touch gesture, keyboard navigation, and scrollbar drag', () => {
    const { raf, scrollEl, getHook, unmount } = setupUseAutoScrollTest()

    scrollEl.clientHeight = 400
    scrollEl.scrollHeight = 1200

    // 1. Touch gesture (dragging finger downward scrolls content upward)
    act(() => {
      getHook().forceScrollToBottom()
    })
    expect(scrollEl.scrollTop).toBe(800)

    act(() => {
      scrollEl.dispatch('touchstart', { touches: [{ clientY: 200 }] })
      scrollEl.dispatch('touchmove', { touches: [{ clientY: 260 }] })
      scrollEl.scrollTop = 740
      scrollEl.dispatch('scroll')
      scrollEl.dispatch('touchend')
    })

    scrollEl.scrollHeight = 1260
    act(() => {
      getHook().autoScrollToBottom()
      raf.flushFrame()
    })
    expect(scrollEl.scrollTop).toBe(740)
    expect(getHook().isScrolledAway).toBe(true)

    // 2. Keyboard navigation (PageUp)
    act(() => {
      getHook().forceScrollToBottom()
    })
    expect(scrollEl.scrollTop).toBe(860)

    act(() => {
      scrollEl.dispatch('keydown', { key: 'PageUp', shiftKey: false })
      scrollEl.scrollTop = 500
      scrollEl.dispatch('scroll')
    })

    scrollEl.scrollHeight = 1320
    act(() => {
      getHook().autoScrollToBottom()
      raf.flushFrame()
    })
    expect(scrollEl.scrollTop).toBe(500)
    expect(getHook().isScrolledAway).toBe(true)

    // 3. Scrollbar drag (scroll event with decreased scrollTop, no wheel/touch/key)
    act(() => {
      getHook().forceScrollToBottom()
    })
    expect(scrollEl.scrollTop).toBe(920)

    act(() => {
      scrollEl.scrollTop = 700
      scrollEl.dispatch('scroll')
    })

    scrollEl.scrollHeight = 1400
    act(() => {
      getHook().autoScrollToBottom()
      raf.flushFrame()
    })
    expect(scrollEl.scrollTop).toBe(700)
    expect(getHook().isScrolledAway).toBe(true)

    unmount()
  })

  it('resumes auto-scroll and clears isScrolledAway when scrolling back within threshold', () => {
    const { raf, scrollEl, getHook, unmount } = setupUseAutoScrollTest()

    scrollEl.clientHeight = 400
    scrollEl.scrollHeight = 1000
    act(() => {
      getHook().forceScrollToBottom()
    })

    // Scroll away past threshold (> 20px)
    act(() => {
      scrollEl.scrollTop = 600 - (SCROLL_AWAY_FROM_BOTTOM_THRESHOLD + 10)
      scrollEl.dispatch('scroll')
    })
    expect(getHook().isScrolledAway).toBe(true)

    // Scroll back within threshold (<= 20px from bottom)
    act(() => {
      scrollEl.scrollTop = 600 - SCROLL_AWAY_FROM_BOTTOM_THRESHOLD
      scrollEl.dispatch('scroll')
    })
    expect(getHook().isScrolledAway).toBe(false)

    // Auto-scroll is resumed for subsequent chunks
    scrollEl.scrollHeight = 1100
    act(() => {
      getHook().autoScrollToBottom()
      raf.flushFrame()
    })
    expect(scrollEl.scrollTop).toBe(700)

    unmount()
  })

  it('compares scrollTop against maxScrollTop and coalesces rapid autoScrollToBottom calls per animation frame', () => {
    const { raf, scrollEl, getHook, unmount } = setupUseAutoScrollTest()

    scrollEl.clientHeight = 400
    scrollEl.scrollHeight = 1000
    scrollEl._scrollTop = 600 // already at maxScrollTop (1000 - 400)
    scrollEl.scrollTopWrites = 0

    act(() => {
      getHook().forceScrollToBottom()
    })
    // Guard compares against Math.max(0, scrollHeight - clientHeight) === 600, so no redundant write
    expect(scrollEl.scrollTopWrites).toBe(0)

    // Emit 5 rapid chunks within a single animation frame
    scrollEl.scrollHeight = 1050
    act(() => {
      getHook().autoScrollToBottom()
      scrollEl.scrollHeight = 1100
      getHook().autoScrollToBottom()
      scrollEl.scrollHeight = 1150
      getHook().autoScrollToBottom()
      scrollEl.scrollHeight = 1200
      getHook().autoScrollToBottom()
      scrollEl.scrollHeight = 1250
      getHook().autoScrollToBottom()
    })

    // Only one rAF callback scheduled and zero writes before frame flushes
    expect(raf.pendingCount()).toBe(1)
    expect(scrollEl.scrollTopWrites).toBe(0)

    act(() => {
      raf.flushFrame()
    })
    expect(scrollEl.scrollTopWrites).toBe(1)
    expect(scrollEl.scrollTop).toBe(850)

    unmount()
  })

  it('cancels any pending animation frame on unmount', () => {
    const { raf, scrollEl, getHook, unmount } = setupUseAutoScrollTest()

    scrollEl.clientHeight = 400
    scrollEl.scrollHeight = 1000
    scrollEl._scrollTop = 200
    scrollEl.scrollTopWrites = 0

    act(() => {
      getHook().autoScrollToBottom()
    })
    expect(raf.pendingCount()).toBe(1)
    const scheduledId = raf.pendingIds()[0]

    unmount()

    expect(raf.cancelledIds).toContain(scheduledId)
    expect(raf.pendingCount()).toBe(0)
    expect(scrollEl.scrollTopWrites).toBe(0)
  })

  it('cancels a scheduled frame when the user scrolls away before it executes and resumes on forceScrollToBottom', () => {
    const { raf, scrollEl, getHook, unmount } = setupUseAutoScrollTest()

    scrollEl.clientHeight = 400
    scrollEl.scrollHeight = 1000
    act(() => {
      getHook().forceScrollToBottom()
    })
    expect(scrollEl.scrollTop).toBe(600)

    // Schedule auto-scroll, then user scrolls up before the frame fires
    scrollEl.scrollHeight = 1200
    act(() => {
      getHook().autoScrollToBottom()
    })
    expect(raf.pendingCount()).toBe(1)

    act(() => {
      scrollEl.scrollTop = 100
      scrollEl.dispatch('scroll')
    })
    scrollEl.scrollTopWrites = 0

    act(() => {
      raf.flushFrame()
    })
    expect(scrollEl.scrollTopWrites).toBe(0)
    expect(scrollEl.scrollTop).toBe(100)
    expect(getHook().isScrolledAway).toBe(true)

    // Further autoScrollToBottom calls remain paused
    act(() => {
      getHook().autoScrollToBottom()
    })
    expect(raf.pendingCount()).toBe(0)

    // forceScrollToBottom overrides pause and scrolls immediately
    act(() => {
      getHook().forceScrollToBottom()
    })
    expect(scrollEl.scrollTopWrites).toBe(1)
    expect(scrollEl.scrollTop).toBe(800)
    expect(getHook().isScrolledAway).toBe(false)

    unmount()
  })

  it('ignores queued programmatic scroll events even if scrollHeight grows before the event fires', () => {
    const { raf, scrollEl, getHook, unmount } = setupUseAutoScrollTest()

    scrollEl.clientHeight = 400
    scrollEl.scrollHeight = 1000
    act(() => {
      getHook().autoScrollToBottom()
      raf.flushFrame()
    })
    expect(scrollEl.scrollTop).toBe(600)

    // Before browser delivers the queued scroll event from scrollTop = 600,
    // another chunk grows scrollHeight by 80px.
    scrollEl.scrollHeight = 1080
    act(() => {
      scrollEl.dispatch('scroll')
    })

    // Must not falsely pause auto-scroll or mark as scrolled away
    expect(getHook().isScrolledAway).toBe(false)

    act(() => {
      getHook().autoScrollToBottom()
      raf.flushFrame()
    })
    expect(scrollEl.scrollTop).toBe(680)

    unmount()
  })

  it('only triggers React re-renders when isScrolledAway changes and resets on resetAutoScroll', () => {
    const { scrollEl, getHook, getRenderCount, resetRenderCount, unmount } =
      setupUseAutoScrollTest()

    scrollEl.clientHeight = 400
    scrollEl.scrollHeight = 1200
    act(() => {
      getHook().forceScrollToBottom()
    })
    resetRenderCount()

    // Multiple scroll events while scrolled away should trigger only one state transition
    act(() => {
      scrollEl.scrollTop = 700
      scrollEl.dispatch('scroll')
    })
    expect(getHook().isScrolledAway).toBe(true)
    expect(getRenderCount()).toBe(1)

    act(() => {
      scrollEl.scrollTop = 650
      scrollEl.dispatch('scroll')
      scrollEl.scrollTop = 600
      scrollEl.dispatch('scroll')
      scrollEl.scrollTop = 550
      scrollEl.dispatch('scroll')
    })
    expect(getHook().isScrolledAway).toBe(true)
    expect(getRenderCount()).toBe(1)

    // resetAutoScroll clears isScrolledAway back to false
    act(() => {
      getHook().resetAutoScroll()
    })
    expect(getHook().isScrolledAway).toBe(false)
    expect(getRenderCount()).toBe(2)

    // Calling resetAutoScroll again does not re-render
    act(() => {
      getHook().resetAutoScroll()
    })
    expect(getRenderCount()).toBe(2)

    unmount()
  })

  it('anchors scrollTop on upward prepend without hijacking scroll back to bottom', () => {
    const { raf, scrollEl, getHook, unmount } = setupUseAutoScrollTest()

    scrollEl.clientHeight = 400
    scrollEl.scrollHeight = 1200
    act(() => {
      getHook().forceScrollToBottom()
    })
    expect(scrollEl.scrollTop).toBe(800)

    // User scrolls up near the top of the current window
    act(() => {
      scrollEl.scrollTop = 40
      scrollEl.dispatch('scroll')
    })
    expect(getHook().isScrolledAway).toBe(true)

    // Older history prepends 600px of content above the viewport
    const prevScrollTop = scrollEl.scrollTop
    scrollEl.scrollHeight = 1800
    act(() => {
      getHook().preserveScrollPositionOnPrepend(prevScrollTop, 600)
      scrollEl.dispatch('scroll')
    })

    // Viewport remains anchored to the same message (40 + 600 = 640)
    expect(scrollEl.scrollTop).toBe(640)
    expect(getHook().isScrolledAway).toBe(true)

    // Streaming chunks arriving afterward must not hijack scroll to bottom
    scrollEl.scrollHeight = 1900
    act(() => {
      getHook().autoScrollToBottom()
      raf.flushFrame()
    })
    expect(scrollEl.scrollTop).toBe(640)
    expect(getHook().isScrolledAway).toBe(true)

    unmount()
  })

  it('cancels a scheduled auto-scroll rAF when upward prepend anchors the viewport', () => {
    const { raf, scrollEl, getHook, unmount } = setupUseAutoScrollTest()

    scrollEl.clientHeight = 400
    scrollEl.scrollHeight = 1000
    scrollEl._scrollTop = 100
    scrollEl.scrollTopWrites = 0

    // Schedule an autoScrollToBottom frame, then prepend older content before it runs
    act(() => {
      getHook().autoScrollToBottom()
    })
    expect(raf.pendingCount()).toBe(1)

    scrollEl.scrollHeight = 1500
    act(() => {
      getHook().preserveScrollPositionOnPrepend(100, 500)
      raf.flushFrame()
    })

    expect(raf.pendingCount()).toBe(0)
    expect(scrollEl.scrollTop).toBe(600)
    expect(getHook().isScrolledAway).toBe(true)

    unmount()
  })
})
