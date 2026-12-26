import { App, Notice, TFile } from 'obsidian'

import { openMarkdownFile } from '../../utils/obsidian'

import { MAX_OCR_SUMMARY_LINKS, OcrBatchController } from './ocrBatch'
import { OcrConvertFileOptions } from './ocrConverter'

type MockNode = {
  tagName?: string
  textContent: string
  className: string
  href: string
  type: string
  children: MockNode[]
  listeners: Record<
    string,
    ((event: {
      preventDefault: () => void
      stopPropagation: () => void
    }) => void)[]
  >
  appendChild: (child: MockNode) => MockNode
  addEventListener: (
    event: string,
    handler: (event: {
      preventDefault: () => void
      stopPropagation: () => void
    }) => void,
  ) => void
  click: () => void
}

function createMockNode(tagName?: string, text = ''): MockNode {
  const node: MockNode = {
    tagName,
    textContent: text,
    className: '',
    href: '',
    type: '',
    children: [],
    listeners: {},
    appendChild(child: MockNode) {
      node.children.push(child)
      return child
    },
    addEventListener(event, handler) {
      node.listeners[event] ??= []
      node.listeners[event].push(handler)
    },
    click() {
      const event = {
        preventDefault: jest.fn(),
        stopPropagation: jest.fn(),
      }
      for (const handler of node.listeners.click ?? []) {
        handler(event)
      }
    },
  }
  return node
}

function collectText(node: MockNode): string {
  if (node.children.length === 0) return node.textContent
  return node.children.map(collectText).join('')
}

function findNodes(
  node: MockNode,
  predicate: (n: MockNode) => boolean,
): MockNode[] {
  const results: MockNode[] = []
  if (predicate(node)) results.push(node)
  for (const child of node.children) {
    results.push(...findNodes(child, predicate))
  }
  return results
}

function createMockDocument() {
  return {
    createDocumentFragment: jest.fn(() => createMockNode('#fragment')),
    createElement: jest.fn((tag: string) => createMockNode(tag.toUpperCase())),
    createTextNode: jest.fn((text: string) => createMockNode('#text', text)),
  }
}

type MockNoticeInstance = {
  initialMessage: unknown
  duration?: number
  messageEl: { ownerDocument: ReturnType<typeof createMockDocument> }
  messages: unknown[]
  setMessage: jest.Mock
  hide: jest.Mock
}

const noticeInstances: MockNoticeInstance[] = []
let mockDoc: ReturnType<typeof createMockDocument>

jest.mock('obsidian', () => ({
  Notice: jest.fn((message: unknown, duration?: number) => {
    const instance: MockNoticeInstance = {
      initialMessage: message,
      duration,
      messageEl: { ownerDocument: mockDoc },
      messages: [message],
      setMessage: jest.fn((next: unknown) => {
        instance.messages.push(next)
      }),
      hide: jest.fn(),
    }
    noticeInstances.push(instance)
    return instance
  }),
}))

jest.mock('../../utils/obsidian', () => ({
  openMarkdownFile: jest.fn(),
}))

function createFile(path: string): TFile {
  const name = path.slice(path.lastIndexOf('/') + 1)
  return { path, name } as TFile
}

describe('OcrBatchController', () => {
  const openFileMock = jest.fn().mockResolvedValue(undefined)
  const mockApp = {
    workspace: {
      getLeaf: jest.fn(() => ({ openFile: openFileMock })),
    },
  } as unknown as App

  beforeEach(() => {
    jest.clearAllMocks()
    noticeInstances.length = 0
    mockDoc = createMockDocument()
    ;(globalThis as unknown as { document?: unknown }).document = mockDoc
  })

  afterAll(() => {
    delete (globalThis as unknown as { document?: unknown }).document
  })

  it('preserves lightweight single-PDF conversion and auto-opens the converted note', async () => {
    const pdf = createFile('docs/one.pdf')
    const md = createFile('docs/one.md')
    const convertFile = jest.fn().mockResolvedValue(md)
    const controller = new OcrBatchController(mockApp, { convertFile })

    await controller.convertPdfs([pdf])

    expect(convertFile).toHaveBeenCalledWith(pdf)
    expect(openFileMock).toHaveBeenCalledWith(md)
    expect(Notice).not.toHaveBeenCalled()
  })

  it('shows i of N progress and cancels remaining queued files when Cancel remaining button is clicked', async () => {
    const pdfs = [createFile('a.pdf'), createFile('b.pdf'), createFile('c.pdf')]
    let resolveFirst!: (file: TFile | null) => void
    const convertFile = jest.fn(
      (pdf: TFile, options?: OcrConvertFileOptions) => {
        options?.onStatus?.(`Running OCR on ${pdf.name}...`)
        if (pdf.path === 'a.pdf') {
          return new Promise<TFile | null>((resolve) => {
            resolveFirst = resolve
          })
        }
        return Promise.resolve(createFile(pdf.path.replace('.pdf', '.md')))
      },
    )

    const controller = new OcrBatchController(mockApp, { convertFile })
    const batchPromise = controller.convertPdfs(pdfs)

    // Progress notice created for 1 of 3
    expect(noticeInstances).toHaveLength(1)
    expect(controller.hasActiveBatchToCancel()).toBe(true)

    const progressNotice = noticeInstances[0]
    const latestFragment = progressNotice.messages[
      progressNotice.messages.length - 1
    ] as MockNode
    expect(collectText(latestFragment)).toContain(
      'OCR 1 of 3: Running OCR on a.pdf...',
    )

    const cancelButtons = findNodes(
      latestFragment,
      (n) => n.tagName === 'BUTTON' && n.textContent === 'Cancel remaining',
    )
    expect(cancelButtons).toHaveLength(1)

    // Click Cancel remaining while first PDF is still in flight
    cancelButtons[0].click()
    expect(controller.hasActiveBatchToCancel()).toBe(false)

    const cancellingFragment = progressNotice.messages[
      progressNotice.messages.length - 1
    ] as MockNode
    expect(collectText(cancellingFragment)).toContain(
      'Cancelling remaining files after current PDF finishes',
    )

    // Finish the in-flight first PDF
    resolveFirst(createFile('a.md'))
    await batchPromise

    // Remaining queued files (b.pdf, c.pdf) were skipped
    expect(convertFile).toHaveBeenCalledTimes(1)
    expect(progressNotice.hide).toHaveBeenCalledTimes(1)

    // Summary notice reports 1 of 3 converted (2 skipped) with clickable link
    expect(noticeInstances).toHaveLength(2)
    const summaryFragment = noticeInstances[1].initialMessage as MockNode
    expect(collectText(summaryFragment)).toContain(
      'OCR cancelled: 1 of 3 PDFs converted (2 skipped).',
    )
    const links = findNodes(summaryFragment, (n) => n.tagName === 'A')
    expect(links).toHaveLength(1)
    expect(links[0].textContent).toBe('a.md')

    links[0].click()
    expect(openMarkdownFile).toHaveBeenCalledWith(mockApp, 'a.md')
  })

  it('cancels remaining queued files via cancelRemaining() command helper', async () => {
    const pdfs = [createFile('1.pdf'), createFile('2.pdf'), createFile('3.pdf')]
    let resolveFirst!: (file: TFile | null) => void
    const convertFile = jest.fn((pdf: TFile) => {
      if (pdf.path === '1.pdf') {
        return new Promise<TFile | null>((resolve) => {
          resolveFirst = resolve
        })
      }
      return Promise.resolve(createFile(pdf.path.replace('.pdf', '.md')))
    })

    const controller = new OcrBatchController(mockApp, { convertFile })
    const batchPromise = controller.convertPdfs(pdfs)

    expect(controller.hasActiveBatchToCancel()).toBe(true)
    expect(controller.cancelRemaining()).toBe(true)
    expect(controller.hasActiveBatchToCancel()).toBe(false)

    resolveFirst(createFile('1.md'))
    await batchPromise

    expect(convertFile).toHaveBeenCalledTimes(1)
  })

  it('caps summary notice note links at MAX_OCR_SUMMARY_LINKS and shows remaining count', async () => {
    const pdfs = [
      createFile('1.pdf'),
      createFile('2.pdf'),
      createFile('3.pdf'),
      createFile('4.pdf'),
      createFile('5.pdf'),
    ]
    const convertFile = jest.fn((pdf: TFile) =>
      Promise.resolve(createFile(pdf.path.replace('.pdf', '.md'))),
    )

    const controller = new OcrBatchController(mockApp, { convertFile })
    await controller.convertPdfs(pdfs)

    expect(convertFile).toHaveBeenCalledTimes(5)
    expect(noticeInstances).toHaveLength(2)

    const summaryFragment = noticeInstances[1].initialMessage as MockNode
    const summaryText = collectText(summaryFragment)
    expect(summaryText).toContain('OCR finished: 5 of 5 PDFs converted.')
    expect(summaryText).toContain(`and ${5 - MAX_OCR_SUMMARY_LINKS} more`)

    const links = findNodes(summaryFragment, (n) => n.tagName === 'A')
    expect(links).toHaveLength(MAX_OCR_SUMMARY_LINKS)
    expect(links.map((l) => l.textContent)).toEqual(['1.md', '2.md', '3.md'])

    links[1].click()
    expect(openMarkdownFile).toHaveBeenCalledWith(mockApp, '2.md')
  })
})
