import { Platform, TFile } from 'obsidian'
import { act, createElement } from 'react'
import { Root, createRoot } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'

import { useApp } from '../../../contexts/app-context'
import {
  MentionableBlock,
  MentionableFile,
  MentionableImage,
  MentionableUrl,
} from '../../../types/mentionable'
import {
  getMentionableKey,
  serializeMentionable,
} from '../../../utils/chat/mentionable'
import { readTFileContent } from '../../../utils/obsidian'

import { MentionableContentPreview } from './MentionableContentPreview'

jest.mock('../../../contexts/app-context', () => ({
  useApp: jest.fn(),
}))

jest.mock('../../../utils/obsidian', () => ({
  readTFileContent: jest.fn(),
}))

const mockObsidianMarkdown = jest.fn(({ content }: { content: string }) =>
  createElement('div', { 'data-testid': 'markdown-preview' }, content),
)

jest.mock('../ObsidianMarkdown', () => ({
  ObsidianMarkdown: (props: { content: string }) => mockObsidianMarkdown(props),
}))

const mockUseApp = useApp as jest.Mock
const mockReadTFileContent = readTFileContent as jest.Mock

function renderPreview(props: Parameters<typeof MentionableContentPreview>[0]) {
  return renderToStaticMarkup(createElement(MentionableContentPreview, props))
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

  set textContent(value: string) {
    this.childNodes = []
    if (value !== '') {
      const textNode = new NodeShim(3, '#text')
      textNode.nodeValue = String(value)
      textNode.parentNode = this
      textNode.ownerDocument = this.ownerDocument
      this.childNodes.push(textNode)
    }
  }

  get textContent(): string {
    if (this.nodeType === 3) {
      return this.nodeValue ?? ''
    }
    return this.childNodes.map((child) => child.textContent).join('')
  }

  setAttribute(name: string, value: string) {
    this.attributes.set(name, String(value))
  }

  removeAttribute(name: string) {
    this.attributes.delete(name)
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

async function flushMicrotasks() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 10))
  })
}

function createDeferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

describe('MentionableContentPreview mobile URL notice', () => {
  const originalIsDesktop = Platform.isDesktop
  const urlMentionable: MentionableUrl = {
    type: 'url',
    url: 'https://example.com/article',
  }
  const urlKey = getMentionableKey(serializeMentionable(urlMentionable))

  beforeEach(() => {
    mockUseApp.mockReturnValue({})
    mockReadTFileContent.mockReset()
  })

  afterEach(() => {
    Platform.isDesktop = originalIsDesktop
  })

  it('returns nothing for url mentionables on desktop', () => {
    Platform.isDesktop = true

    const html = renderPreview({
      displayedMentionableKey: urlKey,
      mentionables: [urlMentionable],
      onConvertUrlToPlainText: jest.fn(),
      onRemoveMentionable: jest.fn(),
    })

    expect(html).toBe('')
  })

  it('renders an inline desktop-only explanation without action buttons in read-only mode on mobile', () => {
    Platform.isDesktop = false

    const html = renderPreview({
      displayedMentionableKey: urlKey,
      mentionables: [urlMentionable],
    })

    expect(html).toContain('smtcmp-chat-user-input-url-mobile-notice')
    expect(html).toContain(
      'URL fetching is only supported on desktop for security reasons.',
    )
    expect(html).not.toContain('Keep as plain text')
    expect(html).not.toContain('Remove')
  })

  it('renders one-click recovery buttons in editable mode on mobile', () => {
    Platform.isDesktop = false

    const html = renderPreview({
      displayedMentionableKey: urlKey,
      mentionables: [urlMentionable],
      onConvertUrlToPlainText: jest.fn(),
      onRemoveMentionable: jest.fn(),
    })

    expect(html).toContain('smtcmp-chat-user-input-url-mobile-notice')
    expect(html).toContain('Keep as plain text')
    expect(html).toContain('Remove')
  })
})

describe('MentionableContentPreview async file and block loading', () => {
  let doc: DocumentShim
  let container: NodeShim
  let root: Root

  beforeEach(() => {
    doc = new DocumentShim()
    const g = globalThis as Record<string, unknown>
    g.window = globalThis
    g.document = doc
    g.HTMLElement = NodeShim
    g.Element = NodeShim
    g.Node = NodeShim
    g.HTMLIFrameElement = class HTMLIFrameElement extends NodeShim {}
    g.IS_REACT_ACT_ENVIRONMENT = true

    mockUseApp.mockReturnValue({ vault: {} })
    mockReadTFileContent.mockReset()
    mockObsidianMarkdown.mockClear()

    container = doc.createElement('div')
    root = createRoot(container as unknown as HTMLElement)
  })

  afterEach(() => {
    act(() => {
      root.unmount()
    })
  })

  it('loads file mentionable content and truncates to 20,000 characters', async () => {
    const fileMentionable: MentionableFile = {
      type: 'file',
      file: { path: 'notes/long.md' } as TFile,
    }
    const key = getMentionableKey(serializeMentionable(fileMentionable))
    const longContent = 'a'.repeat(25_000)
    mockReadTFileContent.mockResolvedValueOnce(longContent)

    act(() => {
      root.render(
        createElement(MentionableContentPreview, {
          displayedMentionableKey: key,
          mentionables: [fileMentionable],
        }),
      )
    })
    await flushMicrotasks()

    expect(mockReadTFileContent).toHaveBeenCalledTimes(1)
    expect(container.textContent).toHaveLength(20_000)
    expect(container.textContent).toBe('a'.repeat(20_000))
  })

  it('loads block mentionable content sliced to startLine..endLine', async () => {
    const blockMentionable: MentionableBlock = {
      type: 'block',
      file: { path: 'notes/block.md' } as TFile,
      content: 'line 2\nline 3',
      startLine: 2,
      endLine: 3,
    }
    const key = getMentionableKey(serializeMentionable(blockMentionable))
    mockReadTFileContent.mockResolvedValueOnce('line 1\nline 2\nline 3\nline 4')

    act(() => {
      root.render(
        createElement(MentionableContentPreview, {
          displayedMentionableKey: key,
          mentionables: [blockMentionable],
        }),
      )
    })
    await flushMicrotasks()

    expect(container.textContent).toBe('line 2\nline 3')
  })

  it('ignores stale async reads when selection changes before the first read finishes', async () => {
    const fileA: MentionableFile = {
      type: 'file',
      file: { path: 'notes/a.md' } as TFile,
    }
    const fileB: MentionableFile = {
      type: 'file',
      file: { path: 'notes/b.md' } as TFile,
    }
    const keyA = getMentionableKey(serializeMentionable(fileA))
    const keyB = getMentionableKey(serializeMentionable(fileB))

    const deferredA = createDeferred<string>()
    const deferredB = createDeferred<string>()
    mockReadTFileContent
      .mockReturnValueOnce(deferredA.promise)
      .mockReturnValueOnce(deferredB.promise)

    act(() => {
      root.render(
        createElement(MentionableContentPreview, {
          displayedMentionableKey: keyA,
          mentionables: [fileA, fileB],
        }),
      )
    })

    act(() => {
      root.render(
        createElement(MentionableContentPreview, {
          displayedMentionableKey: keyB,
          mentionables: [fileA, fileB],
        }),
      )
    })

    deferredB.resolve('Content from B')
    await flushMicrotasks()
    expect(container.textContent).toBe('Content from B')

    deferredA.resolve('Stale content from A')
    await flushMicrotasks()
    expect(container.textContent).toBe('Content from B')
  })

  it('does not render previous note content on the initial render when switching to another note', async () => {
    const fileA: MentionableFile = {
      type: 'file',
      file: { path: 'notes/a.md' } as TFile,
    }
    const fileB: MentionableFile = {
      type: 'file',
      file: { path: 'notes/b.md' } as TFile,
    }
    const keyA = getMentionableKey(serializeMentionable(fileA))
    const keyB = getMentionableKey(serializeMentionable(fileB))

    const deferredB = createDeferred<string>()
    mockReadTFileContent
      .mockResolvedValueOnce('Content from A')
      .mockReturnValueOnce(deferredB.promise)

    act(() => {
      root.render(
        createElement(MentionableContentPreview, {
          displayedMentionableKey: keyA,
          mentionables: [fileA, fileB],
        }),
      )
    })
    await flushMicrotasks()
    expect(container.textContent).toBe('Content from A')

    mockObsidianMarkdown.mockClear()

    act(() => {
      root.render(
        createElement(MentionableContentPreview, {
          displayedMentionableKey: keyB,
          mentionables: [fileA, fileB],
        }),
      )
    })

    expect(mockObsidianMarkdown).not.toHaveBeenCalled()
    expect(container.textContent).toBe('')

    deferredB.resolve('Content from B')
    await flushMicrotasks()
    expect(container.textContent).toBe('Content from B')
  })

  it('does not render previous note content on the initial render when switching to an image', async () => {
    const fileA: MentionableFile = {
      type: 'file',
      file: { path: 'notes/a.md' } as TFile,
    }
    const imageMentionable: MentionableImage = {
      type: 'image',
      name: 'diagram.png',
      mimeType: 'image/png',
      data: 'data:image/png;base64,AAAA',
    }
    const keyA = getMentionableKey(serializeMentionable(fileA))
    const imageKey = getMentionableKey(serializeMentionable(imageMentionable))

    mockReadTFileContent.mockResolvedValueOnce('Content from A')

    act(() => {
      root.render(
        createElement(MentionableContentPreview, {
          displayedMentionableKey: keyA,
          mentionables: [fileA, imageMentionable],
        }),
      )
    })
    await flushMicrotasks()
    expect(container.textContent).toBe('Content from A')

    mockObsidianMarkdown.mockClear()

    act(() => {
      root.render(
        createElement(MentionableContentPreview, {
          displayedMentionableKey: imageKey,
          mentionables: [fileA, imageMentionable],
        }),
      )
    })

    expect(mockObsidianMarkdown).not.toHaveBeenCalled()
    const wrapper = container.childNodes[0]
    const img = wrapper?.childNodes[0]
    expect(img?.tagName).toBe('IMG')
    expect(img?.attributes.get('src')).toBe(imageMentionable.data)
    expect(img?.attributes.get('alt')).toBe(imageMentionable.name)
  })

  it('logs read errors and keeps preview empty without unhandled rejections', async () => {
    const consoleErrorSpy = jest
      .spyOn(console, 'error')
      .mockImplementation(() => {})

    try {
      const fileMentionable: MentionableFile = {
        type: 'file',
        file: { path: 'notes/missing.md' } as TFile,
      }
      const key = getMentionableKey(serializeMentionable(fileMentionable))
      mockReadTFileContent.mockRejectedValueOnce(new Error('File not found'))

      act(() => {
        root.render(
          createElement(MentionableContentPreview, {
            displayedMentionableKey: key,
            mentionables: [fileMentionable],
          }),
        )
      })
      await flushMicrotasks()

      expect(container.textContent).toBe('')
      expect(consoleErrorSpy).toHaveBeenCalledWith(
        'Failed to read mentionable preview content:',
        expect.any(Error),
      )
    } finally {
      consoleErrorSpy.mockRestore()
    }
  })
})
