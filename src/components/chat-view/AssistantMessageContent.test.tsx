import { MarkdownRenderer } from 'obsidian'
import { act } from 'react'
import { createRoot } from 'react-dom/client'

import AssistantMessageContent from './AssistantMessageContent'

jest.mock('../../contexts/app-context', () => ({
  useApp: () => ({
    workspace: {
      getActiveFile: () => ({ path: 'active.md' }),
      openLinkText: jest.fn(),
      trigger: jest.fn(),
    },
    vault: {
      getAbstractFileByPath: () => null,
    },
  }),
}))

jest.mock('../../contexts/chat-view-context', () => ({
  useChatView: () => ({}),
}))

jest.mock('../../contexts/dark-mode-context', () => ({
  useDarkModeContext: () => ({ isDarkMode: false }),
}))

jest.mock('./SyntaxHighlighterWrapper', () => ({
  MemoizedSyntaxHighlighterWrapper: ({ children }: { children: string }) => (
    <pre>{children}</pre>
  ),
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
  innerHTML = ''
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

  querySelectorAll() {
    return []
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

function findNodes(
  root: NodeShim,
  predicate: (node: NodeShim) => boolean,
): NodeShim[] {
  const results: NodeShim[] = []
  const walk = (node: NodeShim) => {
    if (predicate(node)) {
      results.push(node)
    }
    for (const child of node.childNodes) {
      walk(child)
    }
  }
  walk(root)
  return results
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
  if (!props.onClick) {
    throw new Error(`No onClick handler found on node ${node.nodeName}`)
  }
  props.onClick()
}

describe('AssistantMessageContent markdown neutralization', () => {
  let renderSpy: jest.SpyInstance

  beforeEach(() => {
    renderSpy = jest
      .spyOn(MarkdownRenderer, 'render')
      .mockResolvedValue(undefined)
    renderSpy.mockClear()
  })

  afterEach(() => {
    renderSpy.mockRestore()
  })

  it('neutralizes executable fences and inline $= across assistant text, smtcmp_block preview, and reasoning panel while preserving raw Apply content', async () => {
    const doc = installDomShim()
    const container = doc.createElement('div')
    doc.body.appendChild(container)
    const root = createRoot(container as unknown as HTMLElement)

    const rawSmtcmpBlock =
      '```js-engine\nconsole.log("SMTCMP_PREVIEW_MARKER")\n```'
    const llmOutput = [
      '<think>\n```dataviewjs\ndv.span("REASONING_RENDER_MARKER")\n```\n</think>',
      '```dataviewjs\ndv.span("CHAT_RENDER_MARKER")\n```',
      'Inline result: `$=dv.span("INLINE_RENDER_MARKER")`',
      `<smtcmp_block filename="note.md">\n${rawSmtcmpBlock}\n</smtcmp_block>`,
    ].join('\n\n')

    const handleApply = jest.fn()

    await act(async () => {
      root.render(
        <AssistantMessageContent
          messageId="msg-1"
          content={llmOutput}
          handleApply={handleApply}
          onCancelApply={jest.fn()}
          applyingBlockId={null}
        />,
      )
    })

    // Expand the Reasoning disclosure panel so its ObsidianMarkdown renders too.
    const reasoningButtons = findNodes(
      container,
      (node) =>
        node.tagName === 'BUTTON' && node.textContent.includes('Reasoning'),
    )
    expect(reasoningButtons).toHaveLength(1)

    await act(async () => {
      invokeReactOnClick(reasoningButtons[0])
    })

    const renderedMarkdowns = renderSpy.mock.calls.map(
      (call: unknown[]) => call[1] as string,
    )

    // Verify all three rendering paths reached MarkdownRenderer.render:
    // 1. Assistant text (CHAT_RENDER_MARKER + INLINE_RENDER_MARKER)
    // 2. smtcmp_block preview (SMTCMP_PREVIEW_MARKER)
    // 3. Expanded Reasoning panel (REASONING_RENDER_MARKER)
    const joinedRendered = renderedMarkdowns.join('\n')
    expect(joinedRendered).toContain('CHAT_RENDER_MARKER')
    expect(joinedRendered).toContain('INLINE_RENDER_MARKER')
    expect(joinedRendered).toContain('SMTCMP_PREVIEW_MARKER')
    expect(joinedRendered).toContain('REASONING_RENDER_MARKER')

    const executableFenceRe =
      /(^|\n)[ \t]*(?:`{3,}|~{3,})[ \t]*(dataviewjs|js-engine)(?![\w-])/i
    const inlineDataviewRe = /`[ \t]*\$=/

    for (const markdown of renderedMarkdowns) {
      expect(executableFenceRe.test(markdown)).toBe(false)
      expect(inlineDataviewRe.test(markdown)).toBe(false)
    }

    // Verify Apply still receives the unmodified raw smtcmp_block content.
    const applyButtons = findNodes(
      container,
      (node) =>
        node.tagName === 'BUTTON' &&
        node.getAttribute('aria-label') === 'Apply',
    )
    expect(applyButtons.length).toBeGreaterThanOrEqual(1)

    await act(async () => {
      invokeReactOnClick(applyButtons[0])
    })

    expect(handleApply).toHaveBeenCalledWith({
      messageId: 'msg-1',
      blockId: 'msg-1:2',
      blockToApply: rawSmtcmpBlock,
      filename: 'note.md',
    })

    await act(async () => {
      root.unmount()
    })
  })
})
