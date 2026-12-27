import { App, Notice, TFile, WorkspaceLeaf } from 'obsidian'

import { openMarkdownFile } from '../../utils/obsidian'

import { MAX_OCR_SUMMARY_LINKS, OcrBatchController } from './ocrBatch'
import { OcrConvertFileOptions, OcrConvertFileResult } from './ocrConverter'
import { OcrConfigurationError } from './ocrErrors'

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

const mockErrorModalOpen = jest.fn()
const mockErrorModalCtor = jest.fn()

jest.mock('../../components/modals/ErrorModal', () => ({
  ErrorModal: jest.fn((...args: unknown[]) => {
    mockErrorModalCtor(...args)
    return {
      open: mockErrorModalOpen,
    }
  }),
}))

function createFile(path: string): TFile {
  const name = path.slice(path.lastIndexOf('/') + 1)
  return { path, name } as TFile
}

describe('OcrBatchController', () => {
  const openFileMock = jest.fn().mockResolvedValue(undefined)
  const revealLeafMock = jest.fn()
  const mockApp = {
    workspace: {
      getLeaf: jest.fn(() => ({ openFile: openFileMock })),
      revealLeaf: revealLeafMock,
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

    expect(convertFile).toHaveBeenCalledWith(
      pdf,
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    )
    expect(openFileMock).toHaveBeenCalledWith(md)
    expect(Notice).not.toHaveBeenCalled()
  })

  it('tracks single-PDF runs in activeBatches and aborts them via cancelRemaining()', async () => {
    const consoleErrorSpy = jest
      .spyOn(console, 'error')
      .mockImplementation(() => {})
    const pdf = createFile('docs/single.pdf')
    let capturedSignal: AbortSignal | undefined
    const convertFile = jest.fn(
      (_pdf: TFile, options?: OcrConvertFileOptions) => {
        capturedSignal = options?.signal
        return new Promise<TFile | null>((_resolve, reject) => {
          options?.signal?.addEventListener('abort', () => {
            const err = new Error('OCR was cancelled.')
            err.name = 'AbortError'
            reject(err)
          })
        })
      },
    )

    const controller = new OcrBatchController(mockApp, { convertFile })
    const runPromise = controller.convertPdfs([pdf])

    expect(controller.hasActiveBatchToCancel()).toBe(true)
    expect(capturedSignal?.aborted).toBe(false)

    expect(controller.cancelRemaining()).toBe(true)
    expect(capturedSignal?.aborted).toBe(true)
    expect(controller.hasActiveBatchToCancel()).toBe(false)

    await runPromise

    expect(openFileMock).not.toHaveBeenCalled()
    expect(consoleErrorSpy).not.toHaveBeenCalled()
    consoleErrorSpy.mockRestore()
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

  it('aborts batch in preflight when Mistral provider or API key is missing without starting requests or notices', async () => {
    const consoleErrorSpy = jest
      .spyOn(console, 'error')
      .mockImplementation(() => {})
    const pdfs = [createFile('1.pdf'), createFile('2.pdf'), createFile('3.pdf')]
    const convertFile = jest.fn()
    const validateConfiguration = jest.fn(() => {
      throw new OcrConfigurationError(
        'No API key is set for the "mistral" provider. Add it in Settings > Providers.',
        { reason: 'missing-api-key' },
      )
    })

    const controller = new OcrBatchController(mockApp, {
      convertFile,
      validateConfiguration,
    })
    await controller.convertPdfs(pdfs)

    expect(validateConfiguration).toHaveBeenCalledTimes(1)
    expect(convertFile).not.toHaveBeenCalled()
    expect(noticeInstances).toHaveLength(0)
    expect(mockErrorModalCtor).toHaveBeenCalledTimes(1)
    expect(mockErrorModalCtor).toHaveBeenCalledWith(
      mockApp,
      'Error',
      'No API key is set for the "mistral" provider. Add it in Settings > Providers.',
      undefined,
      { showSettingsButton: true },
    )
    expect(mockErrorModalOpen).toHaveBeenCalledTimes(1)
    consoleErrorSpy.mockRestore()
  })

  it.each([401, 403])(
    'fails fast on HTTP %i authentication error during a batch, hides progress notice, and opens one ErrorModal',
    async (status) => {
      const consoleErrorSpy = jest
        .spyOn(console, 'error')
        .mockImplementation(() => {})
      const pdfs = [
        createFile('1.pdf'),
        createFile('2.pdf'),
        createFile('3.pdf'),
      ]
      const authError = new OcrConfigurationError(
        'Mistral rejected your API key for OCR. Check your Mistral provider credentials in Settings > Providers.',
        {
          reason: 'authentication-failed',
          status,
          rawError: new Error(`Mistral OCR request failed (HTTP ${status})`),
        },
      )
      const convertFile = jest.fn().mockRejectedValueOnce(authError)
      const validateConfiguration = jest.fn()

      const controller = new OcrBatchController(mockApp, {
        convertFile,
        validateConfiguration,
      })
      await controller.convertPdfs(pdfs)

      expect(validateConfiguration).toHaveBeenCalledTimes(1)
      expect(convertFile).toHaveBeenCalledTimes(1)
      expect(convertFile).toHaveBeenCalledWith(
        pdfs[0],
        expect.objectContaining({
          suppressCompletionNotice: true,
          suppressConfigurationErrorModal: true,
        }),
      )

      // Only the progress notice was created and then hidden; no summary notice.
      expect(noticeInstances).toHaveLength(1)
      expect(noticeInstances[0].hide).toHaveBeenCalledTimes(1)

      expect(mockErrorModalCtor).toHaveBeenCalledTimes(1)
      expect(mockErrorModalCtor).toHaveBeenCalledWith(
        mockApp,
        'Error',
        authError.message,
        `Mistral OCR request failed (HTTP ${status})`,
        { showSettingsButton: true },
      )
      expect(mockErrorModalOpen).toHaveBeenCalledTimes(1)
      consoleErrorSpy.mockRestore()
    },
  )

  it('continues remaining PDFs when a non-authentication per-file error occurs and reports accurate summary', async () => {
    const consoleErrorSpy = jest
      .spyOn(console, 'error')
      .mockImplementation(() => {})
    const pdfs = [createFile('1.pdf'), createFile('2.pdf'), createFile('3.pdf')]
    const convertFile = jest.fn((pdf: TFile) => {
      if (pdf.path === '2.pdf') {
        return Promise.reject(new Error('Corrupt PDF'))
      }
      return Promise.resolve(createFile(pdf.path.replace('.pdf', '.md')))
    })

    const controller = new OcrBatchController(mockApp, {
      convertFile,
      validateConfiguration: jest.fn(),
    })
    await controller.convertPdfs(pdfs)

    expect(convertFile).toHaveBeenCalledTimes(3)
    expect(mockErrorModalCtor).not.toHaveBeenCalled()
    expect(noticeInstances).toHaveLength(2)

    const summaryFragment = noticeInstances[1].initialMessage as MockNode
    expect(collectText(summaryFragment)).toContain(
      'OCR finished: 2 of 3 PDFs converted.',
    )
    const links = findNodes(summaryFragment, (n) => n.tagName === 'A')
    expect(links.map((l) => l.textContent)).toEqual(['1.md', '3.md'])
    consoleErrorSpy.mockRestore()
  })

  it('aborts an in-flight multi-PDF run immediately via cancelRemaining() and skips all remaining files', async () => {
    const consoleErrorSpy = jest
      .spyOn(console, 'error')
      .mockImplementation(() => {})
    const pdfs = [createFile('1.pdf'), createFile('2.pdf')]
    const convertFile = jest.fn(
      (_pdf: TFile, options?: OcrConvertFileOptions) =>
        new Promise<TFile | null>((_resolve, reject) => {
          options?.signal?.addEventListener('abort', () => {
            const err = new Error('OCR was cancelled.')
            err.name = 'AbortError'
            reject(err)
          })
        }),
    )

    const controller = new OcrBatchController(mockApp, { convertFile })
    const batchPromise = controller.convertPdfs(pdfs)

    expect(controller.hasActiveBatchToCancel()).toBe(true)
    expect(controller.cancelRemaining()).toBe(true)
    expect(controller.hasActiveBatchToCancel()).toBe(false)

    await batchPromise

    expect(convertFile).toHaveBeenCalledTimes(1)
    expect(consoleErrorSpy).not.toHaveBeenCalled()
    expect(noticeInstances[1].initialMessage).toBe(
      'OCR cancelled: 0 of 2 PDFs converted (2 skipped).',
    )
    consoleErrorSpy.mockRestore()
  })

  it('does not call openFile when single-PDF conversion returns pending-review', async () => {
    const pdf = createFile('docs/one.pdf')
    const leaf = {} as WorkspaceLeaf
    const convertFile = jest.fn().mockResolvedValue({
      status: 'pending-review',
      targetPath: 'docs/one.md',
      leaf,
    } satisfies OcrConvertFileResult)
    const controller = new OcrBatchController(mockApp, { convertFile })

    await controller.convertPdfs([pdf])

    expect(openFileMock).not.toHaveBeenCalled()
    expect(Notice).not.toHaveBeenCalled()
  })

  it('reports pending ApplyView reviews separately instead of 0 converted and focuses review leaves on link click', async () => {
    const pdfs = [
      createFile('1.pdf'),
      createFile('2.pdf'),
      createFile('3.pdf'),
      createFile('4.pdf'),
    ]
    const leaves = pdfs.map(() => ({}) as WorkspaceLeaf)
    const convertFile = jest.fn((pdf: TFile) => {
      const idx = pdfs.indexOf(pdf)
      return Promise.resolve({
        status: 'pending-review',
        targetPath: pdf.path.replace('.pdf', '.md'),
        leaf: leaves[idx],
      } satisfies OcrConvertFileResult)
    })

    const controller = new OcrBatchController(mockApp, { convertFile })
    await controller.convertPdfs(pdfs)

    expect(convertFile).toHaveBeenCalledTimes(4)
    expect(noticeInstances).toHaveLength(2)

    const summaryFragment = noticeInstances[1].initialMessage as MockNode
    const summaryText = collectText(summaryFragment)
    expect(summaryText).toContain(
      'OCR ready for review: 4 of 4 PDFs awaiting approval (not saved yet).',
    )
    expect(summaryText).not.toContain('0 of 4 PDFs converted')
    expect(summaryText).toContain(`and ${4 - MAX_OCR_SUMMARY_LINKS} more`)

    const links = findNodes(summaryFragment, (n) => n.tagName === 'A')
    expect(links).toHaveLength(MAX_OCR_SUMMARY_LINKS)
    expect(links.map((l) => l.textContent)).toEqual(['1.md', '2.md', '3.md'])

    links[1].click()
    expect(revealLeafMock).toHaveBeenCalledWith(leaves[1])
    expect(openMarkdownFile).not.toHaveBeenCalled()
  })

  it('moves a staged review into convertedFiles when onReviewCommitted fires during the batch', async () => {
    const consoleErrorSpy = jest
      .spyOn(console, 'error')
      .mockImplementation(() => {})
    const pdfs = [createFile('1.pdf'), createFile('2.pdf'), createFile('3.pdf')]
    const leaf1 = {} as WorkspaceLeaf
    const leaf2 = {} as WorkspaceLeaf
    let commitFirstReview: ((file: TFile) => void) | undefined

    const convertFile = jest.fn(
      (pdf: TFile, options?: OcrConvertFileOptions) => {
        if (pdf.path === '1.pdf') {
          commitFirstReview = options?.onReviewCommitted
          return Promise.resolve({
            status: 'pending-review',
            targetPath: '1.md',
            leaf: leaf1,
          } satisfies OcrConvertFileResult)
        }
        if (pdf.path === '2.pdf') {
          // User accepts the first ApplyView while the second PDF is processing
          commitFirstReview?.(createFile('1.md'))
          return Promise.resolve({
            status: 'pending-review',
            targetPath: '2.md',
            leaf: leaf2,
          } satisfies OcrConvertFileResult)
        }
        return Promise.reject(new Error('Corrupt PDF'))
      },
    )

    const controller = new OcrBatchController(mockApp, { convertFile })
    await controller.convertPdfs(pdfs)

    expect(noticeInstances).toHaveLength(2)
    const summaryFragment = noticeInstances[1].initialMessage as MockNode
    const summaryText = collectText(summaryFragment)
    expect(summaryText).toContain(
      'OCR finished: 1 converted, 1 awaiting review of 3 PDFs.',
    )
    expect(summaryText).toContain('Pending review: ')

    const links = findNodes(summaryFragment, (n) => n.tagName === 'A')
    expect(links.map((l) => l.textContent)).toEqual(['1.md', '2.md'])

    links[0].click()
    expect(openMarkdownFile).toHaveBeenCalledWith(mockApp, '1.md')
    links[1].click()
    expect(revealLeafMock).toHaveBeenCalledWith(leaf2)
    consoleErrorSpy.mockRestore()
  })

  it('reports pending reviews accurately when a batch is cancelled mid-run', async () => {
    const pdfs = [createFile('1.pdf'), createFile('2.pdf'), createFile('3.pdf')]
    const leaf1 = {} as WorkspaceLeaf

    const convertFile = jest.fn(
      (pdf: TFile, options?: OcrConvertFileOptions) => {
        if (pdf.path === '1.pdf') {
          return Promise.resolve({
            status: 'pending-review',
            targetPath: '1.md',
            leaf: leaf1,
          } satisfies OcrConvertFileResult)
        }
        return new Promise<OcrConvertFileResult>((_resolve, reject) => {
          options?.signal?.addEventListener('abort', () => {
            const err = new Error('OCR was cancelled.')
            err.name = 'AbortError'
            reject(err)
          })
          controller.cancelRemaining()
        })
      },
    )

    const controller = new OcrBatchController(mockApp, { convertFile })
    await controller.convertPdfs(pdfs)

    expect(convertFile).toHaveBeenCalledTimes(2)
    expect(noticeInstances).toHaveLength(2)
    const summaryFragment = noticeInstances[1].initialMessage as MockNode
    expect(collectText(summaryFragment)).toContain(
      'OCR cancelled: 1 of 3 PDFs ready for review (2 skipped; not saved yet).',
    )
    const links = findNodes(summaryFragment, (n) => n.tagName === 'A')
    expect(links.map((l) => l.textContent)).toEqual(['1.md'])
    links[0].click()
    expect(revealLeafMock).toHaveBeenCalledWith(leaf1)
  })
})
