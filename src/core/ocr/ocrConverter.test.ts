import { App, Notice, TFile, TFolder } from 'obsidian'

import { confirmAsync } from '../../components/modals/ConfirmModal'
import { SmartComposerSettings } from '../../settings/schema/setting.types'

import { MistralOcrClient } from './mistralOcrClient'
import {
  OCR_BATCH_CONCURRENCY,
  OCR_IMAGE_WRITE_CONCURRENCY,
  OcrConverter,
  convertPdfBatch,
} from './ocrConverter'
import { MistralOcrResponse } from './ocrTypes'

jest.mock('../../components/modals/ConfirmModal', () => ({
  confirmAsync: jest.fn(),
}))

type Deferred<T> = {
  promise: Promise<T>
  resolve: (value: T) => void
  reject: (reason?: unknown) => void
}

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function createMockFile(path: string): TFile {
  const file = new TFile()
  const name = path.slice(path.lastIndexOf('/') + 1)
  const dot = name.lastIndexOf('.')
  Object.assign(file, {
    path,
    name,
    basename: dot > 0 ? name.slice(0, dot) : name,
    extension: dot > 0 ? name.slice(dot + 1) : '',
  })
  return file
}

function createMockFolder(
  path: string,
  children: (TFile | TFolder)[] = [],
): TFolder {
  const folder = new TFolder()
  Object.assign(folder, { path, children })
  return folder
}

function createSettings(): SmartComposerSettings {
  return {
    ocr: {
      enabled: true,
      providerId: 'mistral-default',
    },
    providers: [
      {
        id: 'mistral-default',
        type: 'mistral',
        apiKey: 'test-key',
      },
    ],
  } as unknown as SmartComposerSettings
}

function createMockApp(initialFiles: (TFile | TFolder)[] = []) {
  const entries = new Map<string, TFile | TFolder>()
  const root = createMockFolder('')
  for (const entry of initialFiles) {
    entries.set(entry.path, entry)
    if (!entry.path.includes('/')) {
      root.children.push(entry)
    }
  }

  const vault = {
    getAbstractFileByPath: jest.fn((path: string) => entries.get(path) ?? null),
    getFileByPath: jest.fn((path: string) => {
      const entry = entries.get(path)
      return entry instanceof TFile ? entry : null
    }),
    getRoot: jest.fn(() => root),
    readBinary: jest.fn(async () => new ArrayBuffer(16)),
    createFolder: jest.fn(async (path: string) => {
      const folder = createMockFolder(path)
      entries.set(path, folder)
      return folder
    }),
    create: jest.fn(async (path: string) => {
      const file = createMockFile(path)
      entries.set(path, file)
      return file
    }),
    modify: jest.fn(async () => {}),
    createBinary: jest.fn(async (path: string) => {
      const file = createMockFile(path)
      entries.set(path, file)
      return file
    }),
    modifyBinary: jest.fn(async () => {}),
  }

  const fileManager = {
    renameFile: jest.fn(async (file: TFile, newPath: string) => {
      entries.delete(file.path)
      file.path = newPath
      entries.set(newPath, file)
    }),
  }

  return {
    app: { vault, fileManager } as unknown as App,
    vault,
    fileManager,
    entries,
  }
}

describe('OcrConverter', () => {
  beforeEach(() => {
    jest.clearAllMocks()
  })

  afterEach(() => {
    jest.restoreAllMocks()
  })

  it('bounds extracted image writes to 8 concurrent tasks and counts partial failures before moving the PDF', async () => {
    const pdf = createMockFile('deck.pdf')
    const { app, vault, fileManager } = createMockApp([pdf])

    const imageCount = 20
    const response: MistralOcrResponse = {
      pages: [
        {
          index: 0,
          markdown: Array.from(
            { length: imageCount },
            (_, i) => `![img-${i}](img-${i}.jpeg)`,
          ).join('\n'),
          images: Array.from({ length: imageCount }, (_, i) => ({
            id: `img-${i}.jpeg`,
            image_base64: Buffer.from(`image-${i}`).toString('base64'),
          })),
        },
      ],
    }

    jest
      .spyOn(MistralOcrClient.prototype, 'process')
      .mockResolvedValue(response)
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {})

    let inFlightWrites = 0
    let maxConcurrentWrites = 0
    let completedWrites = 0
    let completedBeforeMove = 0

    vault.createBinary.mockImplementation(async (path: string) => {
      inFlightWrites++
      maxConcurrentWrites = Math.max(maxConcurrentWrites, inFlightWrites)
      await new Promise((resolve) => setTimeout(resolve, 5))
      inFlightWrites--
      completedWrites++
      if (path.endsWith('img-3.jpeg') || path.endsWith('img-11.jpeg')) {
        throw new Error(`disk full for ${path}`)
      }
      return createMockFile(path)
    })

    fileManager.renameFile.mockImplementation(async () => {
      completedBeforeMove = completedWrites
    })

    const converter = new OcrConverter(app, createSettings)
    const result = await converter.convertFile(pdf)

    expect(result?.path).toBe('deck.md')
    expect(maxConcurrentWrites).toBeGreaterThan(1)
    expect(maxConcurrentWrites).toBeLessThanOrEqual(OCR_IMAGE_WRITE_CONCURRENCY)
    expect(completedBeforeMove).toBe(imageCount)
    expect(errorSpy).toHaveBeenCalledTimes(2)

    const noticeMessages = (Notice as jest.Mock).mock.calls.map(
      (call: unknown[]) => String(call[0]),
    )
    expect(
      noticeMessages.some((msg) =>
        msg.includes('2 image(s) could not be saved'),
      ),
    ).toBe(true)
  })

  it('serializes confirmAsync overwrite prompts across concurrent conversions', async () => {
    const pdf1 = createMockFile('a.pdf')
    const pdf2 = createMockFile('b.pdf')
    const pdf3 = createMockFile('c.pdf')
    const existing1 = createMockFile('a.md')
    const existing2 = createMockFile('b.md')
    const existing3 = createMockFile('c.md')
    const { app } = createMockApp([
      pdf1,
      pdf2,
      pdf3,
      existing1,
      existing2,
      existing3,
    ])

    jest.spyOn(MistralOcrClient.prototype, 'process').mockResolvedValue({
      pages: [{ index: 0, markdown: 'hello', images: [] }],
    })

    let activePrompts = 0
    let maxActivePrompts = 0
    const promptOrder: string[] = []
    const deferredPrompts: Deferred<boolean>[] = []

    ;(confirmAsync as jest.Mock).mockImplementation(
      async (_app: App, options: { message: string }) => {
        activePrompts++
        maxActivePrompts = Math.max(maxActivePrompts, activePrompts)
        promptOrder.push(options.message)
        const deferred = createDeferred<boolean>()
        deferredPrompts.push(deferred)
        try {
          return await deferred.promise
        } finally {
          activePrompts--
        }
      },
    )

    const converter = new OcrConverter(app, createSettings)
    const p1 = converter.convertFile(pdf1)
    const p2 = converter.convertFile(pdf2)
    const p3 = converter.convertFile(pdf3)

    const flushMicrotasks = () =>
      new Promise<void>((resolve) => setImmediate(resolve))

    // Allow microtasks to queue all three prompts.
    await flushMicrotasks()

    expect(deferredPrompts).toHaveLength(1)
    expect(activePrompts).toBe(1)

    // Decline first overwrite -> second prompt should open next.
    deferredPrompts[0].resolve(false)
    await expect(p1).resolves.toBeNull()
    await flushMicrotasks()

    expect(deferredPrompts).toHaveLength(2)
    expect(activePrompts).toBe(1)

    // Approve second overwrite -> third prompt should open next.
    deferredPrompts[1].resolve(true)
    await flushMicrotasks()

    expect(deferredPrompts).toHaveLength(3)
    expect(activePrompts).toBe(1)

    deferredPrompts[2].resolve(true)

    const [r2, r3] = await Promise.all([p2, p3])
    expect(r2?.path).toBe('b.md')
    expect(r3?.path).toBe('c.md')
    expect(maxActivePrompts).toBe(1)
    expect(promptOrder).toHaveLength(3)
  })
})

describe('convertPdfBatch', () => {
  beforeEach(() => {
    jest.clearAllMocks()
  })

  afterEach(() => {
    jest.restoreAllMocks()
  })

  it('bounds multi-PDF conversions to 3 concurrent workers, continues on errors, and shows summary notice', async () => {
    const pdfs = Array.from({ length: 8 }, (_, i) =>
      createMockFile(`doc-${i}.pdf`),
    )
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {})
    const openFile = jest.fn(async () => {})

    let inFlight = 0
    let maxInFlight = 0
    const finished: string[] = []

    const convertFile = jest.fn(async (pdf: TFile) => {
      inFlight++
      maxInFlight = Math.max(maxInFlight, inFlight)
      await new Promise((resolve) => setTimeout(resolve, 10))
      inFlight--
      finished.push(pdf.path)
      if (pdf.path === 'doc-2.pdf' || pdf.path === 'doc-5.pdf') {
        throw new Error(`OCR failed for ${pdf.path}`)
      }
      if (pdf.path === 'doc-4.pdf') {
        return null
      }
      return createMockFile(pdf.path.replace('.pdf', '.md'))
    })

    const summary = await convertPdfBatch(pdfs, convertFile, openFile)

    expect(maxInFlight).toBe(OCR_BATCH_CONCURRENCY)
    expect(finished).toHaveLength(pdfs.length)
    expect(summary.converted).toBe(5)
    expect(errorSpy).toHaveBeenCalledTimes(2)
    expect(openFile).not.toHaveBeenCalled()
    expect(Notice).toHaveBeenCalledWith('OCR finished: 5 of 8 PDFs converted.')
  })

  it('opens the converted markdown file in single-PDF mode without showing a batch summary notice', async () => {
    const pdf = createMockFile('single.pdf')
    const md = createMockFile('single.md')
    const openFile = jest.fn(async () => {})
    const convertFile = jest.fn(async () => md)

    const summary = await convertPdfBatch([pdf], convertFile, openFile)

    expect(summary.converted).toBe(1)
    expect(summary.lastResult).toBe(md)
    expect(openFile).toHaveBeenCalledWith(md)
    expect(Notice).not.toHaveBeenCalled()
  })
})
