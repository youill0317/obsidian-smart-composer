import { ReactNode, act } from 'react'
import { createRoot } from 'react-dom/client'

import { AssistantToolMessageGroup } from '../../types/chat'

import AssistantToolMessageGroupActions from './AssistantToolMessageGroupActions'

jest.mock('../../contexts/app-context', () => ({
  useApp: () => ({
    vault: {
      getFileByPath: () => null,
      cachedRead: jest.fn(),
    },
    workspace: {
      getLeavesOfType: () => [],
    },
  }),
}))

jest.mock('./LLMResponseInfoPopover', () => ({
  __esModule: true,
  default: () => <button type="button" aria-label="Info" />,
}))

jest.mock('./ToolMessage', () => ({
  __esModule: true,
  default: () => null,
  getToolMessageContent: () => '',
}))

jest.mock('@radix-ui/react-tooltip', () => ({
  Provider: ({ children }: { children: ReactNode }) => <>{children}</>,
  Root: ({ children }: { children: ReactNode }) => <>{children}</>,
  Trigger: ({ children }: { children: ReactNode }) => <>{children}</>,
  Portal: ({ children }: { children: ReactNode }) => <>{children}</>,
  Content: ({ children }: { children: ReactNode }) => (
    <span className="smtcmp-tooltip-content">{children}</span>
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

  addEventListener() {}
  removeEventListener() {}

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
    if (predicate(node)) results.push(node)
    for (const child of node.childNodes) walk(child)
  }
  walk(root)
  return results
}

function invokeReactOnClick(node: NodeShim) {
  const reactPropsKey = Object.keys(node).find((key) =>
    key.startsWith('__reactProps$'),
  )
  if (!reactPropsKey) throw new Error('No React props found')
  const props = (node as unknown as Record<string, unknown>)[reactPropsKey] as {
    onClick?: () => void
  }
  props.onClick?.()
}

describe('AssistantToolMessageGroupActions', () => {
  beforeEach(() => {
    jest.useFakeTimers()
  })

  afterEach(() => {
    jest.useRealTimers()
  })

  it('formats assistant content without smtcmp_block tags on Insert at cursor and Create new note', async () => {
    const doc = installDomShim()
    const container = doc.createElement('div')
    const root = createRoot(container as unknown as HTMLElement)

    const onInsertAtCursor = jest.fn<boolean, [string]>(() => true)
    const onCreateNote = jest
      .fn<Promise<boolean>, [string]>()
      .mockResolvedValue(true)
    const messages: AssistantToolMessageGroup = [
      {
        role: 'assistant',
        id: 'm1',
        content: [
          '<think>hidden</think>',
          '# Draft Title',
          '<smtcmp_block language="ts">const a = 1</smtcmp_block>',
        ].join('\n'),
      },
    ]

    await act(async () => {
      root.render(
        <AssistantToolMessageGroupActions
          messages={messages}
          onInsertAtCursor={onInsertAtCursor}
          onCreateNote={onCreateNote}
        />,
      )
    })

    const insertButton = findNodes(
      container,
      (node) =>
        node.tagName === 'BUTTON' &&
        node.getAttribute('aria-label') === 'Insert at cursor',
    )[0]
    const createNoteButton = findNodes(
      container,
      (node) =>
        node.tagName === 'BUTTON' &&
        node.getAttribute('aria-label') === 'Create new note',
    )[0]

    expect(insertButton).toBeDefined()
    expect(createNoteButton).toBeDefined()

    await act(async () => {
      invokeReactOnClick(insertButton)
      await Promise.resolve()
    })

    expect(onInsertAtCursor).toHaveBeenCalledTimes(1)
    const insertedText = onInsertAtCursor.mock.calls[0][0]
    expect(insertedText).not.toContain('<smtcmp_block')
    expect(insertedText).not.toContain('hidden')
    expect(insertedText).toContain('# Draft Title')
    expect(insertedText).toContain('```ts\nconst a = 1\n```')
    expect(insertButton.getAttribute('aria-label')).toBe('Inserted at cursor')

    await act(async () => {
      invokeReactOnClick(createNoteButton)
      await Promise.resolve()
    })

    expect(onCreateNote).toHaveBeenCalledWith(insertedText)
    expect(createNoteButton.getAttribute('aria-label')).toBe('Note created')

    act(() => {
      jest.runAllTimers()
    })
    expect(insertButton.getAttribute('aria-label')).toBe('Insert at cursor')
    expect(createNoteButton.getAttribute('aria-label')).toBe('Create new note')

    await act(async () => {
      root.unmount()
    })
  })
})
