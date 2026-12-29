import { MarkdownRenderer, TFile } from 'obsidian'
import { act } from 'react'
import { createRoot } from 'react-dom/client'

import { ChatAssistantMessage } from '../../types/chat'

import AssistantMessageContent from './AssistantMessageContent'
import AssistantToolMessageGroupItem from './AssistantToolMessageGroupItem'

const mockGetAbstractFileByPath = jest.fn(
  (_path?: string): TFile | null => null,
)

jest.mock('../../contexts/app-context', () => ({
  useApp: () => ({
    workspace: {
      getActiveFile: () => ({ path: 'active.md' }),
      openLinkText: jest.fn(),
      trigger: jest.fn(),
    },
    vault: {
      getAbstractFileByPath: mockGetAbstractFileByPath,
    },
  }),
}))

jest.mock('../../contexts/chat-view-context', () => ({
  useChatView: () => ({}),
  useOptionalChatView: () => ({}),
}))

jest.mock('../../contexts/settings-context', () => ({
  useSettings: () => ({ settings: {} }),
}))

const mockSyntaxHighlighterRender = jest.fn()

jest.mock('./SyntaxHighlighterWrapper', () => ({
  MemoizedSyntaxHighlighterWrapper: ({
    language,
    isStreaming = false,
    children,
  }: {
    language?: string
    isStreaming?: boolean
    children: string
  }) => {
    mockSyntaxHighlighterRender({ language, isStreaming, children })
    return (
      <pre
        data-testid="syntax-highlighter"
        data-language={language ?? ''}
        data-is-streaming={String(isStreaming)}
      >
        {children}
      </pre>
    )
  },
}))

jest.mock('./AssistantToolMessageGroupActions', () => ({
  __esModule: true,
  default: () => null,
}))

jest.mock('./StreamStats', () => ({
  __esModule: true,
  default: () => null,
}))

jest.mock('./ToolMessage', () => ({
  __esModule: true,
  default: () => null,
}))

jest.mock('./AssistantWorkGroup', () => ({
  __esModule: true,
  default: () => null,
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
    mockSyntaxHighlighterRender.mockClear()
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

describe('AssistantMessageContent streaming and sibling memoization', () => {
  let renderSpy: jest.SpyInstance

  beforeEach(() => {
    renderSpy = jest
      .spyOn(MarkdownRenderer, 'render')
      .mockResolvedValue(undefined)
    renderSpy.mockClear()
    mockSyntaxHighlighterRender.mockClear()
  })

  afterEach(() => {
    renderSpy.mockRestore()
  })

  it('does not re-render completed sibling code blocks while a later block streams and preserves onApply args', async () => {
    const doc = installDomShim()
    const container = doc.createElement('div')
    doc.body.appendChild(container)
    const root = createRoot(container as unknown as HTMLElement)

    const handleApply = jest.fn()
    const onCancelApply = jest.fn()

    const firstBlock =
      '<smtcmp_block filename="first.ts" language="typescript">\nconst a = 1\n</smtcmp_block>'

    // Step 1: First block is closed while still streaming, second block starts streaming.
    const frame1 =
      `${firstBlock}\n\nNext:\n` +
      '<smtcmp_block filename="second.ts" language="typescript">\nconst b = 1'
    await act(async () => {
      root.render(
        <AssistantMessageContent
          messageId="msg-stream"
          content={frame1}
          handleApply={handleApply}
          onCancelApply={onCancelApply}
          applyingBlockId={null}
          isStreaming={true}
        />,
      )
    })

    const countRendersFor = (code: string) =>
      mockSyntaxHighlighterRender.mock.calls.filter(
        (call: [{ children: string }]) => call[0].children === code,
      ).length

    expect(countRendersFor('const a = 1')).toBe(1)

    const preNodesFrame1 = findNodes(
      container,
      (n) => n.getAttribute('data-testid') === 'syntax-highlighter',
    )
    expect(preNodesFrame1).toHaveLength(2)
    expect(preNodesFrame1[0].getAttribute('data-is-streaming')).toBe('false')
    expect(preNodesFrame1[1].getAttribute('data-is-streaming')).toBe('true')

    // Step 2: Stream additional chunks into the second block.
    const frame2 =
      `${firstBlock}\n\nNext:\n` +
      '<smtcmp_block filename="second.ts" language="typescript">\nconst b = 1\nconst c = 2'
    const frame3 =
      `${firstBlock}\n\nNext:\n` +
      '<smtcmp_block filename="second.ts" language="typescript">\nconst b = 1\nconst c = 2\n</smtcmp_block>'

    for (const nextFrame of [frame2, frame3]) {
      await act(async () => {
        root.render(
          <AssistantMessageContent
            messageId="msg-stream"
            content={nextFrame}
            handleApply={handleApply}
            onCancelApply={onCancelApply}
            applyingBlockId={null}
            isStreaming={true}
          />,
        )
      })
    }

    // Completed sibling block must never re-render while later blocks stream.
    expect(countRendersFor('const a = 1')).toBe(1)

    // Once the closing tag arrives on frame3, the second block immediately stops streaming.
    const preNodesFrame3 = findNodes(
      container,
      (n) => n.getAttribute('data-testid') === 'syntax-highlighter',
    )
    expect(preNodesFrame3).toHaveLength(2)
    expect(preNodesFrame3[0].getAttribute('data-is-streaming')).toBe('false')
    expect(preNodesFrame3[1].getAttribute('data-is-streaming')).toBe('false')

    // Clicking Apply on each block still passes the exact blockId, code, and filename.
    const applyButtons = findNodes(
      container,
      (node) =>
        node.tagName === 'BUTTON' &&
        node.getAttribute('aria-label') === 'Apply',
    )
    // Two Apply buttons per code block (header + footer) => 4 total.
    expect(applyButtons).toHaveLength(4)

    await act(async () => {
      invokeReactOnClick(applyButtons[0])
      invokeReactOnClick(applyButtons[2])
    })

    expect(handleApply).toHaveBeenNthCalledWith(1, {
      messageId: 'msg-stream',
      blockId: 'msg-stream:0',
      blockToApply: 'const a = 1',
      filename: 'first.ts',
    })
    expect(handleApply).toHaveBeenNthCalledWith(2, {
      messageId: 'msg-stream',
      blockId: 'msg-stream:2',
      blockToApply: 'const b = 1\nconst c = 2',
      filename: 'second.ts',
    })

    await act(async () => {
      root.unmount()
    })
  })

  it('resets isStreaming to false and highlights a partial block when a stream is aborted', async () => {
    const doc = installDomShim()
    const container = doc.createElement('div')
    doc.body.appendChild(container)
    const root = createRoot(container as unknown as HTMLElement)

    const partialMessage: ChatAssistantMessage = {
      role: 'assistant',
      id: 'assistant-abort-1',
      content:
        'Partial response:\n<smtcmp_block filename="partial.ts" language="typescript">\nconst unfinished = true',
    }

    const onApply = jest.fn()
    const onCancelApply = jest.fn()
    const onToolCallUpdate = jest.fn()

    await act(async () => {
      root.render(
        <AssistantToolMessageGroupItem
          messages={[partialMessage]}
          conversationId="conv-1"
          applyingBlockId={null}
          onApply={onApply}
          onCancelApply={onCancelApply}
          onToolCallUpdate={onToolCallUpdate}
          streamStartedAt={123456}
        />,
      )
    })

    const streamingPre = findNodes(
      container,
      (n) => n.getAttribute('data-testid') === 'syntax-highlighter',
    )
    expect(streamingPre).toHaveLength(1)
    expect(streamingPre[0].getAttribute('data-is-streaming')).toBe('true')
    expect(streamingPre[0].textContent).toBe('const unfinished = true')

    // Aborting the stream clears streamStartedAt.
    await act(async () => {
      root.render(
        <AssistantToolMessageGroupItem
          messages={[partialMessage]}
          conversationId="conv-1"
          applyingBlockId={null}
          onApply={onApply}
          onCancelApply={onCancelApply}
          onToolCallUpdate={onToolCallUpdate}
          streamStartedAt={undefined}
        />,
      )
    })

    const abortedPre = findNodes(
      container,
      (n) => n.getAttribute('data-testid') === 'syntax-highlighter',
    )
    expect(abortedPre).toHaveLength(1)
    expect(abortedPre[0].getAttribute('data-is-streaming')).toBe('false')
    expect(abortedPre[0].textContent).toBe('const unfinished = true')

    await act(async () => {
      root.unmount()
    })
  })

  it('uses active note sourcePath when smtcmp_block filename does not exist and verified target path when it does', async () => {
    const existingFile = Object.create(TFile.prototype) as TFile
    Object.assign(existingFile, { path: 'docs/existing.md' })
    mockGetAbstractFileByPath.mockImplementation((path?: string) =>
      path === 'docs/existing.md' ? existingFile : null,
    )

    const renderSpy = jest
      .spyOn(MarkdownRenderer, 'render')
      .mockResolvedValue(undefined)

    const doc = installDomShim()
    const container = doc.createElement('div')
    doc.body.appendChild(container)
    const root = createRoot(container as unknown as HTMLElement)

    try {
      await act(async () => {
        root.render(
          <AssistantMessageContent
            messageId="assistant-source-path-1"
            content={[
              '<smtcmp_block filename="missing-folder/ghost.md" language="markdown">',
              'See [[./sibling]]',
              '</smtcmp_block>',
              '<smtcmp_block filename="docs/existing.md" language="markdown">',
              'See [[./sibling]]',
              '</smtcmp_block>',
            ].join('\n')}
            handleApply={jest.fn()}
            onCancelApply={jest.fn()}
            applyingBlockId={null}
          />,
        )
      })

      expect(renderSpy).toHaveBeenCalledWith(
        expect.anything(),
        'See [[./sibling]]',
        expect.anything(),
        'active.md',
        expect.anything(),
      )
      expect(renderSpy).toHaveBeenCalledWith(
        expect.anything(),
        'See [[./sibling]]',
        expect.anything(),
        'docs/existing.md',
        expect.anything(),
      )
      expect(renderSpy).not.toHaveBeenCalledWith(
        expect.anything(),
        expect.anything(),
        expect.anything(),
        'missing-folder/ghost.md',
        expect.anything(),
      )
    } finally {
      await act(async () => {
        root.unmount()
      })
      mockGetAbstractFileByPath.mockReset()
      mockGetAbstractFileByPath.mockReturnValue(null)
    }
  })
})
