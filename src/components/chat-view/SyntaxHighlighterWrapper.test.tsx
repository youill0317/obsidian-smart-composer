import { App, Component, MarkdownRenderer, loadPrism } from 'obsidian'
import { act } from 'react'
import { createRoot } from 'react-dom/client'

import MarkdownCodeComponent from './MarkdownCodeComponent'
import {
  MemoizedSyntaxHighlighterWrapper,
  PrismLike,
  resetPrismLoaderCacheForTests,
} from './SyntaxHighlighterWrapper'

jest.mock('../../contexts/app-context', () => ({
  useApp: () =>
    ({
      workspace: {
        getActiveFile: () => ({ path: 'note.md' }),
        openLinkText: jest.fn(),
        trigger: jest.fn(),
      },
    }) as unknown as App,
}))

jest.mock('../../contexts/chat-view-context', () => ({
  useChatView: () => ({}) as unknown as Component,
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

  replaceChildren(...nodes: NodeShim[]) {
    for (const child of this.childNodes) {
      child.parentNode = null
    }
    this.childNodes = []
    this._text = ''
    for (const node of nodes) {
      this.appendChild(node)
    }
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

function hasClass(node: NodeShim, className: string): boolean {
  return node.className.split(/\s+/).includes(className)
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

/**
 * Active Prism-compatible tokenizer that partitions source text into real
 * Prism tokens (keywords, strings, arrows, comments) without dropping or
 * transforming any characters.
 */
function createActivePrism(): PrismLike {
  const grammars: Record<string, Record<string, RegExp>> = {
    typescript: {
      comment: /\/\/[^\n]*/,
      string: /"(?:\\.|[^"\\])*"/,
      keyword: /\b(?:const|let|return|function)\b/,
    },
    mermaid: {
      keyword: /\b(?:graph|flowchart|subgraph|end)\b/,
      operator: /-->|---/,
    },
    cpp: {
      keyword: /\b(?:int|return)\b/,
    },
    markdown: {
      title: /^#[^\n]*/m,
    },
  }

  return {
    languages: grammars,
    tokenize(text: string, grammar: Record<string, unknown>) {
      const rules = Object.entries(grammar) as [string, RegExp][]
      const tokens: (
        | string
        | { type: string; content: string; alias?: string }
      )[] = []
      let cursor = 0

      while (cursor < text.length) {
        let bestMatch: {
          type: string
          index: number
          value: string
        } | null = null

        for (const [type, regex] of rules) {
          const flags = regex.flags.includes('g')
            ? regex.flags
            : `${regex.flags}g`
          const matcher = new RegExp(regex.source, flags)
          matcher.lastIndex = cursor
          const match = matcher.exec(text)
          if (
            match &&
            (!bestMatch || match.index < bestMatch.index) &&
            match[0].length > 0
          ) {
            bestMatch = {
              type,
              index: match.index,
              value: match[0],
            }
          }
        }

        if (!bestMatch) {
          tokens.push(text.slice(cursor))
          break
        }

        if (bestMatch.index > cursor) {
          tokens.push(text.slice(cursor, bestMatch.index))
        }
        tokens.push({
          type: bestMatch.type,
          content: bestMatch.value,
        })
        cursor = bestMatch.index + bestMatch.value.length
      }

      return tokens
    },
  }
}

/**
 * Simulates Obsidian's active MarkdownRenderer.render() behavior where
 * mermaid content or ```mermaid fences are processed into diagram SVG output
 * rather than literal code.
 */
function createActiveObsidianMarkdownRenderer() {
  return async (
    _app: App,
    markdown: string,
    el: HTMLElement,
    _sourcePath: string,
    _component: Component,
  ) => {
    const doc = el.ownerDocument as unknown as DocumentShim
    const target = el as unknown as NodeShim
    if (
      /^`{3,}mermaid\b/m.test(markdown) ||
      /^\s*(?:graph|flowchart)\s+/m.test(markdown)
    ) {
      const diagram = doc.createElement('div')
      diagram.setAttribute('class', 'mermaid')
      const svg = doc.createElement('svg')
      svg.setAttribute('data-rendered-diagram', 'mermaid')
      svg.appendChild(doc.createTextNode('Rendered Mermaid Diagram'))
      diagram.appendChild(svg)
      target.appendChild(diagram)
      return
    }
    const p = doc.createElement('p')
    p.appendChild(doc.createTextNode(markdown))
    target.appendChild(p)
  }
}

describe('SyntaxHighlighterWrapper with active renderers', () => {
  let renderSpy: jest.SpyInstance
  const loadPrismMock = loadPrism as jest.Mock

  beforeEach(() => {
    resetPrismLoaderCacheForTests()
    loadPrismMock.mockReset()
    loadPrismMock.mockResolvedValue(createActivePrism())
    renderSpy = jest
      .spyOn(MarkdownRenderer, 'render')
      .mockImplementation(createActiveObsidianMarkdownRenderer())
  })

  afterEach(() => {
    renderSpy.mockRestore()
    jest.restoreAllMocks()
  })

  async function mountElement(element: React.ReactElement) {
    const doc = installDomShim()
    const container = doc.createElement('div')
    doc.body.appendChild(container)
    const root = createRoot(container as unknown as HTMLElement)

    await act(async () => {
      root.render(element)
      await Promise.resolve()
      await Promise.resolve()
    })

    return {
      container,
      rerender: async (nextElement: React.ReactElement) => {
        await act(async () => {
          root.render(nextElement)
          await Promise.resolve()
          await Promise.resolve()
        })
      },
      unmount: async () => {
        await act(async () => {
          root.unmount()
        })
      },
    }
  }

  it('renders mermaid blocks as literal source (not a diagram) and highlights with active Prism', async () => {
    const mermaidSource = 'graph TD\n  A[Start] --> B[End]'
    const { container, unmount } = await mountElement(
      <MemoizedSyntaxHighlighterWrapper
        language="mermaid"
        hasFilename={false}
        wrapLines={false}
      >
        {mermaidSource}
      </MemoizedSyntaxHighlighterWrapper>,
    )

    // Raw code view must never route through Obsidian's MarkdownRenderer.
    expect(renderSpy).not.toHaveBeenCalled()

    const svgs = findNodes(container, (n) => n.tagName === 'SVG')
    expect(svgs).toHaveLength(0)

    const preNodes = findNodes(container, (n) => n.tagName === 'PRE')
    const codeNodes = findNodes(container, (n) => n.tagName === 'CODE')
    expect(preNodes).toHaveLength(1)
    expect(codeNodes).toHaveLength(1)
    expect(codeNodes[0].textContent).toBe(mermaidSource)
    expect(hasClass(codeNodes[0], 'language-mermaid')).toBe(true)

    const keywordTokens = findNodes(
      codeNodes[0],
      (n) =>
        n.tagName === 'SPAN' && hasClass(n, 'token') && hasClass(n, 'keyword'),
    )
    const operatorTokens = findNodes(
      codeNodes[0],
      (n) =>
        n.tagName === 'SPAN' && hasClass(n, 'token') && hasClass(n, 'operator'),
    )
    expect(keywordTokens.map((n) => n.textContent)).toEqual(['graph'])
    expect(operatorTokens.map((n) => n.textContent)).toEqual(['-->'])

    await unmount()
  })

  it('defaults MarkdownCodeComponent mermaid blocks to literal source and toggles cleanly with active MarkdownRenderer', async () => {
    const mermaidSource = 'graph TD\n  A --> B'
    const { container, unmount } = await mountElement(
      <MarkdownCodeComponent
        language="mermaid"
        onApply={jest.fn()}
        isApplying={false}
      >
        {mermaidSource}
      </MarkdownCodeComponent>,
    )

    // Default for non-Markdown code is literal source mode: no MarkdownRenderer call, no SVG diagram.
    expect(renderSpy).not.toHaveBeenCalled()
    expect(
      findNodes(
        container,
        (n) => n.getAttribute('data-rendered-diagram') === 'mermaid',
      ),
    ).toHaveLength(0)

    const initialCode = findNodes(container, (n) => n.tagName === 'CODE')
    expect(initialCode).toHaveLength(1)
    expect(initialCode[0].textContent).toBe(mermaidSource)

    // Toggle to View Formatted -> active MarkdownRenderer renders the diagram.
    const viewFormattedBtn = findNodes(
      container,
      (n) =>
        n.tagName === 'BUTTON' &&
        n.getAttribute('aria-label') === 'View Formatted',
    )[0]
    expect(viewFormattedBtn).toBeDefined()

    await act(async () => {
      invokeReactOnClick(viewFormattedBtn)
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(renderSpy).toHaveBeenCalledTimes(1)
    expect(
      findNodes(
        container,
        (n) => n.getAttribute('data-rendered-diagram') === 'mermaid',
      ),
    ).toHaveLength(1)

    // Toggle back to View Raw Text -> literal source restored, diagram removed.
    const viewRawBtn = findNodes(
      container,
      (n) =>
        n.tagName === 'BUTTON' &&
        n.getAttribute('aria-label') === 'View Raw Text',
    )[0]
    expect(viewRawBtn).toBeDefined()

    await act(async () => {
      invokeReactOnClick(viewRawBtn)
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(renderSpy).toHaveBeenCalledTimes(1)
    expect(
      findNodes(
        container,
        (n) => n.getAttribute('data-rendered-diagram') === 'mermaid',
      ),
    ).toHaveLength(0)
    const restoredCode = findNodes(container, (n) => n.tagName === 'CODE')
    expect(restoredCode).toHaveLength(1)
    expect(restoredCode[0].textContent).toBe(mermaidSource)

    await unmount()
  })

  it('highlights typescript tokens and resolves language aliases while preserving exact source', async () => {
    const tsSource = 'const msg = "hello" // greet'
    const { container, unmount } = await mountElement(
      <MemoizedSyntaxHighlighterWrapper
        language="TypeScript"
        hasFilename={false}
        wrapLines={false}
      >
        {tsSource}
      </MemoizedSyntaxHighlighterWrapper>,
    )

    const codeEl = findNodes(container, (n) => n.tagName === 'CODE')[0]
    expect(codeEl.textContent).toBe(tsSource)
    expect(
      findNodes(codeEl, (n) => hasClass(n, 'keyword')).map(
        (n) => n.textContent,
      ),
    ).toEqual(['const'])
    expect(
      findNodes(codeEl, (n) => hasClass(n, 'string')).map((n) => n.textContent),
    ).toEqual(['"hello"'])
    expect(
      findNodes(codeEl, (n) => hasClass(n, 'comment')).map(
        (n) => n.textContent,
      ),
    ).toEqual(['// greet'])
    await unmount()

    // Alias fallback: C++ -> cpp
    const cppMount = await mountElement(
      <MemoizedSyntaxHighlighterWrapper
        language="C++"
        hasFilename={true}
        wrapLines={false}
      >
        {'int main() { return 0; }'}
      </MemoizedSyntaxHighlighterWrapper>,
    )
    const cppWrapper = findNodes(cppMount.container, (n) =>
      hasClass(n, 'smtcmp-code-block-raw'),
    )[0]
    expect(hasClass(cppWrapper, 'smtcmp-code-block-raw-has-filename')).toBe(
      true,
    )
    const cppCode = findNodes(
      cppMount.container,
      (n) => n.tagName === 'CODE',
    )[0]
    expect(hasClass(cppCode, 'language-cpp')).toBe(true)
    expect(
      findNodes(cppCode, (n) => hasClass(n, 'keyword')).map(
        (n) => n.textContent,
      ),
    ).toEqual(['int', 'return'])
    await cppMount.unmount()
  })

  it('preserves literal markdown, nested fences, and HTML tags without escaping corruption', async () => {
    const rawMarkdown =
      '# Heading\n```mermaid\ngraph TD\nA --> B\n```\n<script>alert(1)</script>'
    const { container, unmount } = await mountElement(
      <MemoizedSyntaxHighlighterWrapper
        language="markdown"
        hasFilename={true}
        wrapLines={true}
      >
        {rawMarkdown}
      </MemoizedSyntaxHighlighterWrapper>,
    )

    expect(renderSpy).not.toHaveBeenCalled()
    const wrapper = findNodes(container, (n) =>
      hasClass(n, 'smtcmp-code-block-raw'),
    )[0]
    expect(hasClass(wrapper, 'smtcmp-code-block-raw-wrap')).toBe(true)
    expect(hasClass(wrapper, 'smtcmp-code-block-raw-has-filename')).toBe(true)
    expect(hasClass(wrapper, 'smtcmp-code-block-raw-markdown')).toBe(true)

    const codeEl = findNodes(container, (n) => n.tagName === 'CODE')[0]
    expect(codeEl.textContent).toBe(rawMarkdown)
    expect(findNodes(container, (n) => n.tagName === 'SCRIPT')).toHaveLength(0)

    await unmount()
  })

  it('falls back cleanly to literal plain text when loadPrism fails or language is unknown', async () => {
    loadPrismMock.mockRejectedValueOnce(new Error('Prism unavailable'))
    const { container, unmount } = await mountElement(
      <MemoizedSyntaxHighlighterWrapper
        language="typescript"
        hasFilename={false}
        wrapLines={false}
      >
        {'const x = 1'}
      </MemoizedSyntaxHighlighterWrapper>,
    )

    const codeEl = findNodes(container, (n) => n.tagName === 'CODE')[0]
    expect(codeEl.textContent).toBe('const x = 1')
    expect(findNodes(codeEl, (n) => hasClass(n, 'token'))).toHaveLength(0)
    await unmount()

    // Prototype property names must never be resolved as grammars.
    loadPrismMock.mockResolvedValueOnce(createActivePrism())
    const protoMount = await mountElement(
      <MemoizedSyntaxHighlighterWrapper
        language="constructor"
        hasFilename={false}
        wrapLines={false}
      >
        {'plain text'}
      </MemoizedSyntaxHighlighterWrapper>,
    )
    const protoCode = findNodes(
      protoMount.container,
      (n) => n.tagName === 'CODE',
    )[0]
    expect(protoCode.textContent).toBe('plain text')
    expect(findNodes(protoCode, (n) => hasClass(n, 'token'))).toHaveLength(0)
    await protoMount.unmount()
  })

  it('defers prism.tokenize while streaming, warms loadPrism, and highlights once with identical output on completion', async () => {
    const activePrism = createActivePrism()
    const tokenizeSpy = jest.fn(
      (text: string, grammar: Record<string, unknown>) =>
        activePrism.tokenize ? activePrism.tokenize(text, grammar) : [text],
    )
    loadPrismMock.mockResolvedValue({
      languages: activePrism.languages,
      tokenize: tokenizeSpy,
    })

    const chunks = [
      'const greeting = ',
      'const greeting = "hello"\n',
      'const greeting = "hello"\nfunction greet() { return greeting } // done',
    ]

    const { container, rerender, unmount } = await mountElement(
      <MemoizedSyntaxHighlighterWrapper
        language="typescript"
        hasFilename={false}
        wrapLines={false}
        isStreaming={true}
      >
        {chunks[0]}
      </MemoizedSyntaxHighlighterWrapper>,
    )

    // Prism loader is warmed during streaming, but tokenize must not run yet.
    expect(loadPrismMock).toHaveBeenCalledTimes(1)
    expect(tokenizeSpy).not.toHaveBeenCalled()

    for (const chunk of chunks) {
      await rerender(
        <MemoizedSyntaxHighlighterWrapper
          language="typescript"
          hasFilename={false}
          wrapLines={false}
          isStreaming={true}
        >
          {chunk}
        </MemoizedSyntaxHighlighterWrapper>,
      )

      expect(tokenizeSpy).not.toHaveBeenCalled()
      const codeEl = findNodes(container, (n) => n.tagName === 'CODE')[0]
      expect(codeEl.textContent).toBe(chunk)
      expect(hasClass(codeEl, 'language-typescript')).toBe(true)
      expect(findNodes(codeEl, (n) => hasClass(n, 'token'))).toHaveLength(0)
    }

    const finalCode = chunks[chunks.length - 1]
    await rerender(
      <MemoizedSyntaxHighlighterWrapper
        language="typescript"
        hasFilename={false}
        wrapLines={false}
        isStreaming={false}
      >
        {finalCode}
      </MemoizedSyntaxHighlighterWrapper>,
    )

    expect(tokenizeSpy).toHaveBeenCalledTimes(1)
    expect(tokenizeSpy).toHaveBeenCalledWith(
      finalCode,
      activePrism.languages?.typescript,
    )

    const streamedCodeEl = findNodes(container, (n) => n.tagName === 'CODE')[0]
    const streamedTokens = findNodes(streamedCodeEl, (n) =>
      hasClass(n, 'token'),
    ).map((n) => ({ className: n.className, text: n.textContent }))

    // Compare against a fresh non-streaming baseline mount.
    const baseline = await mountElement(
      <MemoizedSyntaxHighlighterWrapper
        language="typescript"
        hasFilename={false}
        wrapLines={false}
      >
        {finalCode}
      </MemoizedSyntaxHighlighterWrapper>,
    )
    const baselineCodeEl = findNodes(
      baseline.container,
      (n) => n.tagName === 'CODE',
    )[0]
    const baselineTokens = findNodes(baselineCodeEl, (n) =>
      hasClass(n, 'token'),
    ).map((n) => ({ className: n.className, text: n.textContent }))

    expect(streamedCodeEl.textContent).toBe(baselineCodeEl.textContent)
    expect(streamedCodeEl.className).toBe(baselineCodeEl.className)
    expect(streamedTokens).toEqual(baselineTokens)
    expect(streamedTokens.length).toBeGreaterThan(0)

    await baseline.unmount()
    await unmount()
  })
})
