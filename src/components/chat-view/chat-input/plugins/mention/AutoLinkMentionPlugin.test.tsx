import { useLexicalComposerContext } from '@lexical/react/LexicalComposerContext'
import { COMMAND_PRIORITY_LOW, PASTE_COMMAND, TextNode } from 'lexical'
import { Platform } from 'obsidian'
import { act } from 'react'
import { Root, createRoot } from 'react-dom/client'

import AutoLinkMentionPlugin from './AutoLinkMentionPlugin'

jest.mock('@lexical/react/LexicalComposerContext', () => ({
  useLexicalComposerContext: jest.fn(),
}))

const mockUseLexicalComposerContext = useLexicalComposerContext as jest.Mock

class NodeShim {
  nodeType: number
  nodeName: string
  tagName?: string
  nodeValue: string | null = null
  childNodes: NodeShim[] = []
  parentNode: NodeShim | null = null
  ownerDocument: DocumentShim | null = null
  style: Record<string, string> = {}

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

describe('AutoLinkMentionPlugin', () => {
  const originalIsDesktop = Platform.isDesktop
  let root: Root

  beforeEach(() => {
    const doc = installDomShim()
    const container = doc.createElement('div') as unknown as HTMLElement
    root = createRoot(container)
    mockUseLexicalComposerContext.mockReset()
  })

  afterEach(() => {
    Platform.isDesktop = originalIsDesktop
    act(() => {
      root.unmount()
    })
  })

  it('registers paste and text-node transform listeners on desktop and cleans them up on unmount', () => {
    Platform.isDesktop = true
    const unregisterPaste = jest.fn()
    const unregisterTransform = jest.fn()
    const mockEditor = {
      registerCommand: jest.fn().mockReturnValue(unregisterPaste),
      registerNodeTransform: jest.fn().mockReturnValue(unregisterTransform),
    }
    mockUseLexicalComposerContext.mockReturnValue([mockEditor])

    act(() => {
      root.render(<AutoLinkMentionPlugin />)
    })

    expect(mockEditor.registerCommand).toHaveBeenCalledWith(
      PASTE_COMMAND,
      expect.any(Function),
      COMMAND_PRIORITY_LOW,
    )
    expect(mockEditor.registerNodeTransform).toHaveBeenCalledWith(
      TextNode,
      expect.any(Function),
    )
    expect(unregisterPaste).not.toHaveBeenCalled()
    expect(unregisterTransform).not.toHaveBeenCalled()

    act(() => {
      root.unmount()
    })

    expect(unregisterPaste).toHaveBeenCalledTimes(1)
    expect(unregisterTransform).toHaveBeenCalledTimes(1)
  })

  it('does not register URL auto-linking listeners on mobile', () => {
    Platform.isDesktop = false
    const mockEditor = {
      registerCommand: jest.fn(),
      registerNodeTransform: jest.fn(),
    }
    mockUseLexicalComposerContext.mockReturnValue([mockEditor])

    act(() => {
      root.render(<AutoLinkMentionPlugin />)
    })

    expect(mockEditor.registerCommand).not.toHaveBeenCalled()
    expect(mockEditor.registerNodeTransform).not.toHaveBeenCalled()
  })
})
