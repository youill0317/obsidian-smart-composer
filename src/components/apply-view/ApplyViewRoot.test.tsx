import { Notice, TFile, getIcon } from 'obsidian'
import { act, createRef } from 'react'
import { createRoot } from 'react-dom/client'

import { ApplyViewState } from '../../ApplyView'
import * as diffModule from '../../utils/chat/diff'

import ApplyViewRoot, {
  ApplyViewActions,
  DEFERRED_DIFF_LINE_THRESHOLD,
} from './ApplyViewRoot'

// Minimal DOM shim so React 18 createRoot can run in Jest's node environment.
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
  scrollTop = 0
  scrollHeight = 0
  clientHeight = 0
  rectTop = 0
  classList = {
    contains: (cls: string) => this.className.split(/\s+/).includes(cls),
  }
  scrollIntoView = jest.fn()
  _listeners: Record<string, ((...args: unknown[]) => void)[]> = {}
  _listenerOptions: Record<
    string,
    (AddEventListenerOptions | boolean | undefined)[]
  > = {}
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

  getBoundingClientRect() {
    return {
      top: this.rectTop,
      bottom: this.rectTop + 40,
      left: 0,
      right: 400,
      width: 400,
      height: 40,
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
    if (k === 'class') {
      this.className = String(v)
    }
    this.attributes.set(k, String(v))
  }

  setAttributeNS(_ns: string | null, k: string, v: string) {
    this.attributes.set(k, String(v))
  }

  getAttribute(k: string) {
    return this.attributes.get(k) ?? null
  }

  removeAttribute(k: string) {
    this.attributes.delete(k)
  }

  addEventListener(
    type: string,
    fn: (...args: unknown[]) => void,
    options?: AddEventListenerOptions | boolean,
  ) {
    ;(this._listeners[type] ||= []).push(fn)
    ;(this._listenerOptions[type] ||= []).push(options)
  }

  removeEventListener(type: string, fn: (...args: unknown[]) => void) {
    if (!this._listeners[type]) return
    this._listeners[type] = this._listeners[type].filter((f) => f !== fn)
  }

  dispatchListeners(type: string) {
    for (const fn of [...(this._listeners[type] ?? [])]) {
      fn()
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

function findNodes(
  root: NodeShim,
  predicate: (node: NodeShim) => boolean,
): NodeShim[] {
  const results: NodeShim[] = []
  const stack: NodeShim[] = [root]
  while (stack.length > 0) {
    const node = stack.shift()
    if (!node) continue
    if (predicate(node)) {
      results.push(node)
    }
    stack.push(...node.childNodes)
  }
  return results
}

function getReactProps(node: NodeShim): Record<string, unknown> {
  const key = Object.keys(node).find((k) => k.startsWith('__reactProps$'))
  if (!key) {
    throw new Error(`No __reactProps$ found on <${node.nodeName}>`)
  }
  return (node as unknown as Record<string, Record<string, unknown>>)[key]
}

function clickNode(node: NodeShim) {
  const props = getReactProps(node)
  if (props.disabled) {
    throw new Error(`Cannot click disabled button: ${node.textContent}`)
  }
  const onClick = props.onClick as (() => void | Promise<void>) | undefined
  if (!onClick) {
    throw new Error(`No onClick handler found on <${node.nodeName}>`)
  }
  return onClick()
}

type VaultEventHandler = (...args: unknown[]) => void

let vaultListeners: Record<string, VaultEventHandler[]> = {}
let vaultFiles: Record<string, TFile> = {}
let fileContents: Record<string, string> = {}

const mockApp = {
  workspace: {
    getLeavesOfType: jest.fn(() => []),
  },
  vault: {
    getAbstractFileByPath: jest.fn((path: string) => vaultFiles[path] ?? null),
    cachedRead: jest.fn(async (file: TFile) => fileContents[file.path] ?? ''),
    modify: jest.fn(async (file: TFile, content: string) => {
      fileContents[file.path] = content
    }),
    on: jest.fn((event: string, handler: VaultEventHandler) => {
      ;(vaultListeners[event] ||= []).push(handler)
      return { event, handler }
    }),
    offref: jest.fn(
      (ref: { event: string; handler: VaultEventHandler } | undefined) => {
        if (!ref || !vaultListeners[ref.event]) return
        vaultListeners[ref.event] = vaultListeners[ref.event].filter(
          (fn) => fn !== ref.handler,
        )
      },
    ),
  },
}

jest.mock('obsidian', () => ({
  Notice: jest.fn(() => ({
    setMessage: jest.fn(),
    hide: jest.fn(),
  })),
  TFile: jest.fn(),
  getIcon: jest.fn(() => ({})),
}))

jest.mock('../../contexts/app-context', () => ({
  useApp: () => mockApp,
}))

jest.mock('../modals/ConfirmModal', () => ({
  confirmAsync: jest.fn().mockResolvedValue(true),
}))

jest.mock('../../utils/obsidian', () => ({
  readTFileContent: jest.fn(
    async (file: TFile) => fileContents[file.path] ?? '',
  ),
}))

function makeTFile(path: string, mtime = 1000): TFile {
  const file = Object.create(TFile.prototype) as TFile
  Object.assign(file, {
    path,
    name: path.split('/').pop() ?? path,
    stat: { mtime, ctime: mtime, size: 10 },
  })
  return file
}

async function flushMicrotasks() {
  await Promise.resolve()
  await Promise.resolve()
}

describe('ApplyViewRoot diff initialization', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    vaultListeners = {}
    vaultFiles = {}
    fileContents = {}
  })

  afterEach(() => {
    jest.restoreAllMocks()
  })

  it('computes diff once on mount, zero times on interactive re-renders, and once more on Reload diff', async () => {
    const createDiffBlocksSpy = jest.spyOn(diffModule, 'createDiffBlocks')

    const originalContent = [
      '# Note',
      'First original paragraph.',
      'Middle unchanged section.',
      'Second original paragraph.',
      'Second unchanged section.',
      'Third original paragraph.',
    ].join('\n')

    const newContent = [
      '# Note',
      'First incoming paragraph.',
      'Middle unchanged section.',
      'Second incoming paragraph.',
      'Second unchanged section.',
      'Third incoming paragraph.',
    ].join('\n')

    const file = makeTFile('notes/review.md')
    vaultFiles = { 'notes/review.md': file }
    fileContents = { 'notes/review.md': originalContent }

    const doc = installDomShim()
    const container = doc.createElement('div')
    const root = createRoot(container as unknown as Element)

    const state: ApplyViewState = {
      file,
      originalContent,
      newContent,
    }

    await act(async () => {
      root.render(<ApplyViewRoot state={state} close={jest.fn()} />)
      await flushMicrotasks()
    })

    const getNavCounterText = () => {
      const nav = findNodes(container, (n) =>
        n.classList.contains('smtcmp-diff-navigation'),
      )[0]
      return nav?.textContent ?? ''
    }

    // Diff computed exactly once on initial mount
    expect(createDiffBlocksSpy).toHaveBeenCalledTimes(1)
    expect(createDiffBlocksSpy).toHaveBeenCalledWith(
      originalContent,
      newContent,
    )
    expect(getNavCounterText()).toContain('1 of 3')

    // 1. Trigger diff navigation re-renders (Next diff -> Previous diff)
    const nextButton = findNodes(
      container,
      (n) =>
        n.nodeName === 'BUTTON' && n.getAttribute('aria-label') === 'Next diff',
    )[0]
    expect(nextButton).toBeDefined()

    act(() => {
      clickNode(nextButton)
    })
    expect(getNavCounterText()).toContain('2 of 3')

    const prevButton = findNodes(
      container,
      (n) =>
        n.nodeName === 'BUTTON' &&
        n.getAttribute('aria-label') === 'Previous diff',
    )[0]
    expect(prevButton).toBeDefined()

    act(() => {
      clickNode(prevButton)
    })
    expect(getNavCounterText()).toContain('1 of 3')

    expect(createDiffBlocksSpy).toHaveBeenCalledTimes(1)

    // 2. Trigger scroll re-render
    const scroller = findNodes(container, (n) =>
      n.classList.contains('cm-scroller'),
    )[0]
    expect(scroller).toBeDefined()
    scroller.rectTop = 0

    const diffContainers = findNodes(container, (n) =>
      n.classList.contains('smtcmp-diff-block-container'),
    )
    expect(diffContainers.length).toBe(3)
    diffContainers[0].rectTop = -100
    diffContainers[1].rectTop = 10
    diffContainers[2].rectTop = 120

    act(() => {
      scroller.dispatchListeners('scroll')
    })
    expect(getNavCounterText()).toContain('2 of 3')

    expect(createDiffBlocksSpy).toHaveBeenCalledTimes(1)

    // 3. Trigger hunk accept re-render
    const acceptIncomingButtons = findNodes(
      container,
      (n) => n.nodeName === 'BUTTON' && n.classList.contains('smtcmp-accept'),
    )
    expect(acceptIncomingButtons.length).toBe(3)

    act(() => {
      clickNode(acceptIncomingButtons[0])
    })
    expect(getNavCounterText()).toContain('of 2')

    expect(createDiffBlocksSpy).toHaveBeenCalledTimes(1)

    // 4. Trigger external file modification status re-render
    const latestDiskContent = [
      '# Note',
      'External disk edit on paragraph one.',
      'Middle unchanged section.',
      'Second original paragraph.',
      'Second unchanged section.',
      'Third original paragraph.',
    ].join('\n')
    fileContents['notes/review.md'] = latestDiskContent

    await act(async () => {
      for (const handler of vaultListeners.modify ?? []) {
        handler(file)
      }
      await flushMicrotasks()
    })

    expect(createDiffBlocksSpy).toHaveBeenCalledTimes(1)

    // 5. Trigger Reload diff and assert createDiffBlocks runs one additional time
    const reloadButton = findNodes(
      container,
      (n) =>
        n.nodeName === 'BUTTON' &&
        n.getAttribute('aria-label') === 'Reload diff',
    )[0]
    expect(reloadButton).toBeDefined()

    await act(async () => {
      await clickNode(reloadButton)
      await flushMicrotasks()
    })

    expect(createDiffBlocksSpy).toHaveBeenCalledTimes(2)
    expect(createDiffBlocksSpy).toHaveBeenLastCalledWith(
      latestDiskContent,
      newContent,
    )

    act(() => {
      root.unmount()
    })
  })
})

describe('ApplyViewRoot scroll throttling and diff block memoization', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    vaultListeners = {}
    vaultFiles = {}
    fileContents = {}
  })

  afterEach(() => {
    jest.restoreAllMocks()
  })

  it('registers a passive scroll listener, coalesces burst scrolls via requestAnimationFrame, and cancels pending frame on unmount', async () => {
    const originalContent = [
      '# Note',
      'First original paragraph.',
      'Middle unchanged section.',
      'Second original paragraph.',
      'Second unchanged section.',
      'Third original paragraph.',
    ].join('\n')

    const newContent = [
      '# Note',
      'First incoming paragraph.',
      'Middle unchanged section.',
      'Second incoming paragraph.',
      'Second unchanged section.',
      'Third incoming paragraph.',
    ].join('\n')

    const file = makeTFile('notes/scroll-raf.md')
    vaultFiles = { 'notes/scroll-raf.md': file }
    fileContents = { 'notes/scroll-raf.md': originalContent }

    const doc = installDomShim()
    const g = globalThis as Record<string, unknown>
    let nextFrameId = 1
    const pendingFrames = new Map<number, () => void>()
    const rafMock = jest.fn((cb: () => void) => {
      const id = nextFrameId++
      pendingFrames.set(id, cb)
      return id
    })
    const cafMock = jest.fn((id: number) => {
      pendingFrames.delete(id)
    })
    g.requestAnimationFrame = rafMock
    g.cancelAnimationFrame = cafMock

    const container = doc.createElement('div')
    const root = createRoot(container as unknown as Element)

    await act(async () => {
      root.render(
        <ApplyViewRoot
          state={{ file, originalContent, newContent }}
          close={jest.fn()}
        />,
      )
      await flushMicrotasks()
    })

    const scroller = findNodes(container, (n) =>
      n.classList.contains('cm-scroller'),
    )[0]
    expect(scroller).toBeDefined()
    expect(scroller._listenerOptions.scroll).toEqual([{ passive: true }])

    const getNavCounterText = () => {
      const nav = findNodes(container, (n) =>
        n.classList.contains('smtcmp-diff-navigation'),
      )[0]
      return nav?.textContent ?? ''
    }

    const diffContainers = findNodes(container, (n) =>
      n.classList.contains('smtcmp-diff-block-container'),
    )
    expect(diffContainers.length).toBe(3)
    scroller.rectTop = 0
    diffContainers[0].rectTop = -120
    diffContainers[1].rectTop = 5
    diffContainers[2].rectTop = 120

    const getRectSpy = jest.spyOn(NodeShim.prototype, 'getBoundingClientRect')
    rafMock.mockClear()
    cafMock.mockClear()

    // Burst of 5 scroll events should schedule only a single animation frame
    act(() => {
      for (let i = 0; i < 5; i++) {
        scroller.dispatchListeners('scroll')
      }
    })

    expect(rafMock).toHaveBeenCalledTimes(1)
    expect(getRectSpy).not.toHaveBeenCalled()
    expect(getNavCounterText()).toContain('1 of 3')

    // Flush the single scheduled frame
    act(() => {
      const callbacks = [...pendingFrames.values()]
      pendingFrames.clear()
      for (const cb of callbacks) {
        cb()
      }
    })

    expect(getNavCounterText()).toContain('2 of 3')
    expect(getRectSpy.mock.calls.length).toBeGreaterThan(0)

    // Schedule another frame and unmount before it runs
    act(() => {
      scroller.dispatchListeners('scroll')
    })
    expect(rafMock).toHaveBeenCalledTimes(2)
    const pendingId = [...pendingFrames.keys()][0]
    expect(pendingId).toBeDefined()

    act(() => {
      root.unmount()
    })

    expect(cafMock).toHaveBeenCalledWith(pendingId)
    expect(pendingFrames.size).toBe(0)

    // Also verify unmount succeeds when cancelAnimationFrame is absent
    g.cancelAnimationFrame = undefined
    const container2 = doc.createElement('div')
    const root2 = createRoot(container2 as unknown as Element)

    await act(async () => {
      root2.render(
        <ApplyViewRoot
          state={{ file, originalContent, newContent }}
          close={jest.fn()}
        />,
      )
      await flushMicrotasks()
    })

    const scroller2 = findNodes(container2, (n) =>
      n.classList.contains('cm-scroller'),
    )[0]
    act(() => {
      scroller2.dispatchListeners('scroll')
    })

    expect(() => {
      act(() => {
        root2.unmount()
      })
    }).not.toThrow()
  })

  it('avoids DiffBlockView re-renders and extra getIcon() calls when scrolling across diff blocks', async () => {
    const originalContent = [
      '# Note',
      'First original paragraph.',
      'Middle unchanged section.',
      'Second original paragraph.',
      'Second unchanged section.',
      'Third original paragraph.',
    ].join('\n')

    const newContent = [
      '# Note',
      'First incoming paragraph.',
      'Middle unchanged section.',
      'Second incoming paragraph.',
      'Second unchanged section.',
      'Third incoming paragraph.',
    ].join('\n')

    const file = makeTFile('notes/memo.md')
    vaultFiles = { 'notes/memo.md': file }
    fileContents = { 'notes/memo.md': originalContent }

    const doc = installDomShim()
    const container = doc.createElement('div')
    const root = createRoot(container as unknown as Element)

    await act(async () => {
      root.render(
        <ApplyViewRoot
          state={{ file, originalContent, newContent }}
          close={jest.fn()}
        />,
      )
      await flushMicrotasks()
    })

    // getIcon('check') and getIcon('x') run once each on initial mount
    expect(getIcon).toHaveBeenCalledTimes(2)

    const diffContainers = findNodes(container, (n) =>
      n.classList.contains('smtcmp-diff-block-container'),
    )
    const unchangedBlocks = findNodes(
      container,
      (n) =>
        n.classList.contains('smtcmp-diff-block') &&
        !n.classList.contains('removed') &&
        !n.classList.contains('added'),
    )
    const acceptButtons = findNodes(
      container,
      (n) => n.nodeName === 'BUTTON' && n.classList.contains('smtcmp-accept'),
    )

    expect(diffContainers.length).toBe(3)
    expect(unchangedBlocks.length).toBeGreaterThan(0)
    expect(acceptButtons.length).toBe(3)

    const initialUnchangedBlockProps = unchangedBlocks.map((n) =>
      getReactProps(n),
    )
    const initialContainer2Props = getReactProps(diffContainers[2])
    const initialButton2Props = getReactProps(acceptButtons[2])

    const scroller = findNodes(container, (n) =>
      n.classList.contains('cm-scroller'),
    )[0]
    scroller.rectTop = 0

    const getNavCounterText = () => {
      const nav = findNodes(container, (n) =>
        n.classList.contains('smtcmp-diff-navigation'),
      )[0]
      return nav?.textContent ?? ''
    }

    expect(diffContainers[0].classList.contains('is-active')).toBe(true)
    expect(diffContainers[1].classList.contains('is-active')).toBe(false)
    expect(diffContainers[2].classList.contains('is-active')).toBe(false)

    // Scroll to block 2: only blocks 1 and 2 toggle isActive; block 3 skips re-render
    diffContainers[0].rectTop = -120
    diffContainers[1].rectTop = 5
    diffContainers[2].rectTop = 120
    act(() => {
      scroller.dispatchListeners('scroll')
    })
    expect(getNavCounterText()).toContain('2 of 3')
    expect(diffContainers[0].classList.contains('is-active')).toBe(false)
    expect(diffContainers[1].classList.contains('is-active')).toBe(true)
    expect(diffContainers[2].classList.contains('is-active')).toBe(false)
    expect(getReactProps(diffContainers[2])).toBe(initialContainer2Props)
    expect(getReactProps(acceptButtons[2])).toBe(initialButton2Props)

    const container0PropsBeforeStep3 = getReactProps(diffContainers[0])

    // Scroll to block 3: block 1 remains inactive and skips re-render
    diffContainers[0].rectTop = -240
    diffContainers[1].rectTop = -120
    diffContainers[2].rectTop = 0
    act(() => {
      scroller.dispatchListeners('scroll')
    })
    expect(getNavCounterText()).toContain('3 of 3')
    expect(diffContainers[2].classList.contains('is-active')).toBe(true)
    expect(getReactProps(diffContainers[0])).toBe(container0PropsBeforeStep3)

    // Scroll back to block 1
    diffContainers[0].rectTop = 0
    diffContainers[1].rectTop = 120
    diffContainers[2].rectTop = 240
    act(() => {
      scroller.dispatchListeners('scroll')
    })
    expect(getNavCounterText()).toContain('1 of 3')
    expect(diffContainers[0].classList.contains('is-active')).toBe(true)

    // Zero extra getIcon() calls across all scroll-driven re-renders
    expect(getIcon).toHaveBeenCalledTimes(2)

    // React.memo skipped re-rendering all unchanged DiffBlockView children
    unchangedBlocks.forEach((node, i) => {
      expect(getReactProps(node)).toBe(initialUnchangedBlockProps[i])
    })

    act(() => {
      root.unmount()
    })
  })

  it('uses binary search for logarithmic getBoundingClientRect() reads on large diffs', async () => {
    const originalLines: string[] = []
    const newLines: string[] = []
    for (let i = 0; i < 100; i++) {
      originalLines.push(`Unchanged section ${i}`)
      newLines.push(`Unchanged section ${i}`)
      originalLines.push(`Original line ${i}`)
      newLines.push(`Modified line ${i}`)
    }

    const originalContent = originalLines.join('\n')
    const newContent = newLines.join('\n')

    const file = makeTFile('notes/large-diff.md')
    vaultFiles = { 'notes/large-diff.md': file }
    fileContents = { 'notes/large-diff.md': originalContent }

    const doc = installDomShim()
    const container = doc.createElement('div')
    const root = createRoot(container as unknown as Element)

    await act(async () => {
      root.render(
        <ApplyViewRoot
          state={{ file, originalContent, newContent }}
          close={jest.fn()}
        />,
      )
      await flushMicrotasks()
    })

    const scroller = findNodes(container, (n) =>
      n.classList.contains('cm-scroller'),
    )[0]
    const diffContainers = findNodes(container, (n) =>
      n.classList.contains('smtcmp-diff-block-container'),
    )
    expect(diffContainers.length).toBe(100)

    const getNavCounterText = () => {
      const nav = findNodes(container, (n) =>
        n.classList.contains('smtcmp-diff-navigation'),
      )[0]
      return nav?.textContent ?? ''
    }

    // Position block index 74 (75 of 100) as the first visible block
    scroller.rectTop = 0
    diffContainers.forEach((node, i) => {
      node.rectTop = (i - 74) * 100 + 5
    })

    const getRectSpy = jest.spyOn(NodeShim.prototype, 'getBoundingClientRect')

    act(() => {
      scroller.dispatchListeners('scroll')
    })

    expect(getNavCounterText()).toContain('75 of 100')
    // 1 scroller read + <= ceil(log2(100)) + 1 element reads (far fewer than linear 76)
    expect(getRectSpy.mock.calls.length).toBeLessThanOrEqual(9)

    act(() => {
      root.unmount()
    })
  })

  it('skips getBoundingClientRect() when scrolling a diff with zero modified blocks', async () => {
    const content = '# Unchanged\nEverything matches.'
    const file = makeTFile('notes/unchanged.md')
    vaultFiles = { 'notes/unchanged.md': file }
    fileContents = { 'notes/unchanged.md': content }

    const doc = installDomShim()
    const container = doc.createElement('div')
    const root = createRoot(container as unknown as Element)

    await act(async () => {
      root.render(
        <ApplyViewRoot
          state={{ file, originalContent: content, newContent: content }}
          close={jest.fn()}
        />,
      )
      await flushMicrotasks()
    })

    const nav = findNodes(container, (n) =>
      n.classList.contains('smtcmp-diff-navigation'),
    )[0]
    expect(nav?.textContent).toContain('0 of 0')

    const scroller = findNodes(container, (n) =>
      n.classList.contains('cm-scroller'),
    )[0]
    const getRectSpy = jest.spyOn(NodeShim.prototype, 'getBoundingClientRect')

    act(() => {
      scroller.dispatchListeners('scroll')
    })

    expect(getRectSpy).not.toHaveBeenCalled()

    act(() => {
      root.unmount()
    })
  })

  it('updates refs and indices cleanly when accepting a pure addition hunk shrinks the diff', async () => {
    const originalContent = [
      'Section one',
      'Section two',
      'Old section three',
    ].join('\n')

    const newContent = [
      'Section one',
      'Purely added line',
      'Section two',
      'New section three',
    ].join('\n')

    const file = makeTFile('notes/shrink.md')
    vaultFiles = { 'notes/shrink.md': file }
    fileContents = { 'notes/shrink.md': originalContent }

    const doc = installDomShim()
    const container = doc.createElement('div')
    const root = createRoot(container as unknown as Element)

    await act(async () => {
      root.render(
        <ApplyViewRoot
          state={{ file, originalContent, newContent }}
          close={jest.fn()}
        />,
      )
      await flushMicrotasks()
    })

    const getNavCounterText = () => {
      const nav = findNodes(container, (n) =>
        n.classList.contains('smtcmp-diff-navigation'),
      )[0]
      return nav?.textContent ?? ''
    }

    expect(getNavCounterText()).toContain('1 of 2')

    // Reject the pure addition (Accept Current) so the block is removed and diff shrinks
    const acceptCurrentButtons = findNodes(
      container,
      (n) => n.nodeName === 'BUTTON' && n.classList.contains('smtcmp-exclude'),
    )
    expect(acceptCurrentButtons.length).toBe(2)

    act(() => {
      clickNode(acceptCurrentButtons[0])
    })

    expect(getNavCounterText()).toContain('1 of 1')

    const remainingContainers = findNodes(container, (n) =>
      n.classList.contains('smtcmp-diff-block-container'),
    )
    expect(remainingContainers.length).toBe(1)

    // Scroll tracking still works on the shifted ref
    const scroller = findNodes(container, (n) =>
      n.classList.contains('cm-scroller'),
    )[0]
    scroller.rectTop = 0
    remainingContainers[0].rectTop = 5

    act(() => {
      scroller.dispatchListeners('scroll')
    })
    expect(getNavCounterText()).toContain('1 of 1')

    // Accepting the remaining shifted hunk works cleanly
    const remainingAcceptIncoming = findNodes(
      container,
      (n) => n.nodeName === 'BUTTON' && n.classList.contains('smtcmp-accept'),
    )[0]
    expect(remainingAcceptIncoming).toBeDefined()

    act(() => {
      clickNode(remainingAcceptIncoming)
    })
    expect(getNavCounterText()).toContain('0 of 0')

    act(() => {
      root.unmount()
    })
  })
})

describe('ApplyViewRoot undo history, active hunk focus, and imperative actions', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    vaultListeners = {}
    vaultFiles = {}
    fileContents = {}
  })

  afterEach(() => {
    jest.restoreAllMocks()
  })

  const buildThreeHunkFixture = () => {
    const originalContent = [
      '# Note',
      'First original paragraph.',
      'Middle unchanged section.',
      'Second original paragraph.',
      'Second unchanged section.',
      'Third original paragraph.',
    ].join('\n')

    const newContent = [
      '# Note',
      'First incoming paragraph.',
      'Middle unchanged section.',
      'Second incoming paragraph.',
      'Second unchanged section.',
      'Third incoming paragraph.',
    ].join('\n')

    return { originalContent, newContent }
  }

  it('undoes Accept Incoming, Accept Current, and Accept Both in LIFO order and scrolls to restored hunk', async () => {
    const { originalContent, newContent } = buildThreeHunkFixture()
    const file = makeTFile('notes/undo.md')
    vaultFiles = { 'notes/undo.md': file }
    fileContents = { 'notes/undo.md': originalContent }

    const doc = installDomShim()
    const container = doc.createElement('div')
    const root = createRoot(container as unknown as Element)
    const actionsRef = createRef<ApplyViewActions>()

    await act(async () => {
      root.render(
        <ApplyViewRoot
          ref={actionsRef}
          state={{ file, originalContent, newContent }}
          close={jest.fn()}
        />,
      )
      await flushMicrotasks()
    })

    const getNavCounterText = () =>
      findNodes(container, (n) =>
        n.classList.contains('smtcmp-diff-navigation'),
      )[0]?.textContent ?? ''

    const getUndoButton = () =>
      findNodes(
        container,
        (n) =>
          n.nodeName === 'BUTTON' &&
          n.getAttribute('aria-label') === 'Undo last hunk decision',
      )[0]

    const getDiffContainers = () =>
      findNodes(container, (n) =>
        n.classList.contains('smtcmp-diff-block-container'),
      )

    expect(getNavCounterText()).toContain('1 of 3')
    expect(getReactProps(getUndoButton()).disabled).toBe(true)

    // 1. Accept Incoming on hunk 1
    act(() => {
      const acceptIncomingButtons = findNodes(
        container,
        (n) => n.nodeName === 'BUTTON' && n.classList.contains('smtcmp-accept'),
      )
      clickNode(acceptIncomingButtons[0])
    })
    expect(getNavCounterText()).toContain('1 of 2')
    expect(getReactProps(getUndoButton()).disabled).toBe(false)
    expect(container.textContent).toContain('First incoming paragraph.')
    expect(container.textContent).not.toContain('First original paragraph.')

    // 2. Accept Current on next hunk (hunk 2)
    act(() => {
      const acceptCurrentButtons = findNodes(
        container,
        (n) =>
          n.nodeName === 'BUTTON' && n.classList.contains('smtcmp-exclude'),
      )
      clickNode(acceptCurrentButtons[0])
    })
    expect(getNavCounterText()).toContain('1 of 1')
    expect(container.textContent).toContain('Second original paragraph.')
    expect(container.textContent).not.toContain('Second incoming paragraph.')

    // 3. Accept Both on final hunk (hunk 3)
    act(() => {
      const acceptBothButtons = findNodes(
        container,
        (n) => n.nodeName === 'BUTTON' && n.textContent === 'Accept Both',
      )
      clickNode(acceptBothButtons[0])
    })
    expect(getNavCounterText()).toContain('0 of 0')
    expect(getDiffContainers().length).toBe(0)
    expect(container.textContent).toContain('Third original paragraph.')
    expect(container.textContent).toContain('Third incoming paragraph.')

    // Undo #1: restores hunk 3 (Accept Both)
    act(() => {
      clickNode(getUndoButton())
    })
    expect(getNavCounterText()).toContain('1 of 1')
    expect(getDiffContainers().length).toBe(1)
    expect(getDiffContainers()[0].classList.contains('is-active')).toBe(true)
    expect(getDiffContainers()[0].scrollIntoView).toHaveBeenCalledWith({
      block: 'start',
    })

    // Undo #2: restores hunk 2 (Accept Current) via imperative ref
    act(() => {
      actionsRef.current?.undo()
    })
    expect(getNavCounterText()).toContain('1 of 2')
    expect(getDiffContainers().length).toBe(2)
    expect(container.textContent).toContain('Second incoming paragraph.')

    // Undo #3: restores hunk 1 (Accept Incoming)
    act(() => {
      actionsRef.current?.undo()
    })
    expect(getNavCounterText()).toContain('1 of 3')
    expect(getDiffContainers().length).toBe(3)
    expect(container.textContent).toContain('First original paragraph.')
    expect(getReactProps(getUndoButton()).disabled).toBe(true)

    // Extra undo when stack is empty is a no-op
    act(() => {
      actionsRef.current?.undo()
    })
    expect(getNavCounterText()).toContain('1 of 3')

    act(() => {
      root.unmount()
    })
  })

  it('clears the undo stack when Reload diff runs', async () => {
    const { originalContent, newContent } = buildThreeHunkFixture()
    const file = makeTFile('notes/reload-undo.md')
    vaultFiles = { 'notes/reload-undo.md': file }
    fileContents = { 'notes/reload-undo.md': originalContent }

    const doc = installDomShim()
    const container = doc.createElement('div')
    const root = createRoot(container as unknown as Element)
    const actionsRef = createRef<ApplyViewActions>()

    await act(async () => {
      root.render(
        <ApplyViewRoot
          ref={actionsRef}
          state={{ file, originalContent, newContent }}
          close={jest.fn()}
        />,
      )
      await flushMicrotasks()
    })

    const getUndoButton = () =>
      findNodes(
        container,
        (n) =>
          n.nodeName === 'BUTTON' &&
          n.getAttribute('aria-label') === 'Undo last hunk decision',
      )[0]

    // Resolve hunk 1 so undo stack is non-empty
    act(() => {
      actionsRef.current?.acceptIncoming()
    })
    expect(getReactProps(getUndoButton()).disabled).toBe(false)

    // Simulate external file modification so Reload diff banner appears
    fileContents['notes/reload-undo.md'] = [
      '# Note',
      'Disk edit paragraph.',
      'Middle unchanged section.',
      'Second original paragraph.',
      'Second unchanged section.',
      'Third original paragraph.',
    ].join('\n')

    await act(async () => {
      for (const handler of vaultListeners.modify ?? []) {
        handler(file)
      }
      await flushMicrotasks()
    })

    const reloadButton = findNodes(
      container,
      (n) =>
        n.nodeName === 'BUTTON' &&
        n.getAttribute('aria-label') === 'Reload diff',
    )[0]
    expect(reloadButton).toBeDefined()

    await act(async () => {
      await clickNode(reloadButton)
      await flushMicrotasks()
    })

    // Undo stack must be cleared after Reload diff
    expect(getReactProps(getUndoButton()).disabled).toBe(true)

    const contentAfterReload = container.textContent
    act(() => {
      actionsRef.current?.undo()
    })
    expect(container.textContent).toBe(contentAfterReload)

    act(() => {
      root.unmount()
    })
  })

  it('auto-advances and clamps active hunk index across resolutions and safely no-ops when zero hunks remain', async () => {
    const { originalContent, newContent } = buildThreeHunkFixture()
    const file = makeTFile('notes/clamp.md')
    vaultFiles = { 'notes/clamp.md': file }
    fileContents = { 'notes/clamp.md': originalContent }

    const doc = installDomShim()
    const container = doc.createElement('div')
    const root = createRoot(container as unknown as Element)
    const actionsRef = createRef<ApplyViewActions>()
    const closeMock = jest.fn()

    await act(async () => {
      root.render(
        <ApplyViewRoot
          ref={actionsRef}
          state={{ file, originalContent, newContent }}
          close={closeMock}
        />,
      )
      await flushMicrotasks()
    })

    const getNavCounterText = () =>
      findNodes(container, (n) =>
        n.classList.contains('smtcmp-diff-navigation'),
      )[0]?.textContent ?? ''

    const getDiffContainers = () =>
      findNodes(container, (n) =>
        n.classList.contains('smtcmp-diff-block-container'),
      )

    // Navigate to last hunk (3 of 3) via imperative nextDiff
    act(() => {
      actionsRef.current?.nextDiff()
    })
    expect(getNavCounterText()).toContain('2 of 3')
    act(() => {
      actionsRef.current?.nextDiff()
    })
    expect(getNavCounterText()).toContain('3 of 3')
    expect(getDiffContainers()[2].classList.contains('is-active')).toBe(true)

    // Rejecting last hunk (3 of 3) clamps index to new last hunk (2 of 2)
    act(() => {
      actionsRef.current?.rejectIncoming()
    })
    expect(getNavCounterText()).toContain('2 of 2')
    expect(getDiffContainers().length).toBe(2)
    expect(getDiffContainers()[1].classList.contains('is-active')).toBe(true)

    // Move to 1 of 2 via prevDiff
    act(() => {
      actionsRef.current?.prevDiff()
    })
    expect(getNavCounterText()).toContain('1 of 2')
    expect(getDiffContainers()[0].classList.contains('is-active')).toBe(true)

    // Accepting incoming on 1 of 2 advances to remaining hunk (1 of 1)
    act(() => {
      actionsRef.current?.acceptIncoming()
    })
    expect(getNavCounterText()).toContain('1 of 1')
    expect(getDiffContainers()[0].classList.contains('is-active')).toBe(true)

    // Accepting final hunk reaches 0 of 0
    act(() => {
      actionsRef.current?.acceptIncoming()
    })
    expect(getNavCounterText()).toContain('0 of 0')
    expect(getDiffContainers().length).toBe(0)

    // Calling hunk/nav actions with 0 modified hunks remaining is a safe no-op
    act(() => {
      actionsRef.current?.acceptIncoming()
      actionsRef.current?.rejectIncoming()
      actionsRef.current?.nextDiff()
      actionsRef.current?.prevDiff()
    })
    expect(getNavCounterText()).toContain('0 of 0')

    // Cancel invokes close
    act(() => {
      actionsRef.current?.cancel()
    })
    expect(closeMock).toHaveBeenCalledTimes(1)

    act(() => {
      root.unmount()
    })
  })

  it('guards acceptAll, hunk actions, and undo while saving or when target file is deleted', async () => {
    const { originalContent, newContent } = buildThreeHunkFixture()
    const file = makeTFile('notes/guarded.md')
    vaultFiles = { 'notes/guarded.md': file }
    fileContents = { 'notes/guarded.md': originalContent }

    let resolveModify: (() => void) | null = null
    mockApp.vault.modify.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          resolveModify = resolve
        }),
    )

    const doc = installDomShim()
    const container = doc.createElement('div')
    const root = createRoot(container as unknown as Element)
    const actionsRef = createRef<ApplyViewActions>()
    const closeMock = jest.fn()

    await act(async () => {
      root.render(
        <ApplyViewRoot
          ref={actionsRef}
          state={{ file, originalContent, newContent }}
          close={closeMock}
        />,
      )
      await flushMicrotasks()
    })

    const getNavCounterText = () =>
      findNodes(container, (n) =>
        n.classList.contains('smtcmp-diff-navigation'),
      )[0]?.textContent ?? ''

    // Resolve one hunk so undo stack has an entry
    act(() => {
      actionsRef.current?.acceptIncoming()
    })
    expect(getNavCounterText()).toContain('1 of 2')

    // Start saving via acceptAll; vault.modify stays pending
    await act(async () => {
      actionsRef.current?.acceptAll()
      await flushMicrotasks()
    })
    expect(mockApp.vault.modify).toHaveBeenCalledTimes(1)

    // While saving, hunk actions, undo, and duplicate acceptAll are no-ops
    await act(async () => {
      actionsRef.current?.acceptIncoming()
      actionsRef.current?.rejectIncoming()
      actionsRef.current?.undo()
      actionsRef.current?.acceptAll()
      await flushMicrotasks()
    })
    expect(mockApp.vault.modify).toHaveBeenCalledTimes(1)
    expect(getNavCounterText()).toContain('1 of 2')

    // Complete save
    await act(async () => {
      resolveModify?.()
      await flushMicrotasks()
    })
    expect(closeMock).toHaveBeenCalledTimes(1)

    act(() => {
      root.unmount()
    })

    // Now test externalStatus === 'deleted' guard
    mockApp.vault.modify.mockClear()
    const deletedFile = makeTFile('notes/deleted.md')
    vaultFiles = { 'notes/deleted.md': deletedFile }
    fileContents = { 'notes/deleted.md': originalContent }

    const container2 = doc.createElement('div')
    const root2 = createRoot(container2 as unknown as Element)
    const actionsRef2 = createRef<ApplyViewActions>()

    await act(async () => {
      root2.render(
        <ApplyViewRoot
          ref={actionsRef2}
          state={{ file: deletedFile, originalContent, newContent }}
          close={jest.fn()}
        />,
      )
      await flushMicrotasks()
    })

    // Resolve one hunk before deletion so undo stack is non-empty
    act(() => {
      actionsRef2.current?.acceptIncoming()
    })

    // Trigger external delete event
    await act(async () => {
      for (const handler of vaultListeners.delete ?? []) {
        handler(deletedFile)
      }
      await flushMicrotasks()
    })

    const getNav2 = () =>
      findNodes(container2, (n) =>
        n.classList.contains('smtcmp-diff-navigation'),
      )[0]?.textContent ?? ''

    expect(getNav2()).toContain('1 of 2')

    // All hunk actions, undo, and acceptAll must no-op when deleted
    await act(async () => {
      actionsRef2.current?.acceptIncoming()
      actionsRef2.current?.rejectIncoming()
      actionsRef2.current?.undo()
      actionsRef2.current?.acceptAll()
      await flushMicrotasks()
    })
    expect(getNav2()).toContain('1 of 2')
    expect(mockApp.vault.modify).not.toHaveBeenCalled()

    act(() => {
      root2.unmount()
    })
  })
})

describe('ApplyViewRoot deferred large-diff scheduling and cancellation', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    vaultListeners = {}
    vaultFiles = {}
    fileContents = {}
  })

  afterEach(() => {
    jest.restoreAllMocks()
  })

  const buildLargeFixture = (lineCount = DEFERRED_DIFF_LINE_THRESHOLD + 20) => {
    const originalLines: string[] = []
    const newLines: string[] = []
    for (let i = 0; i < lineCount; i++) {
      if (i % 50 === 10) {
        originalLines.push(`Original paragraph line ${i} with details`)
        newLines.push(`Incoming paragraph line ${i} with rewritten details`)
      } else {
        const line = `Shared context line ${i} for large markdown document`
        originalLines.push(line)
        newLines.push(line)
      }
    }
    return {
      originalContent: originalLines.join('\n'),
      newContent: newLines.join('\n'),
    }
  }

  const installManualRaf = () => {
    const doc = installDomShim()
    const g = globalThis as Record<string, unknown>
    let nextFrameId = 1
    const pendingFrames = new Map<number, () => void>()
    const rafMock = jest.fn((cb: () => void) => {
      const id = nextFrameId++
      pendingFrames.set(id, cb)
      return id
    })
    const cafMock = jest.fn((id: number) => {
      pendingFrames.delete(id)
    })
    g.requestAnimationFrame = rafMock
    g.cancelAnimationFrame = cafMock
    const flushFrames = () => {
      const callbacks = [...pendingFrames.values()]
      pendingFrames.clear()
      for (const cb of callbacks) {
        cb()
      }
    }
    return { doc, pendingFrames, rafMock, cafMock, flushFrames }
  }

  it('defers large initial diffs by one animation frame, guards controls and shortcuts while pending, and commits when frame fires', async () => {
    const createDiffBlocksSpy = jest.spyOn(diffModule, 'createDiffBlocks')
    const { originalContent, newContent } = buildLargeFixture()
    const file = makeTFile('notes/large-deferred.md')
    vaultFiles = { 'notes/large-deferred.md': file }
    // Mark file externally modified so Reload diff banner renders while pending
    fileContents = {
      'notes/large-deferred.md': `${originalContent}\nExternal edit`,
    }

    const { doc, pendingFrames, rafMock, flushFrames } = installManualRaf()
    const container = doc.createElement('div')
    const root = createRoot(container as unknown as Element)
    const actionsRef = createRef<ApplyViewActions>()

    await act(async () => {
      root.render(
        <ApplyViewRoot
          ref={actionsRef}
          state={{ file, originalContent, newContent }}
          close={jest.fn()}
        />,
      )
      await flushMicrotasks()
    })

    // Header rendered immediately, but createDiffBlocks has not run yet
    expect(container.textContent).toContain('Applying: large-deferred.md')
    expect(createDiffBlocksSpy).not.toHaveBeenCalled()
    expect(rafMock).toHaveBeenCalledTimes(1)
    expect(pendingFrames.size).toBe(1)

    // Controls must be disabled while deferred diff is pending
    const findButtonByLabel = (label: string) =>
      findNodes(
        container,
        (n) =>
          n.nodeName === 'BUTTON' && n.getAttribute('aria-label') === label,
      )[0]

    expect(getReactProps(findButtonByLabel('Accept changes')).disabled).toBe(
      true,
    )
    expect(
      getReactProps(findButtonByLabel('Undo last hunk decision')).disabled,
    ).toBe(true)
    expect(getReactProps(findButtonByLabel('Previous diff')).disabled).toBe(
      true,
    )
    expect(getReactProps(findButtonByLabel('Next diff')).disabled).toBe(true)
    expect(getReactProps(findButtonByLabel('Reload diff')).disabled).toBe(true)
    expect(getReactProps(findButtonByLabel('Overwrite anyway')).disabled).toBe(
      true,
    )

    // Imperative keyboard shortcut actions must be ignored while pending
    await act(async () => {
      actionsRef.current?.prevDiff()
      actionsRef.current?.nextDiff()
      actionsRef.current?.acceptIncoming()
      actionsRef.current?.rejectIncoming()
      actionsRef.current?.undo()
      actionsRef.current?.acceptAll()
      await flushMicrotasks()
    })
    expect(mockApp.vault.modify).not.toHaveBeenCalled()
    expect(createDiffBlocksSpy).not.toHaveBeenCalled()

    // Fire the scheduled animation frame
    act(() => {
      flushFrames()
    })

    expect(createDiffBlocksSpy).toHaveBeenCalledTimes(1)
    expect(createDiffBlocksSpy).toHaveBeenCalledWith(
      originalContent,
      newContent,
    )
    expect(getReactProps(findButtonByLabel('Accept changes')).disabled).toBe(
      false,
    )
    expect(getReactProps(findButtonByLabel('Reload diff')).disabled).toBe(false)
    expect(getReactProps(findButtonByLabel('Next diff')).disabled).toBe(false)

    const diffContainers = findNodes(container, (n) =>
      n.classList.contains('smtcmp-diff-block-container'),
    )
    expect(diffContainers.length).toBeGreaterThan(0)

    act(() => {
      root.unmount()
    })
  })

  it('cancels the scheduled animation frame and skips createDiffBlocks when unmounted before the frame runs', async () => {
    const createDiffBlocksSpy = jest.spyOn(diffModule, 'createDiffBlocks')
    const { originalContent, newContent } = buildLargeFixture()
    const file = makeTFile('notes/unmount-cancel.md')
    vaultFiles = { 'notes/unmount-cancel.md': file }
    fileContents = { 'notes/unmount-cancel.md': originalContent }

    const { doc, pendingFrames, cafMock } = installManualRaf()
    const container = doc.createElement('div')
    const root = createRoot(container as unknown as Element)

    await act(async () => {
      root.render(
        <ApplyViewRoot
          state={{ file, originalContent, newContent }}
          close={jest.fn()}
        />,
      )
      await flushMicrotasks()
    })

    const scheduledFrameId = [...pendingFrames.keys()][0]
    expect(scheduledFrameId).toBeDefined()
    expect(createDiffBlocksSpy).not.toHaveBeenCalled()

    act(() => {
      root.unmount()
    })

    expect(cafMock).toHaveBeenCalledWith(scheduledFrameId)
    expect(pendingFrames.size).toBe(0)
    expect(createDiffBlocksSpy).not.toHaveBeenCalled()
  })

  it('defers large Reload diff and discards stale reload results when superseded by a newer reload', async () => {
    const createDiffBlocksSpy = jest.spyOn(diffModule, 'createDiffBlocks')
    const { originalContent, newContent } = buildLargeFixture()
    const file = makeTFile('notes/reload-deferred.md')
    vaultFiles = { 'notes/reload-deferred.md': file }
    fileContents = { 'notes/reload-deferred.md': originalContent }

    const { doc, pendingFrames, flushFrames } = installManualRaf()
    const container = doc.createElement('div')
    const root = createRoot(container as unknown as Element)

    await act(async () => {
      root.render(
        <ApplyViewRoot
          state={{ file, originalContent, newContent }}
          close={jest.fn()}
        />,
      )
      await flushMicrotasks()
    })

    // Commit initial deferred diff
    act(() => {
      flushFrames()
    })
    expect(createDiffBlocksSpy).toHaveBeenCalledTimes(1)

    // Simulate external disk edit so Reload diff banner appears
    const firstDiskContent = `${originalContent}\nFirst external disk edit`
    const secondDiskContent = `${originalContent}\nSecond external disk edit`
    fileContents['notes/reload-deferred.md'] = firstDiskContent

    await act(async () => {
      for (const handler of vaultListeners.modify ?? []) {
        handler(file)
      }
      await flushMicrotasks()
    })

    const findReloadButton = () =>
      findNodes(
        container,
        (n) =>
          n.nodeName === 'BUTTON' &&
          n.getAttribute('aria-label') === 'Reload diff',
      )[0]

    // Mock readTFileContent to control resolution order of two overlapping reloads
    const obsidianUtils = jest.requireMock<{
      readTFileContent: jest.Mock
    }>('../../utils/obsidian')
    let resolveFirstRead: ((val: string) => void) | null = null
    let resolveSecondRead: ((val: string) => void) | null = null
    obsidianUtils.readTFileContent
      .mockImplementationOnce(
        () =>
          new Promise<string>((resolve) => {
            resolveFirstRead = resolve
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise<string>((resolve) => {
            resolveSecondRead = resolve
          }),
      )

    // Start first reload, then supersede with a second reload before first resolves
    act(() => {
      void clickNode(findReloadButton())
    })
    act(() => {
      void clickNode(findReloadButton())
    })

    // Resolve the stale first read first — must be discarded
    await act(async () => {
      resolveFirstRead?.(firstDiskContent)
      await flushMicrotasks()
    })
    expect(pendingFrames.size).toBe(0)
    expect(createDiffBlocksSpy).toHaveBeenCalledTimes(1)

    // Resolve the newer second read — schedules one deferred animation frame
    await act(async () => {
      resolveSecondRead?.(secondDiskContent)
      await flushMicrotasks()
    })
    expect(pendingFrames.size).toBe(1)
    expect(createDiffBlocksSpy).toHaveBeenCalledTimes(1)

    // Flush the frame — runs createDiffBlocks with secondDiskContent only
    act(() => {
      flushFrames()
    })
    expect(createDiffBlocksSpy).toHaveBeenCalledTimes(2)
    expect(createDiffBlocksSpy).toHaveBeenLastCalledWith(
      secondDiskContent,
      newContent,
    )

    act(() => {
      root.unmount()
    })
  })

  it('recovers from deferred Reload diff errors by clearing computing state, showing a notice, and re-enabling Accept and Reload diff', async () => {
    const { originalContent, newContent } = buildLargeFixture()
    const file = makeTFile('notes/reload-error.md')
    vaultFiles = { 'notes/reload-error.md': file }
    fileContents = { 'notes/reload-error.md': originalContent }

    const { doc, flushFrames } = installManualRaf()
    const container = doc.createElement('div')
    const root = createRoot(container as unknown as Element)

    await act(async () => {
      root.render(
        <ApplyViewRoot
          state={{ file, originalContent, newContent }}
          close={jest.fn()}
        />,
      )
      await flushMicrotasks()
    })

    // Commit initial deferred diff
    act(() => {
      flushFrames()
    })

    const initialDiffCount = findNodes(container, (n) =>
      n.classList.contains('smtcmp-diff-block-container'),
    ).length
    expect(initialDiffCount).toBeGreaterThan(0)

    // Trigger external modification so Reload diff banner appears
    const updatedDiskContent = `${originalContent}\nExternal edit line`
    fileContents['notes/reload-error.md'] = updatedDiskContent
    await act(async () => {
      for (const handler of vaultListeners.modify ?? []) {
        handler(file)
      }
      await flushMicrotasks()
    })

    const findButtonByLabel = (label: string) =>
      findNodes(
        container,
        (n) =>
          n.nodeName === 'BUTTON' && n.getAttribute('aria-label') === label,
      )[0]

    const consoleErrorSpy = jest
      .spyOn(console, 'error')
      .mockImplementation(() => {})
    const createDiffBlocksSpy = jest
      .spyOn(diffModule, 'createDiffBlocks')
      .mockImplementationOnce(() => {
        throw new Error('Deferred diff explosion')
      })

    // Click Reload diff -> enters computing state with buttons disabled
    await act(async () => {
      await clickNode(findButtonByLabel('Reload diff'))
      await flushMicrotasks()
    })

    expect(container.textContent).toContain('Computing diff...')
    expect(getReactProps(findButtonByLabel('Accept changes')).disabled).toBe(
      true,
    )
    expect(getReactProps(findButtonByLabel('Reload diff')).disabled).toBe(true)
    expect(getReactProps(findButtonByLabel('Overwrite anyway')).disabled).toBe(
      true,
    )

    // Flush rAF callback where createDiffBlocks throws
    expect(() => {
      act(() => {
        flushFrames()
      })
    }).not.toThrow()

    expect(createDiffBlocksSpy).toHaveBeenCalledTimes(1)
    expect(container.textContent).not.toContain('Computing diff...')
    expect(getReactProps(findButtonByLabel('Accept changes')).disabled).toBe(
      false,
    )
    expect(getReactProps(findButtonByLabel('Reload diff')).disabled).toBe(false)
    expect(getReactProps(findButtonByLabel('Overwrite anyway')).disabled).toBe(
      false,
    )
    // Previous committed diff remains rendered
    expect(
      findNodes(container, (n) =>
        n.classList.contains('smtcmp-diff-block-container'),
      ).length,
    ).toBe(initialDiffCount)
    expect(consoleErrorSpy).toHaveBeenCalledWith(
      'Failed to reload diff',
      expect.any(Error),
    )
    expect(Notice).toHaveBeenCalledWith(
      'Failed to reload the latest file content.',
    )

    // Retrying Reload diff now succeeds
    await act(async () => {
      await clickNode(findButtonByLabel('Reload diff'))
      await flushMicrotasks()
    })
    act(() => {
      flushFrames()
    })

    expect(createDiffBlocksSpy).toHaveBeenCalledTimes(2)
    expect(container.textContent).not.toContain('Computing diff...')
    expect(getReactProps(findButtonByLabel('Accept changes')).disabled).toBe(
      false,
    )

    act(() => {
      root.unmount()
    })
  })

  it('recovers from initial deferred diff errors by clearing computing state while keeping Accept disabled until a diff commits', async () => {
    const { originalContent, newContent } = buildLargeFixture()
    const file = makeTFile('notes/initial-error.md')
    vaultFiles = { 'notes/initial-error.md': file }
    // Externally modified so Reload diff button is visible for retry
    fileContents = {
      'notes/initial-error.md': `${originalContent}\nExternal edit line`,
    }

    const consoleErrorSpy = jest
      .spyOn(console, 'error')
      .mockImplementation(() => {})
    const createDiffBlocksSpy = jest
      .spyOn(diffModule, 'createDiffBlocks')
      .mockImplementationOnce(() => {
        throw new Error('Initial deferred diff failure')
      })

    const { doc, flushFrames } = installManualRaf()
    const container = doc.createElement('div')
    const root = createRoot(container as unknown as Element)
    const actionsRef = createRef<ApplyViewActions>()

    await act(async () => {
      root.render(
        <ApplyViewRoot
          ref={actionsRef}
          state={{ file, originalContent, newContent }}
          close={jest.fn()}
        />,
      )
      await flushMicrotasks()
    })

    const findButtonByLabel = (label: string) =>
      findNodes(
        container,
        (n) =>
          n.nodeName === 'BUTTON' && n.getAttribute('aria-label') === label,
      )[0]

    expect(container.textContent).toContain('Computing diff...')

    expect(() => {
      act(() => {
        flushFrames()
      })
    }).not.toThrow()

    expect(createDiffBlocksSpy).toHaveBeenCalledTimes(1)
    expect(container.textContent).not.toContain('Computing diff...')
    expect(getReactProps(findButtonByLabel('Reload diff')).disabled).toBe(false)
    // Accept and Overwrite anyway stay disabled because no diff has committed yet
    expect(getReactProps(findButtonByLabel('Accept changes')).disabled).toBe(
      true,
    )
    expect(getReactProps(findButtonByLabel('Overwrite anyway')).disabled).toBe(
      true,
    )
    await act(async () => {
      actionsRef.current?.acceptAll()
      await flushMicrotasks()
    })
    expect(mockApp.vault.modify).not.toHaveBeenCalled()
    expect(consoleErrorSpy).toHaveBeenCalledWith(
      'Failed to compute diff',
      expect.any(Error),
    )
    expect(Notice).toHaveBeenCalledWith('Failed to compute diff.')

    // Retrying via Reload diff commits the diff and enables Accept
    await act(async () => {
      await clickNode(findButtonByLabel('Reload diff'))
      await flushMicrotasks()
    })
    act(() => {
      flushFrames()
    })

    expect(createDiffBlocksSpy).toHaveBeenCalledTimes(2)
    expect(getReactProps(findButtonByLabel('Accept changes')).disabled).toBe(
      false,
    )

    act(() => {
      root.unmount()
    })
  })
})
