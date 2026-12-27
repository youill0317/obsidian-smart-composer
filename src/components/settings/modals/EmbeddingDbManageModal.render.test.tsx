import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import dayjs from 'dayjs'
import { act } from 'react'
import { Root, createRoot } from 'react-dom/client'

import {
  EmbeddingDbManageModalComponent,
  formatEmbeddingDbLastUpdated,
  getEmbeddingDbErrorMessage,
} from './EmbeddingDbManageModal'

const mockGetEmbeddingStats = jest.fn()

jest.mock('dayjs', () => ({
  __esModule: true,
  default: jest.requireActual('dayjs'),
}))
jest.mock('../../common/ReactModal', () => ({
  ReactModal: class ReactModal {},
}))
jest.mock('../../../contexts/app-context', () => ({
  AppProvider: ({ children }: { children?: unknown }) => children,
  useApp: () => ({}),
}))
jest.mock('../../../contexts/database-context', () => ({
  DatabaseProvider: ({ children }: { children?: unknown }) => children,
  useDatabase: () => ({
    getVectorManager: async () => ({
      getEmbeddingStats: mockGetEmbeddingStats,
    }),
  }),
}))
jest.mock('../../../contexts/settings-context', () => ({
  SettingsProvider: ({ children }: { children?: unknown }) => children,
  useSettings: () => ({
    settings: {
      embeddingModels: [
        {
          id: 'openai/text-embedding-3-small',
          providerId: 'openai',
          providerType: 'openai',
          model: 'text-embedding-3-small',
          dimension: 1536,
        },
      ],
      ragOptions: {
        chunkSize: 1000,
        excludePatterns: [],
        includePatterns: [],
      },
    },
  }),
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

function getTextContent(node: NodeShim): string {
  if (node.nodeType === 3) {
    return node.nodeValue ?? ''
  }
  return node.childNodes.map(getTextContent).join('')
}

function findAllByTag(node: NodeShim, tagName: string): NodeShim[] {
  const results: NodeShim[] = []
  const target = tagName.toUpperCase()
  const walk = (current: NodeShim) => {
    if (current.tagName === target) {
      results.push(current)
    }
    for (const child of current.childNodes) {
      walk(child)
    }
  }
  walk(node)
  return results
}

function findByRole(node: NodeShim, role: string): NodeShim | undefined {
  let found: NodeShim | undefined
  const walk = (current: NodeShim) => {
    if (found) return
    if (current.attributes.get('role') === role) {
      found = current
      return
    }
    for (const child of current.childNodes) {
      walk(child)
    }
  }
  walk(node)
  return found
}

function clickNode(node: NodeShim) {
  const record = node as unknown as Record<string, unknown>
  const reactPropsKey = Object.keys(record).find((key) =>
    key.startsWith('__reactProps$'),
  )
  const props = reactPropsKey
    ? (record[reactPropsKey] as { onClick?: () => void })
    : undefined
  if (!props?.onClick) {
    throw new Error(`No React onClick handler found on <${node.tagName}>`)
  }
  props.onClick()
}

async function flushPromises() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 20))
  })
}

describe('EmbeddingDbManageModal helpers', () => {
  it('formats positive timestamps and returns "Not available" for 0 or negative values', () => {
    expect(formatEmbeddingDbLastUpdated(0)).toBe('Not available')
    expect(formatEmbeddingDbLastUpdated(-100)).toBe('Not available')
    expect(formatEmbeddingDbLastUpdated(0)).not.toContain('1970-01-01')

    const ts = new Date('2026-05-10T12:34:56Z').getTime()
    expect(formatEmbeddingDbLastUpdated(ts)).toBe(
      dayjs(ts).format('YYYY-MM-DD HH:mm:ss'),
    )
  })

  it('extracts plain-language error messages cleanly', () => {
    expect(getEmbeddingDbErrorMessage(new Error('Disk I/O failure'))).toBe(
      'Disk I/O failure',
    )
    expect(getEmbeddingDbErrorMessage('Corrupt index')).toBe('Corrupt index')
    expect(getEmbeddingDbErrorMessage(null)).toBe(
      'An unexpected error occurred while loading embedding database stats.',
    )
  })
})

describe('EmbeddingDbManageModalComponent error and timestamp states', () => {
  let doc: DocumentShim
  let container: NodeShim
  let root: Root
  let queryClient: QueryClient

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

    mockGetEmbeddingStats.mockReset()
    queryClient = new QueryClient({
      defaultOptions: {
        queries: {
          gcTime: 0,
          retry: false,
        },
      },
    })

    container = doc.createElement('div')
    root = createRoot(container as unknown as HTMLElement)
  })

  afterEach(() => {
    act(() => {
      root.unmount()
    })
    queryClient.clear()
  })

  it('shows inline error with Retry button, hides empty table, and omits 1970-01-01 when initial load fails', async () => {
    mockGetEmbeddingStats.mockRejectedValueOnce(
      new Error('Failed to open vector store'),
    )

    act(() => {
      root.render(
        <QueryClientProvider client={queryClient}>
          <EmbeddingDbManageModalComponent />
        </QueryClientProvider>,
      )
    })
    await flushPromises()

    const text = getTextContent(container)
    expect(text).toContain('Failed to load embedding database stats')
    expect(text).toContain('Failed to open vector store')
    expect(text).toContain('Last updated: Not available')
    expect(text).not.toContain('1970-01-01')
    expect(findByRole(container, 'alert')).toBeDefined()
    expect(findAllByTag(container, 'table')).toHaveLength(0)

    const retryButton = findAllByTag(container, 'button').find(
      (btn) => getTextContent(btn) === 'Retry',
    )
    expect(retryButton).toBeDefined()
    if (!retryButton) throw new Error('Expected Retry button')

    // Clicking Retry recovers and renders the stats table
    mockGetEmbeddingStats.mockResolvedValueOnce([
      {
        model: 'openai/text-embedding-3-small',
        rowCount: 128,
        totalDataBytes: 2_500_000,
      },
    ])

    act(() => {
      clickNode(retryButton)
    })
    await flushPromises()

    const recoveredText = getTextContent(container)
    expect(mockGetEmbeddingStats).toHaveBeenCalledTimes(2)
    expect(findAllByTag(container, 'table')).toHaveLength(1)
    expect(findByRole(container, 'alert')).toBeUndefined()
    expect(recoveredText).toContain('openai/text-embedding-3-small')
    expect(recoveredText).toContain('128')
    expect(recoveredText).not.toContain('Not available')
    expect(recoveredText).not.toContain('1970-01-01')
  })

  it('keeps existing table visible and displays a compact error above it when a manual refresh fails', async () => {
    mockGetEmbeddingStats.mockResolvedValueOnce([
      {
        model: 'openai/text-embedding-3-small',
        rowCount: 64,
        totalDataBytes: 1_200_000,
      },
    ])

    act(() => {
      root.render(
        <QueryClientProvider client={queryClient}>
          <EmbeddingDbManageModalComponent />
        </QueryClientProvider>,
      )
    })
    await flushPromises()

    expect(findAllByTag(container, 'table')).toHaveLength(1)
    expect(getTextContent(container)).toContain('openai/text-embedding-3-small')
    expect(findByRole(container, 'alert')).toBeUndefined()

    // Trigger manual refresh that fails
    mockGetEmbeddingStats.mockRejectedValueOnce(new Error('Database busy'))
    const refreshButton = findAllByTag(container, 'button').find(
      (btn) => btn.attributes.get('aria-label') === 'Refresh',
    )
    expect(refreshButton).toBeDefined()
    if (!refreshButton) throw new Error('Expected Refresh button')

    act(() => {
      clickNode(refreshButton)
    })
    await flushPromises()

    const text = getTextContent(container)
    expect(findByRole(container, 'alert')).toBeDefined()
    expect(text).toContain('Failed to refresh embedding database stats')
    expect(text).toContain('Database busy')
    expect(findAllByTag(container, 'table')).toHaveLength(1)
    expect(text).toContain('openai/text-embedding-3-small')
    expect(text).toContain('64')
    expect(text).not.toContain('1970-01-01')
  })
})
