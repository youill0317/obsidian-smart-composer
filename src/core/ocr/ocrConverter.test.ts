import { App, Notice, TFile, TFolder } from 'obsidian'

import { confirmAsync } from '../../components/modals/ConfirmModal'
import {
  SmartComposerSettings,
  smartComposerSettingsSchema,
} from '../../settings/schema/setting.types'
import { LLMProvider } from '../../types/provider.types'
import { RequestCancelledError } from '../../utils/request-url'

import { MistralOcrClient } from './mistralOcrClient'
import { OcrConverter } from './ocrConverter'
import { OcrCancelledError, OcrConfigurationError } from './ocrErrors'
import { MistralOcrResponse } from './ocrTypes'

jest.mock('obsidian', () => {
  class MockTFile {
    path: string
    name: string
    basename: string
    extension: string
    constructor(path: string) {
      this.path = path
      this.name = path.slice(path.lastIndexOf('/') + 1)
      const dot = this.name.lastIndexOf('.')
      this.basename = dot > 0 ? this.name.slice(0, dot) : this.name
      this.extension = dot > 0 ? this.name.slice(dot + 1) : ''
    }
  }
  class MockTFolder {
    path: string
    children: unknown[] = []
    constructor(path: string) {
      this.path = path
    }
  }
  return {
    App: jest.fn(),
    Notice: jest.fn(() => ({
      setMessage: jest.fn(),
      hide: jest.fn(),
    })),
    TFile: MockTFile,
    TFolder: MockTFolder,
    base64ToArrayBuffer: jest.fn(() => new ArrayBuffer(4)),
  }
})

jest.mock('../../components/modals/ConfirmModal', () => ({
  confirmAsync: jest.fn().mockResolvedValue(true),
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

const mockProcess = jest.fn<
  Promise<MistralOcrResponse>,
  [
    ArrayBuffer,
    string,
    ((stage: 'uploading' | 'processing') => void)?,
    AbortSignal?,
  ]
>()
const mockClientCtor = jest.fn()

jest.mock('./mistralOcrClient', () => ({
  MistralOcrClient: jest.fn((config: { apiKey: string; baseUrl?: string }) => {
    mockClientCtor(config)
    return {
      process: mockProcess,
    }
  }),
}))

function createPdf(path: string): TFile {
  const Ctor = TFile as unknown as new (p: string) => TFile
  return new Ctor(path)
}

function createFolder(path: string): TFolder {
  const Ctor = TFolder as unknown as new (p: string) => TFolder
  return new Ctor(path)
}

function createMockApp() {
  const files = new Map<string, TFile | TFolder>()
  const root = createFolder('')
  const createFolderMock = jest.fn((folderPath: string) => {
    const folder = createFolder(folderPath)
    files.set(folderPath, folder)
    return Promise.resolve(folder)
  })
  const createMock = jest.fn((filePath: string) => {
    const file = createPdf(filePath)
    files.set(filePath, file)
    return Promise.resolve(file)
  })
  const createBinaryMock = jest.fn((filePath: string) => {
    const file = createPdf(filePath)
    files.set(filePath, file)
    return Promise.resolve(file)
  })
  const modifyMock = jest.fn().mockResolvedValue(undefined)
  const renameFileMock = jest.fn().mockResolvedValue(undefined)

  const app = {
    vault: {
      getAbstractFileByPath: jest.fn((p: string) => files.get(p) ?? null),
      getFileByPath: jest.fn((p: string) => {
        const item = files.get(p)
        return item instanceof TFile ? item : null
      }),
      getRoot: jest.fn(() => root),
      readBinary: jest.fn().mockResolvedValue(new ArrayBuffer(8)),
      createFolder: createFolderMock,
      create: createMock,
      modify: modifyMock,
      createBinary: createBinaryMock,
      modifyBinary: jest.fn().mockResolvedValue(undefined),
    },
    fileManager: {
      renameFile: renameFileMock,
    },
  } as unknown as App

  return {
    app,
    files,
    createFolderMock,
    createMock,
    modifyMock,
    createBinaryMock,
    renameFileMock,
  }
}

function createSettings(
  ocr: SmartComposerSettings['ocr'],
  providers: LLMProvider[],
): SmartComposerSettings {
  return {
    ...smartComposerSettingsSchema.parse({}),
    providers,
    ocr,
  }
}

describe('OcrConverter', () => {
  beforeEach(() => {
    jest.clearAllMocks()
  })

  it('keeps the source PDF in place and avoids creating assets/ when moveOriginalPdf is false and no images exist', async () => {
    const { app, createFolderMock, renameFileMock } = createMockApp()
    const pdf = createPdf('docs/report.pdf')
    mockProcess.mockResolvedValue({
      pages: [{ index: 0, markdown: 'Hello world', images: [] }],
    })

    const settings = createSettings(
      { enabled: true, providerId: 'mistral', moveOriginalPdf: false },
      [{ id: 'mistral', type: 'mistral', apiKey: 'test-key' }],
    )
    const converter = new OcrConverter(app, () => settings)

    const result = await converter.convertFile(pdf)

    expect(result?.path).toBe('docs/report.md')
    expect(createFolderMock).toHaveBeenCalledWith('docs')
    expect(createFolderMock).not.toHaveBeenCalledWith('docs/assets')
    expect(renameFileMock).not.toHaveBeenCalled()
  })

  it('creates assets/ for extracted images while keeping the source PDF in place when moveOriginalPdf is false', async () => {
    const { app, createFolderMock, createBinaryMock, renameFileMock } =
      createMockApp()
    const pdf = createPdf('docs/report.pdf')
    mockProcess.mockResolvedValue({
      pages: [
        {
          index: 0,
          markdown: '![img](img-0.png)',
          images: [{ id: 'img-0.png', image_base64: 'AAAA' }],
        },
      ],
    })

    const settings = createSettings(
      { enabled: true, providerId: 'mistral', moveOriginalPdf: false },
      [{ id: 'mistral', type: 'mistral', apiKey: 'test-key' }],
    )
    const converter = new OcrConverter(app, () => settings)

    await converter.convertFile(pdf)

    expect(createFolderMock).toHaveBeenCalledWith('docs/assets')
    expect(createBinaryMock).toHaveBeenCalledWith(
      'docs/assets/report_img-0.png',
      expect.any(ArrayBuffer),
    )
    expect(renameFileMock).not.toHaveBeenCalled()
  })

  it('moves the original PDF into assets/ when moveOriginalPdf is true', async () => {
    const { app, createFolderMock, renameFileMock } = createMockApp()
    const pdf = createPdf('docs/report.pdf')
    mockProcess.mockResolvedValue({
      pages: [{ index: 0, markdown: 'Hello world', images: [] }],
    })

    const settings = createSettings(
      { enabled: true, providerId: 'mistral', moveOriginalPdf: true },
      [{ id: 'mistral', type: 'mistral', apiKey: 'test-key' }],
    )
    const converter = new OcrConverter(app, () => settings)

    await converter.convertFile(pdf)

    expect(createFolderMock).toHaveBeenCalledWith('docs/assets')
    expect(renameFileMock).toHaveBeenCalledWith(pdf, 'docs/assets/report.pdf')
  })

  it('routes OCR requests to the selected Mistral provider', async () => {
    const { app } = createMockApp()
    const pdf = createPdf('report.pdf')
    mockProcess.mockResolvedValue({
      pages: [{ index: 0, markdown: 'Text', images: [] }],
    })

    const settings = createSettings(
      { enabled: true, providerId: 'mistral-work', moveOriginalPdf: false },
      [
        { id: 'mistral', type: 'mistral', apiKey: 'personal-key' },
        {
          id: 'mistral-work',
          type: 'mistral',
          apiKey: 'work-key',
          baseUrl: 'https://mistral.internal/v1',
        },
      ],
    )
    const converter = new OcrConverter(app, () => settings)

    await converter.convertFile(pdf)

    expect(MistralOcrClient).toHaveBeenCalledTimes(1)
    expect(mockClientCtor).toHaveBeenCalledWith({
      apiKey: 'work-key',
      baseUrl: 'https://mistral.internal/v1',
    })
  })

  it('reports status to onStatus and suppresses standalone notices when configured for batch mode', async () => {
    const { app } = createMockApp()
    const pdf = createPdf('report.pdf')
    mockProcess.mockImplementation((_data, _name, onProgress) => {
      onProgress?.('processing')
      return Promise.resolve({
        pages: [{ index: 0, markdown: 'Text', images: [] }],
      })
    })

    const settings = createSettings(
      { enabled: true, providerId: 'mistral', moveOriginalPdf: false },
      [{ id: 'mistral', type: 'mistral', apiKey: 'test-key' }],
    )
    const converter = new OcrConverter(app, () => settings)
    const statuses: string[] = []

    await converter.convertFile(pdf, {
      onStatus: (message) => statuses.push(message),
      suppressCompletionNotice: true,
    })

    expect(statuses).toEqual([
      'Reading report.pdf...',
      'Running OCR on report.pdf...',
      'Saving OCR result for report.pdf...',
    ])
    expect(Notice).not.toHaveBeenCalled()
  })

  it('validates configuration and throws OcrConfigurationError when provider or API key is missing', () => {
    const { app } = createMockApp()
    const missingProviderConverter = new OcrConverter(app, () =>
      createSettings(
        { enabled: true, providerId: 'mistral', moveOriginalPdf: false },
        [],
      ),
    )

    expect(() => missingProviderConverter.validateConfiguration()).toThrow(
      OcrConfigurationError,
    )

    const missingKeyConverter = new OcrConverter(app, () =>
      createSettings(
        { enabled: true, providerId: 'mistral', moveOriginalPdf: false },
        [{ id: 'mistral', type: 'mistral', apiKey: '   ' }],
      ),
    )

    expect(() => missingKeyConverter.validateConfiguration()).toThrow(
      OcrConfigurationError,
    )
  })

  it('opens ErrorModal with Open Settings button instead of Notice on single-PDF missing credentials', async () => {
    const { app } = createMockApp()
    const pdf = createPdf('report.pdf')
    const settings = createSettings(
      { enabled: true, providerId: 'mistral', moveOriginalPdf: false },
      [{ id: 'mistral', type: 'mistral', apiKey: '' }],
    )
    const converter = new OcrConverter(app, () => settings)

    await expect(converter.convertFile(pdf)).rejects.toThrow(
      OcrConfigurationError,
    )

    expect(MistralOcrClient).not.toHaveBeenCalled()
    expect(Notice).not.toHaveBeenCalled()
    expect(mockErrorModalCtor).toHaveBeenCalledTimes(1)
    expect(mockErrorModalCtor).toHaveBeenCalledWith(
      app,
      'Error',
      expect.stringContaining('No API key is set'),
      undefined,
      { showSettingsButton: true },
    )
    expect(mockErrorModalOpen).toHaveBeenCalledTimes(1)
  })

  it('opens ErrorModal with Open Settings button on single-PDF HTTP 401/403 authentication failure', async () => {
    const { app } = createMockApp()
    const pdf = createPdf('report.pdf')
    mockProcess.mockRejectedValueOnce(
      new OcrConfigurationError('Mistral rejected your API key for OCR.', {
        reason: 'authentication-failed',
        status: 401,
        rawError: new Error('Mistral OCR request failed (HTTP 401)'),
      }),
    )

    const settings = createSettings(
      { enabled: true, providerId: 'mistral', moveOriginalPdf: false },
      [{ id: 'mistral', type: 'mistral', apiKey: 'revoked-key' }],
    )
    const converter = new OcrConverter(app, () => settings)

    await expect(converter.convertFile(pdf)).rejects.toThrow(
      OcrConfigurationError,
    )

    // Only the progress notice was created; no 10-second error Notice.
    const noticeMock = Notice as unknown as jest.Mock
    const errorNoticeCalls = noticeMock.mock.calls.filter(
      (call) => typeof call[0] === 'string' && call[0].startsWith('OCR failed'),
    )
    expect(errorNoticeCalls).toHaveLength(0)

    expect(mockErrorModalCtor).toHaveBeenCalledWith(
      app,
      'Error',
      'Mistral rejected your API key for OCR.',
      'Mistral OCR request failed (HTTP 401)',
      { showSettingsButton: true },
    )
    expect(mockErrorModalOpen).toHaveBeenCalledTimes(1)
  })

  it('suppresses ErrorModal when suppressConfigurationErrorModal is enabled for batch callers', async () => {
    const { app } = createMockApp()
    const pdf = createPdf('report.pdf')
    mockProcess.mockRejectedValueOnce(
      new OcrConfigurationError('Mistral rejected your API key for OCR.', {
        reason: 'authentication-failed',
        status: 403,
      }),
    )

    const settings = createSettings(
      { enabled: true, providerId: 'mistral', moveOriginalPdf: false },
      [{ id: 'mistral', type: 'mistral', apiKey: 'revoked-key' }],
    )
    const converter = new OcrConverter(app, () => settings)

    await expect(
      converter.convertFile(pdf, {
        onStatus: jest.fn(),
        suppressCompletionNotice: true,
        suppressConfigurationErrorModal: true,
      }),
    ).rejects.toThrow(OcrConfigurationError)

    expect(mockErrorModalCtor).not.toHaveBeenCalled()
    expect(Notice).not.toHaveBeenCalled()
  })

  it('keeps showing a Notice and avoids ErrorModal for non-configuration errors', async () => {
    const { app } = createMockApp()
    const pdf = createPdf('corrupt.pdf')
    mockProcess.mockRejectedValueOnce(new Error('Malformed PDF'))

    const settings = createSettings(
      { enabled: true, providerId: 'mistral', moveOriginalPdf: false },
      [{ id: 'mistral', type: 'mistral', apiKey: 'test-key' }],
    )
    const converter = new OcrConverter(app, () => settings)

    await expect(converter.convertFile(pdf)).rejects.toThrow('Malformed PDF')

    expect(mockErrorModalCtor).not.toHaveBeenCalled()
    expect(Notice).toHaveBeenCalledWith(
      'OCR failed for corrupt.pdf: Malformed PDF',
      10000,
    )
  })

  it('suppresses per-file error Notice when suppressErrorNotice is enabled', async () => {
    const { app } = createMockApp()
    const pdf = createPdf('corrupt.pdf')
    mockProcess.mockRejectedValueOnce(new Error('Malformed PDF'))

    const settings = createSettings(
      { enabled: true, providerId: 'mistral', moveOriginalPdf: false },
      [{ id: 'mistral', type: 'mistral', apiKey: 'test-key' }],
    )
    const converter = new OcrConverter(app, () => settings)

    await expect(
      converter.convertFile(pdf, {
        onStatus: jest.fn(),
        suppressErrorNotice: true,
      }),
    ).rejects.toThrow('Malformed PDF')

    expect(Notice).not.toHaveBeenCalled()
  })

  it('skips existing markdown output without prompting or calling Mistral when overwritePolicy is skip', async () => {
    const { app, files } = createMockApp()
    const pdf = createPdf('docs/report.pdf')
    files.set('docs/report.md', createPdf('docs/report.md'))

    const settings = createSettings(
      { enabled: true, providerId: 'mistral', moveOriginalPdf: false },
      [{ id: 'mistral', type: 'mistral', apiKey: 'test-key' }],
    )
    const converter = new OcrConverter(app, () => settings)

    const result = await converter.convertFile(pdf, {
      overwritePolicy: 'skip',
      onStatus: jest.fn(),
    })

    expect(result).toBeNull()
    expect(confirmAsync).not.toHaveBeenCalled()
    expect(MistralOcrClient).not.toHaveBeenCalled()
  })

  it('overwrites existing markdown output without prompting when overwritePolicy is overwrite', async () => {
    const { app, files, modifyMock } = createMockApp()
    const pdf = createPdf('docs/report.pdf')
    const existingMd = createPdf('docs/report.md')
    files.set('docs/report.md', existingMd)
    mockProcess.mockResolvedValueOnce({
      pages: [{ index: 0, markdown: 'Updated text', images: [] }],
    })

    const settings = createSettings(
      { enabled: true, providerId: 'mistral', moveOriginalPdf: false },
      [{ id: 'mistral', type: 'mistral', apiKey: 'test-key' }],
    )
    const converter = new OcrConverter(app, () => settings)

    const result = await converter.convertFile(pdf, {
      overwritePolicy: 'overwrite',
      onStatus: jest.fn(),
      suppressCompletionNotice: true,
    })

    expect(result).toBe(existingMd)
    expect(confirmAsync).not.toHaveBeenCalled()
    expect(modifyMock).toHaveBeenCalledWith(existingMd, 'Updated text\n')
  })

  it('cancels cooperatively via AbortSignal without writing markdown, assets, or showing error Notices', async () => {
    const { app, createMock, createBinaryMock, renameFileMock } =
      createMockApp()
    const pdf = createPdf('docs/slow.pdf')
    const abortController = new AbortController()

    mockProcess.mockImplementationOnce(
      (_data, _name, _onProgress, signal?: AbortSignal) => {
        expect(signal).toBe(abortController.signal)
        return new Promise((_resolve, reject) => {
          signal?.addEventListener(
            'abort',
            () => reject(new RequestCancelledError('Cancelled')),
            { once: true },
          )
        })
      },
    )

    const settings = createSettings(
      { enabled: true, providerId: 'mistral', moveOriginalPdf: true },
      [{ id: 'mistral', type: 'mistral', apiKey: 'test-key' }],
    )
    const converter = new OcrConverter(app, () => settings)

    const pending = converter.convertFile(pdf, {
      onStatus: jest.fn(),
      signal: abortController.signal,
    })

    // Allow readBinary microtask to resolve before aborting
    await Promise.resolve()
    abortController.abort()

    await expect(pending).rejects.toBeInstanceOf(OcrCancelledError)
    expect(createMock).not.toHaveBeenCalled()
    expect(createBinaryMock).not.toHaveBeenCalled()
    expect(renameFileMock).not.toHaveBeenCalled()
    expect(Notice).not.toHaveBeenCalled()
    expect(mockErrorModalCtor).not.toHaveBeenCalled()
  })

  it('suppresses vault writes if signal aborts right after Mistral returns pages', async () => {
    const { app, createMock, createBinaryMock } = createMockApp()
    const pdf = createPdf('docs/race.pdf')
    const abortController = new AbortController()

    mockProcess.mockImplementationOnce(() => {
      abortController.abort()
      return Promise.resolve({
        pages: [
          {
            index: 0,
            markdown: 'Should not be written',
            images: [{ id: 'img.png', image_base64: 'AAAA' }],
          },
        ],
      })
    })

    const settings = createSettings(
      { enabled: true, providerId: 'mistral', moveOriginalPdf: false },
      [{ id: 'mistral', type: 'mistral', apiKey: 'test-key' }],
    )
    const converter = new OcrConverter(app, () => settings)

    await expect(
      converter.convertFile(pdf, {
        onStatus: jest.fn(),
        signal: abortController.signal,
      }),
    ).rejects.toBeInstanceOf(OcrCancelledError)

    expect(createMock).not.toHaveBeenCalled()
    expect(createBinaryMock).not.toHaveBeenCalled()
    expect(Notice).not.toHaveBeenCalled()
  })

  it('completes markdown, all image writes, and original PDF move when signal aborts after saving begins', async () => {
    const { app, createMock, createBinaryMock, renameFileMock } =
      createMockApp()
    const pdf = createPdf('docs/report.pdf')
    const abortController = new AbortController()
    const onSaveStart = jest.fn()

    mockProcess.mockResolvedValueOnce({
      pages: [
        {
          index: 0,
          markdown: '![img0](img-0.png)\n![img1](img-1.png)',
          images: [
            { id: 'img-0.png', image_base64: 'AAAA' },
            { id: 'img-1.png', image_base64: 'BBBB' },
          ],
        },
      ],
    })

    // Simulate user cancelling right as markdown is written, before images and moveOriginal run.
    createMock.mockImplementationOnce((filePath: string) => {
      abortController.abort()
      return Promise.resolve(createPdf(filePath))
    })

    const settings = createSettings(
      { enabled: true, providerId: 'mistral', moveOriginalPdf: true },
      [{ id: 'mistral', type: 'mistral', apiKey: 'test-key' }],
    )
    const converter = new OcrConverter(app, () => settings)

    const result = await converter.convertFile(pdf, {
      onStatus: jest.fn(),
      onSaveStart,
      suppressCompletionNotice: true,
      signal: abortController.signal,
    })

    expect(onSaveStart).toHaveBeenCalledTimes(1)
    expect(result?.path).toBe('docs/report.md')
    expect(createBinaryMock).toHaveBeenCalledTimes(2)
    expect(createBinaryMock).toHaveBeenNthCalledWith(
      1,
      'docs/assets/report_img-0.png',
      expect.any(ArrayBuffer),
    )
    expect(createBinaryMock).toHaveBeenNthCalledWith(
      2,
      'docs/assets/report_img-1.png',
      expect.any(ArrayBuffer),
    )
    expect(renameFileMock).toHaveBeenCalledWith(pdf, 'docs/assets/report.pdf')
  })

  it('propagates save errors instead of misclassifying them as cancelled when signal aborts during save', async () => {
    const { app, createMock } = createMockApp()
    const pdf = createPdf('docs/disk-full.pdf')
    const abortController = new AbortController()

    mockProcess.mockResolvedValueOnce({
      pages: [{ index: 0, markdown: 'Hello', images: [] }],
    })
    createMock.mockImplementationOnce(() => {
      abortController.abort()
      return Promise.reject(new Error('Disk full'))
    })

    const settings = createSettings(
      { enabled: true, providerId: 'mistral', moveOriginalPdf: false },
      [{ id: 'mistral', type: 'mistral', apiKey: 'test-key' }],
    )
    const converter = new OcrConverter(app, () => settings)

    await expect(
      converter.convertFile(pdf, {
        onStatus: jest.fn(),
        suppressErrorNotice: true,
        signal: abortController.signal,
      }),
    ).rejects.toThrow('Disk full')
  })

  it('recreates standalone progress Notice if it becomes detached between status updates', async () => {
    const { app } = createMockApp()
    const pdf = createPdf('docs/detach.pdf')
    const noticeMock = Notice as unknown as jest.Mock
    const createdNotices: {
      containerEl: { isConnected: boolean }
      setMessage: jest.Mock
      hide: jest.Mock
    }[] = []

    noticeMock.mockImplementation(() => {
      const inst = {
        containerEl: { isConnected: true },
        setMessage: jest.fn(),
        hide: jest.fn(),
      }
      createdNotices.push(inst)
      return inst
    })

    mockProcess.mockImplementationOnce((_data, _name, onProgress) => {
      // Simulate detachment before next status update
      createdNotices[0].containerEl.isConnected = false
      onProgress?.('processing')
      return Promise.resolve({
        pages: [{ index: 0, markdown: 'Recovered', images: [] }],
      })
    })

    const settings = createSettings(
      { enabled: true, providerId: 'mistral', moveOriginalPdf: false },
      [{ id: 'mistral', type: 'mistral', apiKey: 'test-key' }],
    )
    const converter = new OcrConverter(app, () => settings)

    await converter.convertFile(pdf, { suppressCompletionNotice: true })

    // First notice detached and hidden, second notice created for 'processing' and hidden on finish
    expect(createdNotices).toHaveLength(2)
    expect(createdNotices[0].hide).toHaveBeenCalledTimes(1)
    expect(createdNotices[1].hide).toHaveBeenCalledTimes(1)
  })
})
