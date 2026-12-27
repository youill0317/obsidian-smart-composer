import { App, Notice } from 'obsidian'
import { act } from 'react'

import { ConfirmModal, confirmAsync, formatConfirmError } from './ConfirmModal'

type ListenerEntry = {
  listener: (event: EventShim) => void
  capture: boolean
}

class EventShim {
  type: string
  bubbles: boolean
  cancelable: boolean
  target: NodeShim | null = null
  currentTarget: NodeShim | null = null
  defaultPrevented = false
  propagationStopped = false

  constructor(
    type: string,
    init?: { bubbles?: boolean; cancelable?: boolean },
  ) {
    this.type = type
    this.bubbles = init?.bubbles ?? true
    this.cancelable = init?.cancelable ?? true
  }

  preventDefault() {
    this.defaultPrevented = true
  }

  stopPropagation() {
    this.propagationStopped = true
  }
}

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
  disabled = false
  private _textContent = ''
  private listeners = new Map<string, ListenerEntry[]>()

  constructor(nodeType: number, nodeName: string) {
    this.nodeType = nodeType
    this.nodeName = nodeName
  }

  get textContent(): string {
    if (this.nodeType === 3) return this.nodeValue ?? ''
    if (this.childNodes.length === 0) return this._textContent
    return this.childNodes.map((child) => child.textContent).join('')
  }

  set textContent(value: string) {
    this._textContent = value
    this.childNodes = []
  }

  setText(value: string) {
    this.textContent = value
  }

  empty() {
    for (const child of this.childNodes) {
      child.parentNode = null
    }
    this.childNodes = []
    this._textContent = ''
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

  setAttribute(name: string, value: string) {
    this.attributes.set(name, value)
    if (name === 'class') this.className = value
    if (name === 'disabled') this.disabled = true
  }

  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null
  }

  removeAttribute(name: string) {
    this.attributes.delete(name)
    if (name === 'class') this.className = ''
    if (name === 'disabled') this.disabled = false
  }

  addEventListener(
    type: string,
    listener: (event: EventShim) => void,
    options?: boolean | { capture?: boolean },
  ) {
    const capture =
      typeof options === 'boolean' ? options : Boolean(options?.capture)
    const entries = this.listeners.get(type) ?? []
    entries.push({ listener, capture })
    this.listeners.set(type, entries)
  }

  removeEventListener(
    type: string,
    listener: (event: EventShim) => void,
    options?: boolean | { capture?: boolean },
  ) {
    const capture =
      typeof options === 'boolean' ? options : Boolean(options?.capture)
    const entries = this.listeners.get(type)
    if (!entries) return
    this.listeners.set(
      type,
      entries.filter(
        (entry) => entry.listener !== listener || entry.capture !== capture,
      ),
    )
  }

  dispatchEvent(event: EventShim): boolean {
    if (this.disabled && event.type === 'click') {
      return false
    }
    event.target = this
    const path: NodeShim[] = [this]
    let current = this.parentNode
    while (current) {
      path.push(current)
      current = current.parentNode
    }

    for (let i = path.length - 1; i >= 0; i -= 1) {
      if (event.propagationStopped) break
      const node = path[i]
      event.currentTarget = node
      for (const entry of node.listeners.get(event.type) ?? []) {
        if (entry.capture) {
          entry.listener(event)
        }
      }
    }

    for (let i = 0; i < path.length; i += 1) {
      if (event.propagationStopped) break
      const node = path[i]
      event.currentTarget = node
      for (const entry of node.listeners.get(event.type) ?? []) {
        if (!entry.capture) {
          entry.listener(event)
        }
      }
      if (!event.bubbles) break
    }

    return !event.defaultPrevented
  }
}

class DocumentShim extends NodeShim {
  body: NodeShim
  activeElement: NodeShim
  defaultView: typeof globalThis

  constructor() {
    super(9, '#document')
    this.body = new NodeShim(1, 'BODY')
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

const openedModals: Array<{
  isOpen: boolean
  titleEl: NodeShim
  contentEl: NodeShim
  close: () => void
  onClose: () => void
}> = []

jest.mock(
  'obsidian',
  () => {
    class MockModal {
      app: App
      titleEl: NodeShim
      contentEl: NodeShim
      isOpen = false

      constructor(app: App) {
        this.app = app
        const doc = globalThis.document as unknown as DocumentShim
        this.titleEl = doc.createElement('div')
        this.contentEl = doc.createElement('div')
      }

      open() {
        this.isOpen = true
        const doc = globalThis.document as unknown as DocumentShim
        doc.body.appendChild(this.contentEl)
        openedModals.push(this)
        this.onOpen()
      }

      close() {
        if (!this.isOpen) return
        this.isOpen = false
        this.onClose()
        if (this.contentEl.parentNode) {
          this.contentEl.parentNode.removeChild(this.contentEl)
        }
      }

      onOpen() {}
      onClose() {}
    }

    return {
      App: jest.fn(),
      Modal: MockModal,
      Notice: jest.fn(() => ({
        setMessage: jest.fn(),
        hide: jest.fn(),
      })),
    }
  },
  { virtual: true },
)

function findNodes(
  root: NodeShim,
  predicate: (node: NodeShim) => boolean,
): NodeShim[] {
  const results: NodeShim[] = []
  if (predicate(root)) {
    results.push(root)
  }
  for (const child of root.childNodes) {
    results.push(...findNodes(child, predicate))
  }
  return results
}

function getButtons(root: NodeShim): {
  confirmButton: NodeShim
  cancelButton: NodeShim
} {
  const buttons = findNodes(root, (node) => node.tagName === 'BUTTON')
  const confirmButton = buttons.find((button) =>
    button.className.split(/\s+/).includes('mod-warning'),
  )
  const cancelButton = buttons.find((button) =>
    button.className.split(/\s+/).includes('mod-cancel'),
  )
  if (!confirmButton || !cancelButton) {
    throw new Error('Expected confirm and cancel buttons to be rendered')
  }
  return { confirmButton, cancelButton }
}

function createDeferred<T = void>() {
  let resolve: (value: T) => void = () => {}
  let reject: (reason?: unknown) => void = () => {}
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function clickNode(node: NodeShim) {
  node.dispatchEvent(new EventShim('click', { bubbles: true }))
}

describe('ConfirmModal', () => {
  const mockNotice = Notice as unknown as jest.Mock
  const globals = globalThis as Record<string, unknown>
  let previousDocument: unknown
  let previousWindow: unknown
  let previousNode: unknown
  let previousElement: unknown
  let previousHTMLElement: unknown
  let previousHTMLIFrameElement: unknown
  let previousActEnv: unknown

  beforeEach(() => {
    jest.clearAllMocks()
    openedModals.length = 0

    previousDocument = globals.document
    previousWindow = globals.window
    previousNode = globals.Node
    previousElement = globals.Element
    previousHTMLElement = globals.HTMLElement
    previousHTMLIFrameElement = globals.HTMLIFrameElement
    previousActEnv = globals.IS_REACT_ACT_ENVIRONMENT

    const doc = new DocumentShim()
    globals.document = doc
    globals.window = globalThis
    globals.Node = NodeShim
    globals.Element = NodeShim
    globals.HTMLElement = NodeShim
    globals.HTMLIFrameElement = class HTMLIFrameElementShim extends NodeShim {}
    globals.IS_REACT_ACT_ENVIRONMENT = true
  })

  afterEach(() => {
    globals.document = previousDocument
    globals.window = previousWindow
    globals.Node = previousNode
    globals.Element = previousElement
    globals.HTMLElement = previousHTMLElement
    globals.HTMLIFrameElement = previousHTMLIFrameElement
    globals.IS_REACT_ACT_ENVIRONMENT = previousActEnv
  })

  it('disables buttons, shows busy label, blocks close while pending, and closes with Notice on resolve', async () => {
    const deferred = createDeferred()
    const onConfirm = jest.fn(() => deferred.promise)
    const onCancel = jest.fn()

    const modal = new ConfirmModal({} as App, {
      title: 'Delete Provider',
      message: 'Delete this provider?',
      ctaText: 'Delete',
      busyText: 'Deleting...',
      successNotice: 'Deleted provider "custom"',
      onConfirm,
      onCancel,
    })

    await act(async () => {
      modal.open()
    })

    const contentEl = modal.contentEl as unknown as NodeShim
    const { confirmButton, cancelButton } = getButtons(contentEl)

    expect(confirmButton.textContent).toBe('Delete')
    expect(confirmButton.disabled).toBe(false)
    expect(cancelButton.disabled).toBe(false)

    await act(async () => {
      clickNode(confirmButton)
    })

    expect(onConfirm).toHaveBeenCalledTimes(1)
    expect(confirmButton.disabled).toBe(true)
    expect(cancelButton.disabled).toBe(true)
    expect(confirmButton.textContent).toBe('Deleting...')
    expect(confirmButton.getAttribute('aria-busy')).toBe('true')
    expect(openedModals[0].isOpen).toBe(true)

    // Duplicate confirm clicks, cancel clicks, and Escape/backdrop close are ignored while pending.
    await act(async () => {
      clickNode(confirmButton)
      clickNode(cancelButton)
      modal.close()
    })

    expect(onConfirm).toHaveBeenCalledTimes(1)
    expect(onCancel).not.toHaveBeenCalled()
    expect(openedModals[0].isOpen).toBe(true)

    await act(async () => {
      deferred.resolve()
      await deferred.promise
    })

    expect(openedModals[0].isOpen).toBe(false)
    expect(mockNotice).toHaveBeenCalledWith('Deleted provider "custom"')
  })

  it('catches rejection, logs error, shows inline alert, re-enables buttons, and allows retry', async () => {
    const consoleErrorSpy = jest
      .spyOn(console, 'error')
      .mockImplementation(() => {})
    const firstAttempt = createDeferred()
    const secondAttempt = createDeferred()
    const onConfirm = jest
      .fn<Promise<void>, []>()
      .mockImplementationOnce(() => firstAttempt.promise)
      .mockImplementationOnce(() => secondAttempt.promise)

    const modal = new ConfirmModal({} as App, {
      title: 'Delete Embedding Model',
      message: 'Delete this model?',
      ctaText: 'Delete',
      busyText: 'Deleting...',
      successNotice: 'Deleted embedding model "test"',
      errorMessage: 'Failed to delete embedding model "test"',
      onConfirm,
    })

    await act(async () => {
      modal.open()
    })

    const contentEl = modal.contentEl as unknown as NodeShim
    const { confirmButton, cancelButton } = getButtons(contentEl)

    await act(async () => {
      clickNode(confirmButton)
    })

    await act(async () => {
      firstAttempt.reject(new Error('Vector store write failed'))
      await Promise.resolve()
    })

    expect(consoleErrorSpy).toHaveBeenCalled()
    expect(openedModals[0].isOpen).toBe(true)
    expect(confirmButton.disabled).toBe(false)
    expect(cancelButton.disabled).toBe(false)
    expect(confirmButton.textContent).toBe('Delete')
    expect(mockNotice).not.toHaveBeenCalled()

    const alerts = findNodes(
      contentEl,
      (node) => node.getAttribute('role') === 'alert',
    )
    expect(alerts).toHaveLength(1)
    expect(alerts[0].textContent).toContain(
      'Failed to delete embedding model "test"',
    )
    expect(alerts[0].textContent).toContain('Vector store write failed')
    expect(alerts[0].textContent).toContain('Please try again.')

    // Retry clears the error, re-enters busy state, and closes on success.
    await act(async () => {
      clickNode(confirmButton)
    })

    expect(onConfirm).toHaveBeenCalledTimes(2)
    expect(confirmButton.disabled).toBe(true)
    expect(
      findNodes(contentEl, (node) => node.getAttribute('role') === 'alert'),
    ).toHaveLength(0)

    await act(async () => {
      secondAttempt.resolve()
      await secondAttempt.promise
    })

    expect(openedModals[0].isOpen).toBe(false)
    expect(mockNotice).toHaveBeenCalledWith('Deleted embedding model "test"')

    consoleErrorSpy.mockRestore()
  })

  it('allows closing or cancelling after a rejected async action', async () => {
    const consoleErrorSpy = jest
      .spyOn(console, 'error')
      .mockImplementation(() => {})
    const onCancel = jest.fn()

    const deferred = createDeferred()
    const modal = new ConfirmModal({} as App, {
      title: 'Reset settings',
      message: 'Reset all settings?',
      ctaText: 'Reset',
      errorMessage: 'Failed to reset settings',
      onConfirm: () => deferred.promise,
      onCancel,
    })

    await act(async () => {
      modal.open()
    })

    const contentEl = modal.contentEl as unknown as NodeShim
    const { confirmButton, cancelButton } = getButtons(contentEl)

    await act(async () => {
      clickNode(confirmButton)
      deferred.reject({ code: 500 })
      await Promise.resolve()
    })

    const alerts = findNodes(
      contentEl,
      (node) => node.getAttribute('role') === 'alert',
    )
    expect(alerts).toHaveLength(1)
    expect(alerts[0].textContent).toBe(
      'Failed to reset settings. Please try again.',
    )

    await act(async () => {
      clickNode(cancelButton)
    })

    expect(onCancel).toHaveBeenCalledTimes(1)
    expect(openedModals[0].isOpen).toBe(false)

    consoleErrorSpy.mockRestore()
  })

  it('keeps confirmAsync backward compatible for confirm, cancel, and dismiss', async () => {
    // Confirm
    let confirmPromise!: Promise<boolean>
    await act(async () => {
      confirmPromise = confirmAsync({} as App, {
        title: 'Overwrite file',
        message: 'Overwrite existing note?',
        ctaText: 'Overwrite',
      })
    })
    const firstModal = openedModals[0]
    await act(async () => {
      clickNode(getButtons(firstModal.contentEl).confirmButton)
    })
    await expect(confirmPromise).resolves.toBe(true)

    // Cancel
    let cancelPromise!: Promise<boolean>
    await act(async () => {
      cancelPromise = confirmAsync({} as App, {
        title: 'Overwrite file',
        message: 'Overwrite existing note?',
      })
    })
    const secondModal = openedModals[1]
    await act(async () => {
      clickNode(getButtons(secondModal.contentEl).cancelButton)
    })
    await expect(cancelPromise).resolves.toBe(false)

    // Dismiss (Esc / backdrop)
    let dismissPromise!: Promise<boolean>
    await act(async () => {
      dismissPromise = confirmAsync({} as App, {
        title: 'Overwrite file',
        message: 'Overwrite existing note?',
      })
    })
    const thirdModal = openedModals[2]
    await act(async () => {
      thirdModal.close()
      await new Promise((resolve) => setTimeout(resolve, 10))
    })
    await expect(dismissPromise).resolves.toBe(false)
  })

  it('formats plain-language error messages without raw object serialization', () => {
    expect(
      formatConfirmError(new Error('Permission denied'), 'Failed to save'),
    ).toBe('Failed to save: Permission denied. Please try again.')
    expect(formatConfirmError({ unexpected: true }, 'Failed to save')).toBe(
      'Failed to save. Please try again.',
    )
    expect(formatConfirmError(null)).toBe(
      'Something went wrong. Please try again.',
    )
  })
})
