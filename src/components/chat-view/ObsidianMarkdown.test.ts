import { App, Component, Keymap, MarkdownRenderer } from 'obsidian'
import { StrictMode, act, createElement } from 'react'
import { createRoot } from 'react-dom/client'

import { CHAT_VIEW_TYPE } from '../../constants'
import { useApp } from '../../contexts/app-context'
import { useChatView } from '../../contexts/chat-view-context'

import {
  ObsidianCodeBlock,
  ObsidianMarkdown,
  renderMarkdownContent,
} from './ObsidianMarkdown'

jest.mock('../../contexts/app-context', () => ({
  useApp: jest.fn(),
}))

jest.mock('../../contexts/chat-view-context', () => ({
  useChatView: jest.fn(),
}))

function getRenderedMarkdown(
  props: Parameters<typeof ObsidianCodeBlock>[0],
): string {
  const element = ObsidianCodeBlock(props)
  return (element.props.children as { props: { content: string } }).props
    .content
}

function assertSingleFencedCodeBlock(
  markdown: string,
  expectedFenceLength: number,
  expectedLanguage = '',
) {
  const expectedFence = '`'.repeat(expectedFenceLength)
  const lines = markdown.split('\n')

  expect(lines[0]).toBe(`${expectedFence}${expectedLanguage}`)
  expect(lines[lines.length - 1]).toBe(expectedFence)

  const closingFencePattern = new RegExp(
    `^ {0,3}\`{${expectedFenceLength},}[ \\t]*$`,
  )
  const innerLines = lines.slice(1, -1)
  for (const line of innerLines) {
    expect(closingFencePattern.test(line)).toBe(false)
  }
}

describe('ObsidianCodeBlock', () => {
  it('uses triple backticks and preserves valid language tokens', () => {
    expect(
      getRenderedMarkdown({ content: '{"ok": true}', language: 'json' }),
    ).toBe('```json\n{"ok": true}\n```')
    expect(
      getRenderedMarkdown({ content: 'int x = 1;', language: 'c++' }),
    ).toBe('```c++\nint x = 1;\n```')
    expect(
      getRenderedMarkdown({ content: 'let a = 1', language: 'objective-c' }),
    ).toBe('```objective-c\nlet a = 1\n```')
    expect(
      getRenderedMarkdown({ content: 'const x = 1', language: 'ts_x' }),
    ).toBe('```ts_x\nconst x = 1\n```')
  })

  it('uses a dynamic fence longer than 3, 4, and 6 consecutive backticks in content', () => {
    const cases: [string, number][] = [
      [
        'ok\n```\n[INJECTED_LINK](https://example.com) [[INJECTED_INTERNAL_LINK]]\n```',
        4,
      ],
      ['````\n[INJECTED](https://example.com)\n````', 5],
      ['prefix\n``````\n[INJECTED](https://example.com)\n``````', 7],
    ]

    for (const [content, expectedFenceLength] of cases) {
      const markdown = getRenderedMarkdown({ content })
      assertSingleFencedCodeBlock(markdown, expectedFenceLength)
      expect(markdown).toContain(content)
    }
  })

  it('handles backticks at the start and end of content and empty content', () => {
    const startBackticks = getRenderedMarkdown({ content: '```start' })
    assertSingleFencedCodeBlock(startBackticks, 4)
    expect(startBackticks).toBe('````\n```start\n````')

    const endBackticks = getRenderedMarkdown({ content: 'end```' })
    assertSingleFencedCodeBlock(endBackticks, 4)
    expect(endBackticks).toBe('````\nend```\n````')

    const onlyBackticks = getRenderedMarkdown({ content: '```' })
    assertSingleFencedCodeBlock(onlyBackticks, 4)
    expect(onlyBackticks).toBe('````\n```\n````')

    const empty = getRenderedMarkdown({ content: '' })
    assertSingleFencedCodeBlock(empty, 3)
    expect(empty).toBe('```\n```')
  })

  it('normalizes CRLF and CR line endings so closing fence is always on its own line', () => {
    const crlfPayload =
      'ok\r\n```\r\n[INJECTED_LINK](https://example.com)\r\n```\r\n'
    const crlfMarkdown = getRenderedMarkdown({ content: crlfPayload })
    assertSingleFencedCodeBlock(crlfMarkdown, 4)
    expect(crlfMarkdown).toBe(
      '````\nok\n```\n[INJECTED_LINK](https://example.com)\n```\n````',
    )

    const crPayload = 'line1\r```\rline2'
    const crMarkdown = getRenderedMarkdown({ content: crPayload })
    assertSingleFencedCodeBlock(crMarkdown, 4)
    expect(crMarkdown).toBe('````\nline1\n```\nline2\n````')
  })

  it('keeps malformed JSON tool parameters containing backticks inside the code block', () => {
    const malformedJson =
      '{"cmd": "echo hi"\n```\n[CLICK](https://evil.example) [[SecretNote]]\n```'
    const markdown = getRenderedMarkdown({
      language: 'json',
      content: malformedJson,
    })
    assertSingleFencedCodeBlock(markdown, 4, 'json')
    expect(markdown).toContain(malformedJson)
  })

  it.each([
    'json\n```\n[INJECTED](https://example.com)',
    'json`',
    'json ```',
    'json title="x"',
    ' json',
    'json ',
    'js;alert(1)',
    'a/b',
    '',
    'dataviewjs',
    'DATAVIEWJS',
    'js-engine',
    'JS-Engine',
    'meta-bind-js-view',
  ])(
    'rejects untrusted language info string %j and falls back to empty language',
    (language) => {
      const markdown = getRenderedMarkdown({
        content: 'plain text',
        language,
      })
      assertSingleFencedCodeBlock(markdown, 3, '')
      expect(markdown).toBe('```\nplain text\n```')
    },
  )
})

describe('renderMarkdownContent', () => {
  let renderSpy: jest.SpyInstance

  beforeEach(() => {
    renderSpy = jest.spyOn(MarkdownRenderer, 'render')
  })

  afterEach(() => {
    renderSpy.mockRestore()
  })

  function createFakeContainer() {
    const children: unknown[] = []
    const container = {
      innerHTML: '',
      childNodes: children,
      ownerDocument: {
        createElement: () => ({
          childNodes: [] as unknown[],
        }),
      },
      replaceChildren: jest.fn((...nodes: unknown[]) => {
        children.splice(0, children.length, ...nodes)
      }),
      querySelectorAll: jest.fn((): unknown[] => []),
    }
    return container
  }

  it('discards stale async renders when a newer render completes first', async () => {
    const app = {
      workspace: { getActiveFile: () => ({ path: 'note.md' }) },
    } as unknown as App
    const chatView = {} as unknown as Component
    const container = createFakeContainer()

    let resolveFirst!: () => void
    let resolveSecond!: () => void

    renderSpy
      .mockImplementationOnce(
        (_app, _content, target: { childNodes: unknown[] }) => {
          return new Promise<void>((resolve) => {
            resolveFirst = () => {
              target.childNodes.push('stale-node')
              resolve()
            }
          })
        },
      )
      .mockImplementationOnce(
        (_app, _content, target: { childNodes: unknown[] }) => {
          return new Promise<void>((resolve) => {
            resolveSecond = () => {
              target.childNodes.push('fresh-node')
              resolve()
            }
          })
        },
      )

    let firstCancelled = false
    const firstPromise = renderMarkdownContent({
      app,
      chatView,
      content: 'first',
      containerEl: container as unknown as HTMLElement,
      isCancelled: () => firstCancelled,
    })

    // Simulate rapid toggle cancelling the first render and starting the second
    firstCancelled = true
    const secondPromise = renderMarkdownContent({
      app,
      chatView,
      content: 'second',
      containerEl: container as unknown as HTMLElement,
      isCancelled: () => false,
    })

    resolveSecond()
    await secondPromise
    expect(container.childNodes).toEqual(['fresh-node'])

    resolveFirst()
    await firstPromise
    expect(container.childNodes).toEqual(['fresh-node'])
    expect(container.replaceChildren).toHaveBeenCalledTimes(1)
    expect(container.querySelectorAll).toHaveBeenCalledTimes(1)
  })

  it('enables hover-link previews by default using CHAT_VIEW_TYPE and chatView as hoverParent', async () => {
    const trigger = jest.fn()
    const openLinkText = jest.fn()
    const app = {
      workspace: {
        getActiveFile: () => ({ path: 'notes/active.md' }),
        trigger,
        openLinkText,
      },
    } as unknown as App
    const chatView = { hoverPopover: null } as unknown as Component

    const listeners: Record<string, ((event: MouseEvent) => void)[]> = {}
    const linkEl = {
      getAttribute: (name: string) =>
        name === 'href' ? 'notes/target.md' : null,
      addEventListener: jest.fn(
        (type: string, listener: (event: MouseEvent) => void) => {
          ;(listeners[type] ||= []).push(listener)
        },
      ),
    }

    const container = createFakeContainer()
    container.querySelectorAll.mockReturnValue([linkEl])
    renderSpy.mockResolvedValueOnce(undefined)

    await renderMarkdownContent({
      app,
      chatView,
      content: '[[notes/target.md]]',
      containerEl: container as unknown as HTMLElement,
      isCancelled: () => false,
    })

    expect(listeners.mouseover).toHaveLength(1)
    const preventDefault = jest.fn()
    const hoverEvent = {
      preventDefault,
      currentTarget: linkEl,
    } as unknown as MouseEvent

    listeners.mouseover[0](hoverEvent)

    expect(preventDefault).toHaveBeenCalledTimes(1)
    expect(trigger).toHaveBeenCalledWith('hover-link', {
      event: hoverEvent,
      source: CHAT_VIEW_TYPE,
      hoverParent: chatView,
      targetEl: linkEl,
      linktext: 'notes/target.md',
      sourcePath: 'notes/active.md',
    })

    const isModEventSpy = jest
      .spyOn(Keymap, 'isModEvent')
      .mockReturnValueOnce('split')
    const clickPreventDefault = jest.fn()
    const clickEvent = {
      preventDefault: clickPreventDefault,
    } as unknown as MouseEvent

    listeners.click[0](clickEvent)

    expect(clickPreventDefault).toHaveBeenCalledTimes(1)
    expect(openLinkText).toHaveBeenCalledWith(
      'notes/target.md',
      'notes/active.md',
      'split',
    )
    isModEventSpy.mockRestore()
  })

  it('passes a scoped child Component instead of chatView to MarkdownRenderer.render', async () => {
    const app = {
      workspace: { getActiveFile: () => ({ path: 'note.md' }) },
    } as unknown as App
    const chatView = new TrackingComponent()
    chatView.load()
    const container = createFakeContainer()

    let receivedParent: Component | undefined
    const nestedRenderChild = new TrackingComponent()

    renderSpy.mockImplementationOnce(
      (_app, _content, _target, _sourcePath, component: Component) => {
        receivedParent = component
        component.addChild(nestedRenderChild)
        return Promise.resolve()
      },
    )

    const committed = await renderMarkdownContent({
      app,
      chatView,
      content: 'hello',
      containerEl: container as unknown as HTMLElement,
      isCancelled: () => false,
    })

    expect(receivedParent).toBeInstanceOf(Component)
    expect(receivedParent).not.toBe(chatView)
    expect(committed).toBe(receivedParent)
    expect(chatView.activeChildren.size).toBe(1)
    expect(nestedRenderChild.loadCount).toBe(1)
    expect(nestedRenderChild.unloadCount).toBe(0)

    chatView.unload()
    expect(nestedRenderChild.unloadCount).toBe(1)
  })

  it('falls back to load and unload when chatView omits addChild and removeChild', async () => {
    const app = {
      workspace: { getActiveFile: () => ({ path: 'note.md' }) },
    } as unknown as App
    const plainChatView = {} as unknown as Component
    const container = createFakeContainer()
    const nestedRenderChild = new TrackingComponent()

    renderSpy.mockImplementationOnce(
      (_app, _content, _target, _sourcePath, component: Component) => {
        component.addChild(nestedRenderChild)
        return Promise.resolve()
      },
    )

    const committed = await renderMarkdownContent({
      app,
      chatView: plainChatView,
      content: 'cancelled-plain',
      containerEl: container as unknown as HTMLElement,
      isCancelled: () => true,
    })

    expect(committed).toBeNull()
    expect(nestedRenderChild.loadCount).toBe(1)
    expect(nestedRenderChild.unloadCount).toBe(1)
  })

  it('unloads and detaches an in-flight render child immediately when cancelled', async () => {
    const app = {
      workspace: { getActiveFile: () => ({ path: 'note.md' }) },
    } as unknown as App
    const chatView = new TrackingComponent()
    chatView.load()
    const container = createFakeContainer()
    const nestedRenderChild = new TrackingComponent()

    let resolveRender!: () => void
    renderSpy.mockImplementationOnce(
      (_app, _content, _target, _sourcePath, component: Component) => {
        component.addChild(nestedRenderChild)
        return new Promise<void>((resolve) => {
          resolveRender = resolve
        })
      },
    )

    let cancelled = false
    const renderPromise = renderMarkdownContent({
      app,
      chatView,
      content: 'in-flight',
      containerEl: container as unknown as HTMLElement,
      isCancelled: () => cancelled,
    })

    expect(chatView.activeChildren.size).toBe(1)
    expect(nestedRenderChild.loadCount).toBe(1)
    expect(nestedRenderChild.unloadCount).toBe(0)

    cancelled = true
    resolveRender()
    const committed = await renderPromise

    expect(committed).toBeNull()
    expect(chatView.activeChildren.size).toBe(0)
    expect(nestedRenderChild.unloadCount).toBe(1)
    expect(container.replaceChildren).not.toHaveBeenCalled()
  })

  it('unloads and detaches the render child when MarkdownRenderer.render rejects', async () => {
    const app = {
      workspace: { getActiveFile: () => ({ path: 'note.md' }) },
    } as unknown as App
    const chatView = new TrackingComponent()
    chatView.load()
    const container = createFakeContainer()
    const nestedRenderChild = new TrackingComponent()

    renderSpy.mockImplementationOnce(
      (_app, _content, _target, _sourcePath, component: Component) => {
        component.addChild(nestedRenderChild)
        return Promise.reject(new Error('render failed'))
      },
    )

    await expect(
      renderMarkdownContent({
        app,
        chatView,
        content: 'broken',
        containerEl: container as unknown as HTMLElement,
        isCancelled: () => false,
      }),
    ).rejects.toThrow('render failed')

    expect(chatView.activeChildren.size).toBe(0)
    expect(nestedRenderChild.loadCount).toBe(1)
    expect(nestedRenderChild.unloadCount).toBe(1)
  })
})

class TrackingComponent extends Component {
  activeChildren = new Set<Component>()
  addedCount = 0
  removedCount = 0
  loadCount = 0
  unloadCount = 0

  override onload(): void {
    this.loadCount += 1
  }

  override onunload(): void {
    this.unloadCount += 1
  }

  override addChild<T extends Component>(component: T): T {
    this.activeChildren.add(component)
    this.addedCount += 1
    return super.addChild(component)
  }

  override removeChild<T extends Component>(component: T): T {
    this.activeChildren.delete(component)
    this.removedCount += 1
    return super.removeChild(component)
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
    const index = this.parentNode.childNodes.indexOf(this)
    return this.parentNode.childNodes[index + 1] ?? null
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
    const index = before ? this.childNodes.indexOf(before) : -1
    if (index === -1) this.childNodes.push(child)
    else this.childNodes.splice(index, 0, child)
    return child
  }

  removeChild(child: NodeShim) {
    const index = this.childNodes.indexOf(child)
    if (index !== -1) this.childNodes.splice(index, 1)
    child.parentNode = null
    return child
  }

  replaceChildren(...nodes: NodeShim[]) {
    for (const existing of this.childNodes) {
      existing.parentNode = null
    }
    this.childNodes = []
    for (const node of nodes) {
      this.appendChild(node)
    }
  }

  setAttribute(key: string, value: string) {
    this.attributes.set(key, String(value))
  }

  setAttributeNS(_ns: string | null, key: string, value: string) {
    this.attributes.set(key, String(value))
  }

  removeAttribute(key: string) {
    this.attributes.delete(key)
  }

  getAttribute(key: string) {
    return this.attributes.get(key) ?? null
  }

  addEventListener(type: string, fn: (...args: unknown[]) => void) {
    ;(this._listeners[type] ||= []).push(fn)
  }

  removeEventListener(type: string, fn: (...args: unknown[]) => void) {
    if (!this._listeners[type]) return
    this._listeners[type] = this._listeners[type].filter((f) => f !== fn)
  }

  querySelectorAll(): NodeShim[] {
    return []
  }

  set textContent(value: string) {
    this.childNodes = []
    this._text = value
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
    const node = new NodeShim(3, '#text')
    node.nodeValue = String(text)
    node.ownerDocument = this
    return node
  }

  createComment(text: string) {
    const node = new NodeShim(8, '#comment')
    node.nodeValue = String(text)
    node.ownerDocument = this
    return node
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

describe('ObsidianMarkdown component lifecycle', () => {
  let doc: DocumentShim
  let renderSpy: jest.SpyInstance
  let chatView: TrackingComponent

  beforeEach(() => {
    doc = installDomShim()
    chatView = new TrackingComponent()
    chatView.load()

    const mockApp = {
      workspace: {
        getActiveFile: () => ({ path: 'note.md' }),
        openLinkText: jest.fn(),
        trigger: jest.fn(),
      },
    } as unknown as App

    ;(useApp as jest.Mock).mockReturnValue(mockApp)
    ;(useChatView as jest.Mock).mockReturnValue(chatView)

    renderSpy = jest.spyOn(MarkdownRenderer, 'render')
  })

  afterEach(() => {
    renderSpy.mockRestore()
  })

  it('retains at most 1 active child across 150 streamed updates and unloads prior 149 children', async () => {
    const nestedChildren: TrackingComponent[] = []
    renderSpy.mockImplementation(
      (
        _app: App,
        markdown: string,
        el: NodeShim,
        _sourcePath: string,
        component: Component,
      ) => {
        expect(component).not.toBe(chatView)
        const child = new TrackingComponent()
        nestedChildren.push(child)
        component.addChild(child)
        const p = doc.createElement('p')
        p.appendChild(doc.createTextNode(markdown))
        el.appendChild(p)
        return Promise.resolve()
      },
    )

    const host = doc.createElement('div')
    const root = createRoot(host as unknown as Element)

    for (let i = 0; i < 150; i += 1) {
      await act(async () => {
        root.render(
          createElement(ObsidianMarkdown, { content: `stream-frame-${i}` }),
        )
      })
      expect(chatView.activeChildren.size).toBe(1)
    }

    expect(nestedChildren).toHaveLength(150)
    expect(
      nestedChildren.slice(0, 149).every((child) => child.unloadCount === 1),
    ).toBe(true)
    expect(nestedChildren[149].loadCount).toBe(1)
    expect(nestedChildren[149].unloadCount).toBe(0)
    expect(host.textContent).toBe('stream-frame-149')

    await act(async () => {
      root.unmount()
    })

    expect(chatView.activeChildren.size).toBe(0)
    expect(nestedChildren[149].unloadCount).toBe(1)
  })

  it('keeps the previously committed render child loaded until the replacement render commits to the DOM', async () => {
    const nestedChildren: TrackingComponent[] = []
    const resolvers: (() => void)[] = []

    renderSpy.mockImplementation(
      (
        _app: App,
        markdown: string,
        el: NodeShim,
        _sourcePath: string,
        component: Component,
      ) => {
        const child = new TrackingComponent()
        nestedChildren.push(child)
        component.addChild(child)
        return new Promise<void>((resolve) => {
          resolvers.push(() => {
            const p = doc.createElement('p')
            p.appendChild(doc.createTextNode(markdown))
            el.appendChild(p)
            resolve()
          })
        })
      },
    )

    const host = doc.createElement('div')
    const root = createRoot(host as unknown as Element)

    await act(async () => {
      root.render(createElement(ObsidianMarkdown, { content: 'first-frame' }))
    })
    await act(async () => {
      resolvers[0]()
    })

    expect(host.textContent).toBe('first-frame')
    expect(nestedChildren[0].loadCount).toBe(1)
    expect(nestedChildren[0].unloadCount).toBe(0)

    await act(async () => {
      root.render(createElement(ObsidianMarkdown, { content: 'second-frame' }))
    })

    // While the second render is still in flight, the first render child must remain loaded.
    expect(host.textContent).toBe('first-frame')
    expect(nestedChildren[0].unloadCount).toBe(0)
    expect(nestedChildren[1].loadCount).toBe(1)

    await act(async () => {
      resolvers[1]()
    })

    expect(host.textContent).toBe('second-frame')
    expect(nestedChildren[0].unloadCount).toBe(1)
    expect(nestedChildren[1].unloadCount).toBe(0)
    expect(chatView.activeChildren.size).toBe(1)

    await act(async () => {
      root.unmount()
    })

    expect(chatView.activeChildren.size).toBe(0)
    expect(nestedChildren[1].unloadCount).toBe(1)
  })

  it('unloads and removes the active child on unmount including under React.StrictMode', async () => {
    const nestedChildren: TrackingComponent[] = []
    renderSpy.mockImplementation(
      (
        _app: App,
        markdown: string,
        el: NodeShim,
        _sourcePath: string,
        component: Component,
      ) => {
        const child = new TrackingComponent()
        nestedChildren.push(child)
        component.addChild(child)
        const p = doc.createElement('p')
        p.appendChild(doc.createTextNode(markdown))
        el.appendChild(p)
        return Promise.resolve()
      },
    )

    const host = doc.createElement('div')
    const root = createRoot(host as unknown as Element)

    await act(async () => {
      root.render(
        createElement(
          StrictMode,
          null,
          createElement(ObsidianMarkdown, { content: 'strict-mode-content' }),
        ),
      )
    })

    expect(host.textContent).toBe('strict-mode-content')
    expect(chatView.activeChildren.size).toBe(1)
    expect(nestedChildren.length).toBeGreaterThanOrEqual(2)
    expect(
      nestedChildren.slice(0, -1).every((child) => child.unloadCount === 1),
    ).toBe(true)
    expect(nestedChildren[nestedChildren.length - 1].unloadCount).toBe(0)

    await act(async () => {
      root.unmount()
    })

    expect(chatView.activeChildren.size).toBe(0)
    expect(nestedChildren.every((child) => child.unloadCount === 1)).toBe(true)
  })

  it('unloads both active and in-flight render children when unmounted mid-render', async () => {
    const nestedChildren: TrackingComponent[] = []
    const resolvers: (() => void)[] = []

    renderSpy.mockImplementation(
      (
        _app: App,
        markdown: string,
        el: NodeShim,
        _sourcePath: string,
        component: Component,
      ) => {
        const child = new TrackingComponent()
        nestedChildren.push(child)
        component.addChild(child)
        return new Promise<void>((resolve) => {
          resolvers.push(() => {
            const p = doc.createElement('p')
            p.appendChild(doc.createTextNode(markdown))
            el.appendChild(p)
            resolve()
          })
        })
      },
    )

    const host = doc.createElement('div')
    const root = createRoot(host as unknown as Element)

    await act(async () => {
      root.render(createElement(ObsidianMarkdown, { content: 'frame-1' }))
    })
    await act(async () => {
      resolvers[0]()
    })

    await act(async () => {
      root.render(createElement(ObsidianMarkdown, { content: 'frame-2' }))
    })

    await act(async () => {
      root.unmount()
    })

    // Committed child is unloaded immediately upon unmount.
    expect(nestedChildren[0].unloadCount).toBe(1)

    await act(async () => {
      resolvers[1]()
    })

    // In-flight child is unloaded once its promise settles, leaving 0 leaked children.
    expect(nestedChildren[1].unloadCount).toBe(1)
    expect(chatView.activeChildren.size).toBe(0)
  })
})
