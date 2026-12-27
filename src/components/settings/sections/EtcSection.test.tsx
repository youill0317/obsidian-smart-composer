import { App, Notice } from 'obsidian'
import { act, useEffect } from 'react'
import { Root, createRoot } from 'react-dom/client'

import SmartComposerPlugin from '../../../main'
import { smartComposerSettingsSchema } from '../../../settings/schema/setting.types'

import {
  EtcSection,
  RESET_SETTINGS_CONFIRM_MESSAGE,
  buildResetSettingsConfirmOptions,
} from './EtcSection'

type MockButtonRecord = {
  onClick: () => void | Promise<void>
}

const mockButtons = new Map<string, MockButtonRecord>()

jest.mock('../../../contexts/settings-context', () => ({
  useSettings: jest.fn(() => ({
    settings: smartComposerSettingsSchema.parse({}),
    setSettings: jest.fn(),
  })),
}))

jest.mock('../../common/ObsidianSetting', () => ({
  ObsidianSetting: ({ children }: { children?: React.ReactNode }) => (
    <div>{children}</div>
  ),
}))

jest.mock('../../common/ObsidianButton', () => ({
  ObsidianButton: ({
    text,
    onClick,
  }: {
    text?: string
    onClick: () => void | Promise<void>
  }) => {
    if (text) {
      mockButtons.set(text, { onClick })
    }
    useEffect(() => {
      return () => {
        if (text) mockButtons.delete(text)
      }
    }, [text])
    return <div>{text}</div>
  },
}))

jest.mock('../../modals/ConfirmModal', () => ({
  ConfirmModal: class ConfirmModal {
    open = jest.fn()
  },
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
  className = ''
  textContent = ''

  constructor(nodeType: number, nodeName: string) {
    this.nodeType = nodeType
    this.nodeName = nodeName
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
    if (name === 'class') this.className = value
  }

  removeAttribute(name: string) {
    if (name === 'class') this.className = ''
  }

  addEventListener() {}
  removeEventListener() {}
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

describe('EtcSection', () => {
  const mockNotice = Notice as unknown as jest.Mock
  const globals = globalThis as Record<string, unknown>
  let previousDocument: unknown
  let previousWindow: unknown
  let previousNode: unknown
  let previousElement: unknown
  let previousHTMLElement: unknown
  let previousHTMLIFrameElement: unknown
  let previousActEnv: unknown
  let previousNavigator: unknown
  let root: Root | null = null

  beforeEach(() => {
    jest.clearAllMocks()
    mockButtons.clear()

    previousDocument = globals.document
    previousWindow = globals.window
    previousNode = globals.Node
    previousElement = globals.Element
    previousHTMLElement = globals.HTMLElement
    previousHTMLIFrameElement = globals.HTMLIFrameElement
    previousActEnv = globals.IS_REACT_ACT_ENVIRONMENT
    previousNavigator = globals.navigator

    const doc = new DocumentShim()
    globals.document = doc
    globals.window = globalThis
    globals.Node = NodeShim
    globals.Element = NodeShim
    globals.HTMLElement = NodeShim
    globals.HTMLIFrameElement = class HTMLIFrameElementShim extends NodeShim {}
    globals.IS_REACT_ACT_ENVIRONMENT = true
  })

  afterEach(async () => {
    if (root) {
      await act(async () => {
        root?.unmount()
      })
      root = null
    }
    globals.document = previousDocument
    globals.window = previousWindow
    globals.Node = previousNode
    globals.Element = previousElement
    globals.HTMLElement = previousHTMLElement
    globals.HTMLIFrameElement = previousHTMLIFrameElement
    globals.IS_REACT_ACT_ENVIRONMENT = previousActEnv
    globals.navigator = previousNavigator
  })

  it('warns about Keychain credentials and custom configurations before resetting settings', async () => {
    const onConfirm = jest.fn().mockResolvedValue(undefined)
    const options = buildResetSettingsConfirmOptions(onConfirm)

    expect(options.title).toBe('Reset settings')
    expect(options.ctaText).toBe('Reset')
    expect(options.busyText).toBe('Resetting...')
    expect(options.successNotice).toBe('Settings have been reset to defaults')
    expect(options.errorMessage).toBe('Failed to reset settings')
    expect(options.message).toBe(RESET_SETTINGS_CONFIRM_MESSAGE)
    expect(options.message).toContain('Keychain API keys')
    expect(options.message).toContain('OAuth tokens')
    expect(options.message).toContain('Custom providers')
    expect(options.message).toContain('custom models')
    expect(options.message).toContain('MCP servers')
    expect(options.message).toContain('CLI connections')

    const result = options.onConfirm()
    expect(onConfirm).toHaveBeenCalledTimes(1)
    await expect(result).resolves.toBeUndefined()
  })

  it('catches clipboard errors in handleCopyDiagnostics and shows an actionable Notice', async () => {
    const consoleErrorSpy = jest
      .spyOn(console, 'error')
      .mockImplementation(() => {})
    const writeText = jest
      .fn()
      .mockRejectedValue(new Error('Clipboard permission denied'))
    globals.navigator = { clipboard: { writeText } }

    const doc = globals.document as DocumentShim
    const container = doc.createElement('div')
    doc.body.appendChild(container)
    root = createRoot(container as unknown as HTMLElement)

    const plugin = {
      manifest: { version: '1.4.0' },
    } as SmartComposerPlugin

    await act(async () => {
      root?.render(<EtcSection app={{} as App} plugin={plugin} />)
    })

    const copyButton = mockButtons.get('Copy Diagnostics')
    expect(copyButton).toBeDefined()

    await act(async () => {
      await copyButton?.onClick()
    })

    expect(writeText).toHaveBeenCalledTimes(1)
    expect(consoleErrorSpy).toHaveBeenCalled()
    expect(mockNotice).toHaveBeenCalledWith(
      'Failed to copy diagnostics to clipboard. Please use Export Diagnostics instead.',
    )

    consoleErrorSpy.mockRestore()
  })
})
