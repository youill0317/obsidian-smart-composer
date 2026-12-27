import { App, TFile } from 'obsidian'

import {
  OcrBatchConflictChoice,
  promptOcrBatchConflictPolicy,
} from '../../components/modals/OcrBatchConflictModal'
import { openMarkdownFile } from '../../utils/obsidian'

import { MAX_OCR_SUMMARY_LINKS, OcrBatchController } from './ocrBatch'
import { OcrConvertFileOptions } from './ocrConverter'
import { OcrCancelledError, OcrConfigurationError } from './ocrErrors'

type MockEvent = {
  preventDefault: jest.Mock
  stopPropagation: jest.Mock
}

type MockNode = {
  tagName?: string
  textContent: string
  className: string
  href: string
  type: string
  children: MockNode[]
  listeners: Record<string, ((event: MockEvent) => void)[]>
  appendChild: (child: MockNode) => MockNode
  addEventListener: (event: string, handler: (event: MockEvent) => void) => void
  click: () => MockEvent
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
      const event: MockEvent = {
        preventDefault: jest.fn(),
        stopPropagation: jest.fn(),
      }
      for (const handler of node.listeners.click ?? []) {
        handler(event)
      }
      return event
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
  containerEl: { isConnected: boolean }
  messageEl: {
    ownerDocument: ReturnType<typeof createMockDocument>
    isConnected: boolean
  }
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
      containerEl: { isConnected: true },
      messageEl: { ownerDocument: mockDoc, isConnected: true },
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

jest.mock('../../components/modals/OcrBatchConflictModal', () => ({
  promptOcrBatchConflictPolicy: jest.fn<
    Promise<OcrBatchConflictChoice>,
    [App, string[]]
  >(),
}))

const mockPromptConflictPolicy =
  promptOcrBatchConflictPolicy as jest.MockedFunction<
    typeof promptOcrBatchConflictPolicy
  >

function createFile(path: string): TFile {
  const name = path.slice(path.lastIndexOf('/') + 1)
  return { path, name } as TFile
}

describe('OcrBatchController', () => {
  const openFileMock = jest.fn().mockResolvedValue(undefined)
  let existingVaultFiles: Map<string, TFile>
  let mockApp: App

  beforeEach(() => {
    jest.clearAllMocks()
    noticeInstances.length = 0
    mockDoc = createMockDocument()
    ;(globalThis as unknown as { document?: unknown }).document = mockDoc
    existingVaultFiles = new Map()
    mockApp = {
      workspace: {
        getLeaf: jest.fn(() => ({ openFile: openFileMock })),
      },
      vault: {
        getAbstractFileByPath: jest.fn(
          (p: string) => existingVaultFiles.get(p) ?? null,
        ),
      },
    } as unknown as App
  })

  afterAll(() => {
    delete (globalThis as unknown as { document?: unknown }).document
  })

  it('routes single-PDF runs through OcrBatchController with progress notice and auto-opens on success', async () => {
    const pdf = createFile('docs/one.pdf')
    const md = createFile('docs/one.md')
    const convertFile = jest.fn(
      (_file: TFile, options?: OcrConvertFileOptions) => {
        options?.onStatus?.('Running OCR on one.pdf...')
        return Promise.resolve(md)
      },
    )
    const controller = new OcrBatchController(mockApp, { convertFile })

    await controller.convertPdfs([pdf])

    expect(convertFile).toHaveBeenCalledWith(
      pdf,
      expect.objectContaining({
        suppressCompletionNotice: false,
        suppressConfigurationErrorModal: true,
        suppressErrorNotice: true,
        overwritePolicy: 'ask',
        signal: expect.any(AbortSignal),
      }),
    )
    expect(openFileMock).toHaveBeenCalledWith(md)
    expect(noticeInstances).toHaveLength(1)
    expect(noticeInstances[0].hide).toHaveBeenCalledTimes(1)
    const latestFragment = noticeInstances[0].messages[
      noticeInstances[0].messages.length - 1
    ] as MockNode
    expect(collectText(latestFragment)).toContain(
      'OCR: Running OCR on one.pdf...',
    )
  })

  it('prevents accidental click dismissal and recreates detached progress notice on next update', async () => {
    const pdf = createFile('docs/large.pdf')
    const md = createFile('docs/large.md')
    let reportStatus: ((msg: string) => void) | undefined
    let resolveConvert!: (file: TFile | null) => void

    const convertFile = jest.fn(
      (_file: TFile, options?: OcrConvertFileOptions) => {
        reportStatus = options?.onStatus
        return new Promise<TFile | null>((resolve) => {
          resolveConvert = resolve
        })
      },
    )

    const controller = new OcrBatchController(mockApp, { convertFile })
    const runPromise = controller.convertPdfs([pdf])

    expect(noticeInstances).toHaveLength(1)
    const firstNotice = noticeInstances[0]
    const initialFragment = firstNotice.messages[
      firstNotice.messages.length - 1
    ] as MockNode
    const containers = findNodes(
      initialFragment,
      (n) => n.className === 'smtcmp-ocr-notice',
    )
    expect(containers).toHaveLength(1)

    // Clicking non-button notice content stops propagation so Obsidian does not dismiss it
    const clickEvent = containers[0].click()
    expect(clickEvent.stopPropagation).toHaveBeenCalledTimes(1)

    // Simulate external detachment of the progress notice
    firstNotice.containerEl.isConnected = false
    reportStatus?.('Running OCR on large.pdf...')

    expect(firstNotice.hide).toHaveBeenCalledTimes(1)
    expect(noticeInstances).toHaveLength(2)
    const recreatedNotice = noticeInstances[1]
    const recreatedFragment = recreatedNotice.messages[
      recreatedNotice.messages.length - 1
    ] as MockNode
    expect(collectText(recreatedFragment)).toContain(
      'OCR: Running OCR on large.pdf...',
    )

    resolveConvert(md)
    await runPromise

    expect(recreatedNotice.hide).toHaveBeenCalledTimes(1)
    expect(openFileMock).toHaveBeenCalledWith(md)
  })

  it('cancels an in-flight single-PDF run via the Cancel button promptly without opening any file', async () => {
    const pdf = createFile('docs/slow.pdf')
    let receivedSignal: AbortSignal | undefined
    const convertFile = jest.fn(
      (_file: TFile, options?: OcrConvertFileOptions) => {
        receivedSignal = options?.signal
        options?.onStatus?.('Running OCR on slow.pdf...')
        return new Promise<TFile | null>(() => {})
      },
    )

    const controller = new OcrBatchController(mockApp, { convertFile })
    const runPromise = controller.convertPdfs([pdf])

    expect(controller.hasActiveBatchToCancel()).toBe(true)
    const progressNotice = noticeInstances[0]
    const latestFragment = progressNotice.messages[
      progressNotice.messages.length - 1
    ] as MockNode
    const cancelButtons = findNodes(
      latestFragment,
      (n) => n.tagName === 'BUTTON' && n.textContent === 'Cancel',
    )
    expect(cancelButtons).toHaveLength(1)

    cancelButtons[0].click()
    await runPromise

    expect(receivedSignal?.aborted).toBe(true)
    expect(controller.hasActiveBatchToCancel()).toBe(false)
    expect(progressNotice.hide).toHaveBeenCalledTimes(1)
    expect(openFileMock).not.toHaveBeenCalled()
    expect(noticeInstances).toHaveLength(1)
  })

  it('cancels an in-flight single-PDF run via cancelRemaining() command helper', async () => {
    const pdf = createFile('docs/cmd.pdf')
    let receivedSignal: AbortSignal | undefined
    const convertFile = jest.fn(
      (_file: TFile, options?: OcrConvertFileOptions) => {
        receivedSignal = options?.signal
        return new Promise<TFile | null>(() => {})
      },
    )

    const controller = new OcrBatchController(mockApp, { convertFile })
    const runPromise = controller.convertPdfs([pdf])

    expect(controller.hasActiveBatchToCancel()).toBe(true)
    expect(controller.cancelRemaining()).toBe(true)
    expect(controller.hasActiveBatchToCancel()).toBe(false)

    await runPromise

    expect(receivedSignal?.aborted).toBe(true)
    expect(noticeInstances[0].hide).toHaveBeenCalledTimes(1)
    expect(openFileMock).not.toHaveBeenCalled()
  })

  it('shows i of N progress and cancels an in-flight multi-PDF batch promptly when Cancel is clicked', async () => {
    const pdfs = [createFile('a.pdf'), createFile('b.pdf'), createFile('c.pdf')]
    let resolveFirst!: (file: TFile | null) => void
    let secondStarted!: () => void
    const secondInFlight = new Promise<void>((resolve) => {
      secondStarted = resolve
    })

    const convertFile = jest.fn(
      (pdf: TFile, options?: OcrConvertFileOptions) => {
        options?.onStatus?.(`Running OCR on ${pdf.name}...`)
        if (pdf.path === 'a.pdf') {
          return new Promise<TFile | null>((resolve) => {
            resolveFirst = resolve
          })
        }
        if (pdf.path === 'b.pdf') {
          secondStarted()
          return new Promise<TFile | null>(() => {})
        }
        return Promise.resolve(createFile(pdf.path.replace('.pdf', '.md')))
      },
    )

    const controller = new OcrBatchController(mockApp, { convertFile })
    const batchPromise = controller.convertPdfs(pdfs)

    expect(noticeInstances).toHaveLength(1)
    expect(controller.hasActiveBatchToCancel()).toBe(true)

    const progressNotice = noticeInstances[0]
    let latestFragment = progressNotice.messages[
      progressNotice.messages.length - 1
    ] as MockNode
    expect(collectText(latestFragment)).toContain(
      'OCR 1 of 3: Running OCR on a.pdf...',
    )

    // Complete first PDF, then cancel while second PDF is in flight
    resolveFirst(createFile('a.md'))
    await secondInFlight

    latestFragment = progressNotice.messages[
      progressNotice.messages.length - 1
    ] as MockNode
    const cancelButtons = findNodes(
      latestFragment,
      (n) => n.tagName === 'BUTTON' && n.textContent === 'Cancel',
    )
    expect(cancelButtons).toHaveLength(1)

    cancelButtons[0].click()
    await batchPromise

    expect(convertFile).toHaveBeenCalledTimes(2)
    expect(progressNotice.hide).toHaveBeenCalledTimes(1)

    // Summary notice reports 1 of 3 converted (2 cancelled) with clickable link
    expect(noticeInstances).toHaveLength(2)
    const summaryNotice = noticeInstances[1]
    const summaryFragment = summaryNotice.messages[
      summaryNotice.messages.length - 1
    ] as MockNode
    expect(collectText(summaryFragment)).toContain(
      'OCR cancelled: 1 of 3 PDFs converted (2 cancelled).',
    )
    const links = findNodes(summaryFragment, (n) => n.tagName === 'A')
    expect(links).toHaveLength(1)
    expect(links[0].textContent).toBe('a.md')

    links[0].click()
    expect(openMarkdownFile).toHaveBeenCalledWith(mockApp, 'a.md')
  })

  it('prompts once before multi-PDF API calls and respects Overwrite all, Skip existing, and Cancel', async () => {
    const pdfs = [
      createFile('docs/a.pdf'),
      createFile('docs/b.pdf'),
      createFile('docs/c.pdf'),
    ]
    existingVaultFiles.set('docs/a.md', createFile('docs/a.md'))
    existingVaultFiles.set('docs/c.md', createFile('docs/c.md'))

    // 1) Cancel policy: no API calls, no progress or summary notices
    mockPromptConflictPolicy.mockResolvedValueOnce('cancel')
    const convertCancel = jest.fn()
    const cancelController = new OcrBatchController(mockApp, {
      convertFile: convertCancel,
    })
    await cancelController.convertPdfs(pdfs)

    expect(mockPromptConflictPolicy).toHaveBeenCalledWith(mockApp, [
      'docs/a.md',
      'docs/c.md',
    ])
    expect(convertCancel).not.toHaveBeenCalled()
    expect(noticeInstances).toHaveLength(0)

    // 2) Overwrite all policy: passes overwritePolicy: 'overwrite' for all PDFs
    mockPromptConflictPolicy.mockResolvedValueOnce('overwrite')
    const convertOverwrite = jest.fn(
      (pdf: TFile, _opts?: OcrConvertFileOptions) =>
        Promise.resolve(createFile(pdf.path.replace('.pdf', '.md'))),
    )
    const overwriteController = new OcrBatchController(mockApp, {
      convertFile: convertOverwrite,
    })
    await overwriteController.convertPdfs(pdfs)

    expect(mockPromptConflictPolicy).toHaveBeenCalledTimes(2)
    expect(convertOverwrite).toHaveBeenCalledTimes(3)
    for (const call of convertOverwrite.mock.calls) {
      expect(call[1]).toEqual(
        expect.objectContaining({ overwritePolicy: 'overwrite' }),
      )
    }

    // 3) Skip existing policy: passes overwritePolicy: 'skip' and reports skipped existing count
    noticeInstances.length = 0
    mockPromptConflictPolicy.mockResolvedValueOnce('skip')
    const convertSkip = jest.fn((pdf: TFile, opts?: OcrConvertFileOptions) => {
      if (
        opts?.overwritePolicy === 'skip' &&
        existingVaultFiles.has(pdf.path.replace('.pdf', '.md'))
      ) {
        return Promise.resolve(null)
      }
      return Promise.resolve(createFile(pdf.path.replace('.pdf', '.md')))
    })
    const skipController = new OcrBatchController(mockApp, {
      convertFile: convertSkip,
    })
    await skipController.convertPdfs(pdfs)

    expect(mockPromptConflictPolicy).toHaveBeenCalledTimes(3)
    expect(convertSkip).toHaveBeenCalledTimes(3)
    for (const call of convertSkip.mock.calls) {
      expect(call[1]).toEqual(
        expect.objectContaining({ overwritePolicy: 'skip' }),
      )
    }

    expect(noticeInstances).toHaveLength(2)
    const summaryFragment = noticeInstances[1].messages[
      noticeInstances[1].messages.length - 1
    ] as MockNode
    expect(collectText(summaryFragment)).toContain(
      'OCR finished: 1 of 3 PDFs converted (2 skipped existing).',
    )
    const links = findNodes(summaryFragment, (n) => n.tagName === 'A')
    expect(links.map((l) => l.textContent)).toEqual(['docs/b.md'])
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

    const summaryFragment = noticeInstances[1].messages[
      noticeInstances[1].messages.length - 1
    ] as MockNode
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
    'fails fast on HTTP %i authentication error on first PDF, hides progress notice, and opens ErrorModal without empty summary',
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
          suppressErrorNotice: true,
        }),
      )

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

  it.each([401, 403])(
    'opens ErrorModal and emits summary notice linking already-converted notes on mid-batch HTTP %i auth error',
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
      const convertFile = jest
        .fn()
        .mockResolvedValueOnce(createFile('1.md'))
        .mockRejectedValueOnce(authError)

      const controller = new OcrBatchController(mockApp, {
        convertFile,
        validateConfiguration: jest.fn(),
      })
      await controller.convertPdfs(pdfs)

      expect(convertFile).toHaveBeenCalledTimes(2)
      expect(mockErrorModalCtor).toHaveBeenCalledTimes(1)
      expect(mockErrorModalOpen).toHaveBeenCalledTimes(1)

      // Progress notice + summary notice for already-converted 1.md
      expect(noticeInstances).toHaveLength(2)
      const summaryFragment = noticeInstances[1].messages[
        noticeInstances[1].messages.length - 1
      ] as MockNode
      expect(collectText(summaryFragment)).toContain(
        'OCR stopped (authentication error): 1 of 3 PDFs converted.',
      )
      const links = findNodes(summaryFragment, (n) => n.tagName === 'A')
      expect(links.map((l) => l.textContent)).toEqual(['1.md'])

      links[0].click()
      expect(openMarkdownFile).toHaveBeenCalledWith(mockApp, '1.md')
      consoleErrorSpy.mockRestore()
    },
  )

  it('keeps failure summary notice open until Dismiss is clicked, lists exact failed filenames and reasons, and keeps converted links clickable', async () => {
    const consoleErrorSpy = jest
      .spyOn(console, 'error')
      .mockImplementation(() => {})
    const pdfs = [
      createFile('docs/good.pdf'),
      createFile('docs/corrupt.pdf'),
      createFile('docs/ok.pdf'),
    ]
    const convertFile = jest.fn((pdf: TFile) => {
      if (pdf.path === 'docs/corrupt.pdf') {
        return Promise.reject(new Error('Corrupt PDF payload'))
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

    const summaryNotice = noticeInstances[1]
    // Stays open until dismissed
    expect(summaryNotice.duration).toBe(0)

    const summaryFragment = summaryNotice.messages[
      summaryNotice.messages.length - 1
    ] as MockNode
    const summaryText = collectText(summaryFragment)
    expect(summaryText).toContain(
      'OCR finished: 2 of 3 PDFs converted (1 failed).',
    )
    expect(summaryText).toContain('corrupt.pdf: Corrupt PDF payload')

    const links = findNodes(summaryFragment, (n) => n.tagName === 'A')
    expect(links.map((l) => l.textContent)).toEqual([
      'docs/good.md',
      'docs/ok.md',
    ])
    const linkEvent = links[0].click()
    expect(linkEvent.stopPropagation).toHaveBeenCalledTimes(1)
    expect(openMarkdownFile).toHaveBeenCalledWith(mockApp, 'docs/good.md')

    // Clicking container does not dismiss
    const containers = findNodes(
      summaryFragment,
      (n) => n.className === 'smtcmp-ocr-notice',
    )
    expect(containers[0].click().stopPropagation).toHaveBeenCalledTimes(1)
    expect(summaryNotice.hide).not.toHaveBeenCalled()

    // Clicking Dismiss hides the notice
    const dismissButtons = findNodes(
      summaryFragment,
      (n) => n.tagName === 'BUTTON' && n.textContent === 'Dismiss',
    )
    expect(dismissButtons).toHaveLength(1)
    dismissButtons[0].click()
    expect(summaryNotice.hide).toHaveBeenCalledTimes(1)

    consoleErrorSpy.mockRestore()
  })

  it('treats OcrCancelledError from converter as cancelled without recording it as a failure', async () => {
    const pdfs = [createFile('1.pdf'), createFile('2.pdf')]
    const convertFile = jest
      .fn()
      .mockResolvedValueOnce(createFile('1.md'))
      .mockRejectedValueOnce(new OcrCancelledError())

    const controller = new OcrBatchController(mockApp, { convertFile })
    await controller.convertPdfs(pdfs)

    expect(noticeInstances).toHaveLength(2)
    const summaryNotice = noticeInstances[1]
    expect(summaryNotice.duration).toBe(10000)
    const summaryFragment = summaryNotice.messages[
      summaryNotice.messages.length - 1
    ] as MockNode
    expect(collectText(summaryFragment)).toContain(
      'OCR cancelled: 1 of 2 PDFs converted (1 cancelled).',
    )
  })

  it('completes current file when Cancel is clicked during save stage and cancels only remaining PDFs', async () => {
    const pdfs = [createFile('a.pdf'), createFile('b.pdf'), createFile('c.pdf')]
    let resolveFirstSave!: (file: TFile | null) => void
    let saveStarted!: () => void
    const firstSaving = new Promise<void>((resolve) => {
      saveStarted = resolve
    })

    const convertFile = jest.fn(
      (pdf: TFile, options?: OcrConvertFileOptions) => {
        if (pdf.path === 'a.pdf') {
          options?.onStatus?.('Saving OCR result for a.pdf...')
          options?.onSaveStart?.()
          saveStarted()
          return new Promise<TFile | null>((resolve) => {
            resolveFirstSave = resolve
          })
        }
        return Promise.resolve(createFile(pdf.path.replace('.pdf', '.md')))
      },
    )

    const controller = new OcrBatchController(mockApp, { convertFile })
    const batchPromise = controller.convertPdfs(pdfs)

    await firstSaving
    const progressNotice = noticeInstances[0]
    const latestFragment = progressNotice.messages[
      progressNotice.messages.length - 1
    ] as MockNode
    const cancelButtons = findNodes(
      latestFragment,
      (n) => n.tagName === 'BUTTON' && n.textContent === 'Cancel',
    )
    expect(cancelButtons).toHaveLength(1)

    cancelButtons[0].click()

    // Progress notice reflects that current file save is finishing before cancellation
    const cancellingFragment = progressNotice.messages[
      progressNotice.messages.length - 1
    ] as MockNode
    expect(collectText(cancellingFragment)).toContain(
      'Finishing current file save before cancelling...',
    )

    resolveFirstSave(createFile('a.md'))
    await batchPromise

    expect(convertFile).toHaveBeenCalledTimes(1)
    expect(progressNotice.hide).toHaveBeenCalledTimes(1)
    expect(noticeInstances).toHaveLength(2)

    const summaryFragment = noticeInstances[1].messages[
      noticeInstances[1].messages.length - 1
    ] as MockNode
    expect(collectText(summaryFragment)).toContain(
      'OCR cancelled: 1 of 3 PDFs converted (2 cancelled).',
    )
    const links = findNodes(summaryFragment, (n) => n.tagName === 'A')
    expect(links.map((l) => l.textContent)).toEqual(['a.md'])
  })

  it('completes single-PDF run and opens note when Cancel is clicked after saving has started', async () => {
    const pdf = createFile('docs/one.pdf')
    const md = createFile('docs/one.md')
    let resolveSave!: (file: TFile | null) => void
    let saveStarted!: () => void
    const saving = new Promise<void>((resolve) => {
      saveStarted = resolve
    })

    const convertFile = jest.fn(
      (_file: TFile, options?: OcrConvertFileOptions) => {
        options?.onStatus?.('Saving OCR result for one.pdf...')
        options?.onSaveStart?.()
        saveStarted()
        return new Promise<TFile | null>((resolve) => {
          resolveSave = resolve
        })
      },
    )

    const controller = new OcrBatchController(mockApp, { convertFile })
    const runPromise = controller.convertPdfs([pdf])

    await saving
    const progressNotice = noticeInstances[0]
    const latestFragment = progressNotice.messages[
      progressNotice.messages.length - 1
    ] as MockNode
    const cancelButtons = findNodes(
      latestFragment,
      (n) => n.tagName === 'BUTTON' && n.textContent === 'Cancel',
    )
    expect(cancelButtons).toHaveLength(1)

    cancelButtons[0].click()
    resolveSave(md)
    await runPromise

    expect(progressNotice.hide).toHaveBeenCalledTimes(1)
    expect(openFileMock).toHaveBeenCalledWith(md)
  })
})
