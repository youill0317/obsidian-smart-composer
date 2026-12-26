import { TFile } from 'obsidian'
import { act } from 'react'
import { createRoot } from 'react-dom/client'

import { ApplyViewState } from '../../ApplyView'
import * as diffModule from '../../utils/chat/diff'

import ApplyViewRoot from './ApplyViewRoot'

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
    if (k === 'class') {
      this.className = ''
    }
    this.attributes.delete(k)
  }

  addEventListener(type: string, fn: (...args: unknown[]) => void) {
    ;(this._listeners[type] ||= []).push(fn)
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

describe('ApplyViewRoot per-change undo', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    vaultListeners = {}
    vaultFiles = {}
    fileContents = {}
  })

  afterEach(() => {
    jest.restoreAllMocks()
  })

  it('allows undoing resolved hunks and restores pending diff controls and navigation', async () => {
    const originalContent = [
      '# Note',
      'First original paragraph.',
      'Middle unchanged section.',
      'Second original paragraph.',
    ].join('\n')

    const newContent = [
      '# Note',
      'First incoming paragraph.',
      'Middle unchanged section.',
      'Second incoming paragraph.',
    ].join('\n')

    const file = makeTFile('notes/undo.md')
    vaultFiles = { 'notes/undo.md': file }
    fileContents = { 'notes/undo.md': originalContent }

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

    const acceptIncomingButtons = findNodes(
      container,
      (n) => n.nodeName === 'BUTTON' && n.classList.contains('smtcmp-accept'),
    )
    expect(acceptIncomingButtons).toHaveLength(2)

    // Resolve first hunk -> shows Undo button and decrements pending diff count
    act(() => {
      clickNode(acceptIncomingButtons[0])
    })

    expect(getNavCounterText()).toContain('1 of 1')
    const undoButtons = findNodes(
      container,
      (n) => n.nodeName === 'BUTTON' && n.classList.contains('smtcmp-undo'),
    )
    expect(undoButtons).toHaveLength(1)
    expect(
      findNodes(
        container,
        (n) => n.nodeName === 'BUTTON' && n.classList.contains('smtcmp-accept'),
      ),
    ).toHaveLength(1)

    // Undo first hunk -> restores pending diff controls and original count
    act(() => {
      clickNode(undoButtons[0])
    })

    expect(getNavCounterText()).toContain('1 of 2')
    expect(
      findNodes(
        container,
        (n) => n.nodeName === 'BUTTON' && n.classList.contains('smtcmp-undo'),
      ),
    ).toHaveLength(0)
    expect(
      findNodes(
        container,
        (n) => n.nodeName === 'BUTTON' && n.classList.contains('smtcmp-accept'),
      ),
    ).toHaveLength(2)

    act(() => {
      root.unmount()
    })
  })

  it('shows a removed note with Undo when a pure deletion is accepted', async () => {
    const originalContent = ['Line 1', 'Deleted line', 'Line 3'].join('\n')
    const newContent = ['Line 1', 'Line 3'].join('\n')

    const file = makeTFile('notes/delete-undo.md')
    vaultFiles = { 'notes/delete-undo.md': file }
    fileContents = { 'notes/delete-undo.md': originalContent }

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

    const acceptIncomingButton = findNodes(
      container,
      (n) => n.nodeName === 'BUTTON' && n.classList.contains('smtcmp-accept'),
    )[0]
    expect(acceptIncomingButton).toBeDefined()

    act(() => {
      clickNode(acceptIncomingButton)
    })

    const removedNote = findNodes(container, (n) =>
      n.classList.contains('smtcmp-diff-block-removed-note'),
    )[0]
    expect(removedNote?.textContent).toBe('Lines removed')

    const undoButton = findNodes(
      container,
      (n) => n.nodeName === 'BUTTON' && n.classList.contains('smtcmp-undo'),
    )[0]
    expect(undoButton).toBeDefined()

    act(() => {
      clickNode(undoButton)
    })

    expect(
      findNodes(container, (n) =>
        n.classList.contains('smtcmp-diff-block-removed-note'),
      ),
    ).toHaveLength(0)
    expect(
      findNodes(
        container,
        (n) => n.nodeName === 'BUTTON' && n.classList.contains('smtcmp-accept'),
      ),
    ).toHaveLength(1)

    act(() => {
      root.unmount()
    })
  })
})
