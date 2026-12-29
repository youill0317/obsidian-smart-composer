import { App, Notice, TFile, TFolder } from 'obsidian'
import { ComponentProps, act } from 'react'
import { createRoot } from 'react-dom/client'

import { ApplyProgressContext, ApplyProgressStore } from './applyProgressStore'
import MarkdownCodeComponent from './MarkdownCodeComponent'

const mockGetAbstractFileByPath = jest.fn()

jest.mock('../../contexts/app-context', () => ({
  useApp: () =>
    ({
      vault: {
        getAbstractFileByPath: mockGetAbstractFileByPath,
      },
    }) as unknown as App,
}))

jest.mock('../common/FileLinkButton', () => ({
  FileLinkButton: ({
    children,
    className,
  }: {
    children: string
    className?: string
  }) => <button className={className}>{children}</button>,
}))

jest.mock('./ObsidianMarkdown', () => ({
  ObsidianMarkdown: ({
    content,
    sourcePath,
  }: {
    content: string
    sourcePath?: string
  }) => (
    <div data-testid="obsidian-markdown" data-source-path={sourcePath ?? ''}>
      {content}
    </div>
  ),
}))

const mockSyntaxHighlighterRender = jest.fn()

jest.mock('./SyntaxHighlighterWrapper', () => ({
  MemoizedSyntaxHighlighterWrapper: ({
    language,
    wrapLines,
    isStreaming = false,
    children,
  }: {
    language?: string
    wrapLines: boolean
    isStreaming?: boolean
    children: string
  }) => {
    mockSyntaxHighlighterRender({ language, wrapLines, isStreaming, children })
    return (
      <pre
        data-testid="syntax-highlighter"
        data-language={language ?? ''}
        data-wrap-lines={String(wrapLines)}
        data-is-streaming={String(isStreaming)}
      >
        {children}
      </pre>
    )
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
    if (k === 'class') {
      this.className = String(v)
    }
    this.attributes.set(k, String(v))
  }

  setAttributeNS(_ns: string | null, k: string, v: string) {
    this.setAttribute(k, v)
  }

  removeAttribute(k: string) {
    if (k === 'class') {
      this.className = ''
    }
    this.attributes.delete(k)
  }

  getAttribute(k: string) {
    if (k === 'class') {
      return this.className || (this.attributes.get(k) ?? null)
    }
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

function hasClass(node: NodeShim, className: string): boolean {
  return node.className.split(/\s+/).includes(className)
}

describe('MarkdownCodeComponent', () => {
  const originalNavigatorDescriptor = Object.getOwnPropertyDescriptor(
    globalThis,
    'navigator',
  )
  let writeTextMock: jest.Mock

  beforeEach(() => {
    writeTextMock = jest.fn().mockResolvedValue(undefined)
    Object.defineProperty(globalThis, 'navigator', {
      value: {
        clipboard: {
          writeText: writeTextMock,
        },
      },
      configurable: true,
      writable: true,
    })
    ;(Notice as jest.Mock).mockClear()
    mockSyntaxHighlighterRender.mockClear()
    mockGetAbstractFileByPath.mockReset()
    mockGetAbstractFileByPath.mockReturnValue(null)
  })

  afterEach(() => {
    jest.useRealTimers()
    jest.restoreAllMocks()
    if (originalNavigatorDescriptor) {
      Object.defineProperty(
        globalThis,
        'navigator',
        originalNavigatorDescriptor,
      )
    } else {
      delete (globalThis as Record<string, unknown>).navigator
    }
  })

  async function mountComponent(
    props: Partial<ComponentProps<typeof MarkdownCodeComponent>> = {},
  ) {
    const doc = installDomShim()
    const container = doc.createElement('div')
    doc.body.appendChild(container)
    const root = createRoot(container as unknown as HTMLElement)

    const defaultProps = {
      blockId: 'msg-1:0',
      onApply: jest.fn(),
      isApplying: false,
      children: '# comment\nprint("hello")',
      ...props,
    }

    await act(async () => {
      root.render(<MarkdownCodeComponent {...defaultProps} />)
    })

    return {
      container,
      root,
      rerender: async (
        nextProps: Partial<ComponentProps<typeof MarkdownCodeComponent>>,
      ) => {
        await act(async () => {
          root.render(
            <MarkdownCodeComponent {...defaultProps} {...nextProps} />,
          )
        })
      },
      unmount: async () => {
        await act(async () => {
          root.unmount()
        })
      },
    }
  }

  describe('default render mode by language', () => {
    it.each(['python', 'typescript', 'json', 'bash'])(
      'renders non-Markdown language "%s" in syntax-highlighted raw view by default',
      async (language) => {
        const { container, unmount } = await mountComponent({
          language,
          filename: 'script.py',
        })

        const syntaxNodes = findNodes(
          container,
          (n) => n.getAttribute('data-testid') === 'syntax-highlighter',
        )
        const markdownNodes = findNodes(
          container,
          (n) => n.getAttribute('data-testid') === 'obsidian-markdown',
        )
        expect(syntaxNodes).toHaveLength(1)
        expect(markdownNodes).toHaveLength(0)
        expect(syntaxNodes[0].getAttribute('data-language')).toBe(language)
        expect(syntaxNodes[0].getAttribute('data-wrap-lines')).toBe('false')

        const toggleButtons = findNodes(
          container,
          (n) =>
            n.tagName === 'BUTTON' &&
            n.getAttribute('aria-label') === 'View Formatted',
        )
        expect(toggleButtons).toHaveLength(1)

        await unmount()
      },
    )

    it.each([undefined, '', '   ', 'markdown', 'Markdown', ' MD ', 'md'])(
      'renders Markdown or omitted language (%p) in preview mode by default with wrapLines enabled in raw mode',
      async (language) => {
        const { container, unmount } = await mountComponent({
          language,
          children: '# Heading',
        })

        const markdownNodes = findNodes(
          container,
          (n) => n.getAttribute('data-testid') === 'obsidian-markdown',
        )
        const syntaxNodes = findNodes(
          container,
          (n) => n.getAttribute('data-testid') === 'syntax-highlighter',
        )
        expect(markdownNodes).toHaveLength(1)
        expect(syntaxNodes).toHaveLength(0)

        const toggleButtons = findNodes(
          container,
          (n) =>
            n.tagName === 'BUTTON' &&
            n.getAttribute('aria-label') === 'View Raw Text',
        )
        expect(toggleButtons).toHaveLength(1)

        await act(async () => {
          invokeReactOnClick(toggleButtons[0])
        })

        const rawSyntaxNodes = findNodes(
          container,
          (n) => n.getAttribute('data-testid') === 'syntax-highlighter',
        )
        expect(rawSyntaxNodes).toHaveLength(1)
        expect(rawSyntaxNodes[0].getAttribute('data-wrap-lines')).toBe('true')

        await unmount()
      },
    )

    it('preserves manual toggle state across prop re-renders during streaming', async () => {
      const { container, rerender, unmount } = await mountComponent({
        language: 'python',
        children: 'print(1)',
      })

      const toggleButton = findNodes(
        container,
        (n) =>
          n.tagName === 'BUTTON' &&
          n.getAttribute('aria-label') === 'View Formatted',
      )[0]
      expect(toggleButton).toBeDefined()

      await act(async () => {
        invokeReactOnClick(toggleButton)
      })

      expect(
        findNodes(
          container,
          (n) => n.getAttribute('data-testid') === 'obsidian-markdown',
        ),
      ).toHaveLength(1)

      await rerender({
        language: 'python',
        children: 'print(1)\nprint(2)',
      })

      const markdownNodes = findNodes(
        container,
        (n) => n.getAttribute('data-testid') === 'obsidian-markdown',
      )
      expect(markdownNodes).toHaveLength(1)
      expect(markdownNodes[0].textContent).toBe('print(1)\nprint(2)')

      await unmount()
    })

    it('passes verified vault TFile path as sourcePath and omits sourcePath for missing, folder, or absent filenames', async () => {
      const existingFile = Object.create(TFile.prototype) as TFile
      Object.assign(existingFile, { path: 'docs/spec.md' })
      const folder = Object.create(TFolder.prototype) as TFolder
      Object.assign(folder, { path: 'docs' })

      mockGetAbstractFileByPath.mockImplementation((path: string) => {
        if (path === 'docs/spec.md') return existingFile
        if (path === 'docs') return folder
        return null
      })

      const { container, rerender, unmount } = await mountComponent({
        language: 'markdown',
        filename: '  docs/spec.md  ',
        children: 'See [[sibling-note]]',
      })

      const markdownWithExistingFile = findNodes(
        container,
        (n) => n.getAttribute('data-testid') === 'obsidian-markdown',
      )[0]
      expect(markdownWithExistingFile.getAttribute('data-source-path')).toBe(
        'docs/spec.md',
      )

      await rerender({
        language: 'markdown',
        filename: 'nonexistent-folder/missing.md',
        children: 'See [[sibling-note]]',
      })

      const markdownWithMissingFile = findNodes(
        container,
        (n) => n.getAttribute('data-testid') === 'obsidian-markdown',
      )[0]
      expect(markdownWithMissingFile.getAttribute('data-source-path')).toBe('')

      await rerender({
        language: 'markdown',
        filename: 'docs',
        children: 'See [[sibling-note]]',
      })

      const markdownWithFolder = findNodes(
        container,
        (n) => n.getAttribute('data-testid') === 'obsidian-markdown',
      )[0]
      expect(markdownWithFolder.getAttribute('data-source-path')).toBe('')

      await rerender({
        language: 'markdown',
        filename: undefined,
        children: 'See [[sibling-note]]',
      })

      const markdownWithoutFile = findNodes(
        container,
        (n) => n.getAttribute('data-testid') === 'obsidian-markdown',
      )[0]
      expect(markdownWithoutFile.getAttribute('data-source-path')).toBe('')

      await unmount()
    })
  })

  describe('header and footer copy controls', () => {
    it('renders accessible Copy buttons with matching label classes in both header and footer', async () => {
      const { container, unmount } = await mountComponent({
        language: 'typescript',
        children: 'const x = 1',
      })

      const header = findNodes(container, (n) =>
        hasClass(n, 'smtcmp-code-block-header'),
      )[0]
      const footer = findNodes(container, (n) =>
        hasClass(n, 'smtcmp-code-block-footer'),
      )[0]
      expect(header).toBeDefined()
      expect(footer).toBeDefined()

      for (const bar of [header, footer]) {
        const copyButtons = findNodes(
          bar,
          (n) =>
            n.tagName === 'BUTTON' && n.getAttribute('aria-label') === 'Copy',
        )
        expect(copyButtons).toHaveLength(1)

        const svgs = findNodes(copyButtons[0], (n) => n.tagName === 'SVG')
        expect(svgs).toHaveLength(1)
        expect(svgs[0].getAttribute('aria-hidden')).toBe('true')

        const labelSpans = findNodes(
          copyButtons[0],
          (n) =>
            n.tagName === 'SPAN' &&
            hasClass(n, 'smtcmp-code-block-header-button-label'),
        )
        expect(labelSpans).toHaveLength(1)
        expect(labelSpans[0].textContent).toBe('Copy')
      }

      // Click the footer Copy button and verify both header and footer update cleanly.
      const footerCopyButton = findNodes(
        footer,
        (n) =>
          n.tagName === 'BUTTON' && n.getAttribute('aria-label') === 'Copy',
      )[0]

      await act(async () => {
        invokeReactOnClick(footerCopyButton)
        await Promise.resolve()
      })

      expect(writeTextMock).toHaveBeenCalledWith('const x = 1')

      for (const bar of [header, footer]) {
        const copiedButtons = findNodes(
          bar,
          (n) =>
            n.tagName === 'BUTTON' && n.getAttribute('aria-label') === 'Copied',
        )
        expect(copiedButtons).toHaveLength(1)

        const svgs = findNodes(copiedButtons[0], (n) => n.tagName === 'SVG')
        expect(svgs).toHaveLength(1)
        expect(svgs[0].getAttribute('aria-hidden')).toBe('true')

        const labelSpans = findNodes(
          copiedButtons[0],
          (n) =>
            n.tagName === 'SPAN' &&
            hasClass(n, 'smtcmp-code-block-header-button-label'),
        )
        expect(labelSpans).toHaveLength(1)
        expect(labelSpans[0].textContent).toBe('Copied')
      }

      await unmount()
    })

    it('resets the 2000ms copied timer on repeated clicks', async () => {
      jest.useFakeTimers()

      const { container, unmount } = await mountComponent({
        language: 'typescript',
        children: 'const a = 1',
      })

      const getCopyButtons = (label: 'Copy' | 'Copied') =>
        findNodes(
          container,
          (n) =>
            n.tagName === 'BUTTON' && n.getAttribute('aria-label') === label,
        )

      await act(async () => {
        invokeReactOnClick(getCopyButtons('Copy')[0])
        await Promise.resolve()
      })
      expect(getCopyButtons('Copied')).toHaveLength(2)

      // Advance 1500ms, then click Copy again before the first 2000ms timer fires.
      await act(async () => {
        jest.advanceTimersByTime(1500)
      })
      expect(getCopyButtons('Copied')).toHaveLength(2)

      await act(async () => {
        invokeReactOnClick(getCopyButtons('Copied')[0])
        await Promise.resolve()
      })

      // Advancing another 1500ms (3000ms total since first click) should still show Copied.
      await act(async () => {
        jest.advanceTimersByTime(1500)
      })
      expect(getCopyButtons('Copied')).toHaveLength(2)

      // Advancing the final 500ms (2000ms since second click) resets back to Copy.
      await act(async () => {
        jest.advanceTimersByTime(500)
      })
      expect(getCopyButtons('Copy')).toHaveLength(2)
      expect(getCopyButtons('Copied')).toHaveLength(0)

      await unmount()
    })

    it('clears any pending copy reset timer on unmount', async () => {
      jest.useFakeTimers()
      const clearTimeoutSpy = jest.spyOn(globalThis, 'clearTimeout')

      const { container, unmount } = await mountComponent({
        language: 'typescript',
        children: 'const b = 2',
      })

      const copyButton = findNodes(
        container,
        (n) =>
          n.tagName === 'BUTTON' && n.getAttribute('aria-label') === 'Copy',
      )[0]

      await act(async () => {
        invokeReactOnClick(copyButton)
        await Promise.resolve()
      })

      expect(jest.getTimerCount()).toBe(1)

      await unmount()

      expect(clearTimeoutSpy).toHaveBeenCalled()
      expect(jest.getTimerCount()).toBe(0)
    })

    it('shows an Obsidian Notice and keeps copied false when clipboard write fails', async () => {
      const consoleErrorSpy = jest
        .spyOn(console, 'error')
        .mockImplementation(() => {})
      writeTextMock.mockRejectedValueOnce(new Error('Clipboard unavailable'))

      const { container, unmount } = await mountComponent({
        language: 'typescript',
        children: 'const c = 3',
      })

      const copyButton = findNodes(
        container,
        (n) =>
          n.tagName === 'BUTTON' && n.getAttribute('aria-label') === 'Copy',
      )[0]

      await act(async () => {
        invokeReactOnClick(copyButton)
        await Promise.resolve()
      })

      expect(consoleErrorSpy).toHaveBeenCalledWith(
        'Failed to copy text: ',
        expect.any(Error),
      )
      expect(Notice).toHaveBeenCalledWith('Failed to copy code block.')

      const copyButtons = findNodes(
        container,
        (n) =>
          n.tagName === 'BUTTON' && n.getAttribute('aria-label') === 'Copy',
      )
      const copiedButtons = findNodes(
        container,
        (n) =>
          n.tagName === 'BUTTON' && n.getAttribute('aria-label') === 'Copied',
      )
      expect(copyButtons).toHaveLength(2)
      expect(copiedButtons).toHaveLength(0)

      await unmount()
    })
  })

  describe('streaming forwarding, apply callback, and memoization', () => {
    it('forwards isStreaming to MemoizedSyntaxHighlighterWrapper and keeps Apply arguments intact', async () => {
      const onApply = jest.fn()
      const { container, rerender, unmount } = await mountComponent({
        blockId: 'msg-42:3',
        language: 'typescript',
        filename: 'src/app.ts',
        isStreaming: true,
        onApply,
        children: 'const value = 42',
      })

      const syntaxNode = findNodes(
        container,
        (n) => n.getAttribute('data-testid') === 'syntax-highlighter',
      )[0]
      expect(syntaxNode.getAttribute('data-is-streaming')).toBe('true')

      const applyButtons = findNodes(
        container,
        (n) =>
          n.tagName === 'BUTTON' && n.getAttribute('aria-label') === 'Apply',
      )
      expect(applyButtons).toHaveLength(2)

      await act(async () => {
        invokeReactOnClick(applyButtons[0])
      })

      expect(onApply).toHaveBeenCalledWith(
        'msg-42:3',
        'const value = 42',
        'src/app.ts',
      )

      await rerender({
        blockId: 'msg-42:3',
        language: 'typescript',
        filename: 'src/app.ts',
        isStreaming: false,
        onApply,
        children: 'const value = 42',
      })

      const updatedSyntaxNode = findNodes(
        container,
        (n) => n.getAttribute('data-testid') === 'syntax-highlighter',
      )[0]
      expect(updatedSyntaxNode.getAttribute('data-is-streaming')).toBe('false')

      await unmount()
    })

    it('skips re-rendering when memoized props are unchanged', async () => {
      const onApply = jest.fn()
      const onCancelApply = jest.fn()
      const stableProps = {
        blockId: 'msg-1:0',
        language: 'typescript',
        filename: 'src/example.ts',
        isApplying: false,
        isStreaming: false,
        onApply,
        onCancelApply,
        children: 'const stable = true',
      }
      const { rerender, unmount } = await mountComponent(stableProps)

      expect(mockSyntaxHighlighterRender).toHaveBeenCalledTimes(1)

      await rerender(stableProps)
      await rerender(stableProps)

      expect(mockSyntaxHighlighterRender).toHaveBeenCalledTimes(1)

      await unmount()
    })
  })

  describe('apply progress store and fallback', () => {
    const originalRaf = globalThis.requestAnimationFrame
    const originalCancelRaf = globalThis.cancelAnimationFrame

    afterEach(() => {
      globalThis.requestAnimationFrame = originalRaf
      globalThis.cancelAnimationFrame = originalCancelRaf
    })

    it('renders fallback applyCharsReceived labels and accessibility attributes without a store context', async () => {
      const { container, rerender, unmount } = await mountComponent({
        language: 'typescript',
        isApplying: true,
        children: 'const x = 1',
      })

      const getApplyingButtons = () =>
        findNodes(
          container,
          (n) =>
            n.tagName === 'BUTTON' &&
            n.getAttribute('aria-label') === 'Applying',
        )

      let buttons = getApplyingButtons()
      expect(buttons).toHaveLength(2)
      for (const button of buttons) {
        expect(button.getAttribute('aria-disabled')).toBe('true')
        expect(button.textContent).toBe('Applying...')
      }

      await rerender({
        language: 'typescript',
        isApplying: true,
        applyCharsReceived: 1234,
        children: 'const x = 1',
      })

      buttons = getApplyingButtons()
      expect(buttons).toHaveLength(2)
      for (const button of buttons) {
        expect(button.getAttribute('aria-disabled')).toBe('true')
        expect(button.textContent).toBe('Applying... (1,234 chars)')
      }

      await unmount()
    })

    it('updates only the active apply progress leaf per animation frame without re-rendering code content or siblings', async () => {
      const callbacks = new Map<number, FrameRequestCallback>()
      let nextId = 1
      globalThis.requestAnimationFrame = jest.fn((cb: FrameRequestCallback) => {
        const id = nextId++
        callbacks.set(id, cb)
        return id
      })
      globalThis.cancelAnimationFrame = jest.fn((id: number) => {
        callbacks.delete(id)
      })

      const doc = installDomShim()
      const container = doc.createElement('div')
      doc.body.appendChild(container)
      const root = createRoot(container as unknown as HTMLElement)
      const store = new ApplyProgressStore()
      const onApply = jest.fn()
      const onCancelApply = jest.fn()

      await act(async () => {
        root.render(
          <ApplyProgressContext.Provider value={store}>
            <MarkdownCodeComponent
              blockId="msg-1:0"
              language="typescript"
              isApplying={true}
              onApply={onApply}
              onCancelApply={onCancelApply}
            >
              const activeBlock = 1
            </MarkdownCodeComponent>
            <MarkdownCodeComponent
              blockId="msg-1:1"
              language="typescript"
              isApplying={false}
              onApply={onApply}
              onCancelApply={onCancelApply}
            >
              const siblingBlock = 2
            </MarkdownCodeComponent>
          </ApplyProgressContext.Provider>,
        )
      })

      expect(mockSyntaxHighlighterRender).toHaveBeenCalledTimes(2)
      mockSyntaxHighlighterRender.mockClear()

      const getApplyingButtons = () =>
        findNodes(
          container,
          (n) =>
            n.tagName === 'BUTTON' &&
            n.getAttribute('aria-label') === 'Applying',
        )

      expect(getApplyingButtons().map((b) => b.textContent)).toEqual([
        'Applying...',
        'Applying...',
      ])

      // Burst 100 progress writes within a single frame.
      await act(async () => {
        for (let i = 1; i <= 100; i++) {
          store.setCharsReceived(i * 12)
        }
      })

      // Not flushed until animation frame fires.
      expect(globalThis.requestAnimationFrame).toHaveBeenCalledTimes(1)
      expect(getApplyingButtons().map((b) => b.textContent)).toEqual([
        'Applying...',
        'Applying...',
      ])

      // Flush the animation frame.
      await act(async () => {
        for (const [id, cb] of Array.from(callbacks.entries())) {
          callbacks.delete(id)
          cb(16)
        }
      })

      expect(getApplyingButtons().map((b) => b.textContent)).toEqual([
        'Applying... (1,200 chars)',
        'Applying... (1,200 chars)',
      ])
      // Neither active nor sibling code block syntax highlighter re-rendered.
      expect(mockSyntaxHighlighterRender).toHaveBeenCalledTimes(0)

      // Queue another update, then reset before the frame fires.
      await act(async () => {
        store.setCharsReceived(2400)
        store.reset()
      })

      expect(globalThis.cancelAnimationFrame).toHaveBeenCalled()
      expect(callbacks.size).toBe(0)
      expect(getApplyingButtons().map((b) => b.textContent)).toEqual([
        'Applying...',
        'Applying...',
      ])
      expect(mockSyntaxHighlighterRender).toHaveBeenCalledTimes(0)

      await act(async () => {
        root.unmount()
      })
    })
  })
})
