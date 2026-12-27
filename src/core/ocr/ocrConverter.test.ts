import { App, Notice, TFile, TFolder } from 'obsidian'

import { ApplyViewState } from '../../ApplyView'
import { APPLY_VIEW_TYPE } from '../../constants'
import {
  SmartComposerSettings,
  smartComposerSettingsSchema,
} from '../../settings/schema/setting.types'
import { LLMProvider } from '../../types/provider.types'

import { MistralOcrClient } from './mistralOcrClient'
import { OcrConverter } from './ocrConverter'
import { OcrConfigurationError } from './ocrErrors'
import { MistralOcrResponse } from './ocrTypes'

jest.mock('obsidian', () => {
  class MockTFile {
    path: string
    name: string
    basename: string
    extension: string
    stat = { mtime: 1000, ctime: 1000, size: 10 }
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
  const fileContents = new Map<string, string>()
  const root = createFolder('')
  const createFolderMock = jest.fn((folderPath: string) => {
    const folder = createFolder(folderPath)
    files.set(folderPath, folder)
    return Promise.resolve(folder)
  })
  const createMock = jest.fn((filePath: string, content?: string) => {
    const file = createPdf(filePath)
    files.set(filePath, file)
    fileContents.set(filePath, content ?? '')
    return Promise.resolve(file)
  })
  const createBinaryMock = jest.fn((filePath: string) => {
    const file = createPdf(filePath)
    files.set(filePath, file)
    return Promise.resolve(file)
  })
  const renameFileMock = jest.fn().mockResolvedValue(undefined)
  const setViewStateMock = jest.fn().mockResolvedValue(undefined)
  const getLeafMock = jest.fn(() => ({
    setViewState: setViewStateMock,
  }))

  const app = {
    workspace: {
      getLeaf: getLeafMock,
      getLeavesOfType: jest.fn(() => []),
    },
    vault: {
      getAbstractFileByPath: jest.fn((p: string) => files.get(p) ?? null),
      getFileByPath: jest.fn((p: string) => {
        const item = files.get(p)
        return item instanceof TFile ? item : null
      }),
      getRoot: jest.fn(() => root),
      cachedRead: jest.fn((file: TFile) =>
        Promise.resolve(fileContents.get(file.path) ?? ''),
      ),
      readBinary: jest.fn().mockResolvedValue(new ArrayBuffer(8)),
      createFolder: createFolderMock,
      create: createMock,
      modify: jest.fn().mockResolvedValue(undefined),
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
    fileContents,
    createFolderMock,
    createMock,
    createBinaryMock,
    renameFileMock,
    setViewStateMock,
    getLeafMock,
  }
}

function getStagedApplyState(setViewStateMock: jest.Mock): ApplyViewState {
  expect(setViewStateMock).toHaveBeenCalledTimes(1)
  const callArg = setViewStateMock.mock.calls[0][0] as {
    type: string
    active: boolean
    state: ApplyViewState
  }
  expect(callArg.type).toBe(APPLY_VIEW_TYPE)
  expect(callArg.active).toBe(true)
  return callArg.state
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

  it('stages ApplyView without writing files, and onCommit keeps source PDF in place and avoids creating assets/ when moveOriginalPdf is false and no images exist', async () => {
    const {
      app,
      createFolderMock,
      createMock,
      renameFileMock,
      setViewStateMock,
    } = createMockApp()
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

    expect(result).toEqual({
      status: 'pending-review',
      targetPath: 'docs/report.md',
      leaf: expect.objectContaining({ setViewState: setViewStateMock }),
    })
    expect(createMock).not.toHaveBeenCalled()
    expect(createFolderMock).not.toHaveBeenCalled()
    expect(renameFileMock).not.toHaveBeenCalled()

    const applyState = getStagedApplyState(setViewStateMock)
    expect(applyState.file).toBeUndefined()
    expect(applyState.targetPath).toBe('docs/report.md')
    expect(applyState.originalContent).toBe('')
    expect(applyState.newContent).toBe('Hello world\n')

    await applyState.onCommit?.(createPdf('docs/report.md'))
    expect(createFolderMock).not.toHaveBeenCalledWith('docs/assets')
    expect(renameFileMock).not.toHaveBeenCalled()
  })

  it('defers creating assets/ and writing extracted images until onCommit while keeping source PDF in place when moveOriginalPdf is false', async () => {
    const {
      app,
      createFolderMock,
      createBinaryMock,
      renameFileMock,
      setViewStateMock,
    } = createMockApp()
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

    // Zero writes before ApplyView Accept
    expect(createFolderMock).not.toHaveBeenCalled()
    expect(createBinaryMock).not.toHaveBeenCalled()
    expect(renameFileMock).not.toHaveBeenCalled()

    const applyState = getStagedApplyState(setViewStateMock)
    await applyState.onCommit?.(createPdf('docs/report.md'))

    expect(createFolderMock).toHaveBeenCalledWith('docs/assets')
    expect(createBinaryMock).toHaveBeenCalledWith(
      'docs/assets/report_img-0.png',
      expect.any(ArrayBuffer),
    )
    expect(renameFileMock).not.toHaveBeenCalled()
  })

  it('defers moving the original PDF into assets/ until onCommit when moveOriginalPdf is true', async () => {
    const { app, createFolderMock, renameFileMock, setViewStateMock } =
      createMockApp()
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

    // Zero moves before ApplyView Accept
    expect(createFolderMock).not.toHaveBeenCalled()
    expect(renameFileMock).not.toHaveBeenCalled()

    const applyState = getStagedApplyState(setViewStateMock)
    await applyState.onCommit?.(createPdf('docs/report.md'))

    expect(createFolderMock).toHaveBeenCalledWith('docs/assets')
    expect(renameFileMock).toHaveBeenCalledWith(pdf, 'docs/assets/report.pdf')
  })

  it('re-checks destination note after OCR finishes and opens ApplyView against latest disk content', async () => {
    const { app, files, fileContents, setViewStateMock } = createMockApp()
    const pdf = createPdf('Project/Scan.pdf')
    mockProcess.mockImplementation(async () => {
      // Simulate user creating/editing target note while OCR is in flight
      const midFlightNote = createPdf('Project/Scan.md')
      files.set('Project/Scan.md', midFlightNote)
      fileContents.set('Project/Scan.md', '# User draft written mid-flight')
      return {
        pages: [{ index: 0, markdown: '# OCR extracted text', images: [] }],
      }
    })

    const settings = createSettings(
      { enabled: true, providerId: 'mistral', moveOriginalPdf: true },
      [{ id: 'mistral', type: 'mistral', apiKey: 'test-key' }],
    )
    const converter = new OcrConverter(app, () => settings)

    await converter.convertFile(pdf)

    const applyState = getStagedApplyState(setViewStateMock)
    expect(applyState.file?.path).toBe('Project/Scan.md')
    expect(applyState.originalContent).toBe('# User draft written mid-flight')
    expect(applyState.newContent).toBe('# OCR extracted text\n')
  })

  it('escapes leading frontmatter fence in proposed Markdown staged in ApplyView', async () => {
    const { app, setViewStateMock } = createMockApp()
    const pdf = createPdf('docs/fenced.pdf')
    mockProcess.mockResolvedValue({
      pages: [{ index: 0, markdown: '---\nHorizontal rule', images: [] }],
    })

    const settings = createSettings(
      { enabled: true, providerId: 'mistral', moveOriginalPdf: false },
      [{ id: 'mistral', type: 'mistral', apiKey: 'test-key' }],
    )
    const converter = new OcrConverter(app, () => settings)

    await converter.convertFile(pdf)

    const applyState = getStagedApplyState(setViewStateMock)
    expect(applyState.newContent).toBe('\n---\nHorizontal rule\n')
  })

  it('aborts cleanly without opening ApplyView, writing files, moving PDFs, or showing error notices', async () => {
    const {
      app,
      createFolderMock,
      createMock,
      createBinaryMock,
      renameFileMock,
      setViewStateMock,
    } = createMockApp()
    const pdf = createPdf('docs/report.pdf')
    const abortController = new AbortController()

    mockProcess.mockImplementation(
      (_data, _name, _onProgress, signal) =>
        new Promise((_resolve, reject) => {
          signal?.addEventListener('abort', () => {
            const err = new Error('OCR was cancelled.')
            err.name = 'AbortError'
            reject(err)
          })
        }),
    )

    const settings = createSettings(
      { enabled: true, providerId: 'mistral', moveOriginalPdf: true },
      [{ id: 'mistral', type: 'mistral', apiKey: 'test-key' }],
    )
    const converter = new OcrConverter(app, () => settings)

    const pending = converter.convertFile(pdf, {
      signal: abortController.signal,
    })
    abortController.abort()

    await expect(pending).rejects.toMatchObject({ name: 'AbortError' })

    expect(setViewStateMock).not.toHaveBeenCalled()
    expect(createFolderMock).not.toHaveBeenCalled()
    expect(createMock).not.toHaveBeenCalled()
    expect(createBinaryMock).not.toHaveBeenCalled()
    expect(renameFileMock).not.toHaveBeenCalled()
    expect(mockErrorModalCtor).not.toHaveBeenCalled()

    const noticeMock = Notice as unknown as jest.Mock
    const errorNoticeCalls = noticeMock.mock.calls.filter(
      (call) => typeof call[0] === 'string' && call[0].startsWith('OCR failed'),
    )
    expect(errorNoticeCalls).toHaveLength(0)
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
      'Preparing OCR review for report.pdf...',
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

  it('returns skipped (already-in-flight) when the same PDF is already being converted', async () => {
    const { app } = createMockApp()
    const pdf = createPdf('docs/report.pdf')
    let resolveProcess!: (response: MistralOcrResponse) => void
    mockProcess.mockImplementationOnce(
      () =>
        new Promise<MistralOcrResponse>((resolve) => {
          resolveProcess = resolve
        }),
    )

    const settings = createSettings(
      { enabled: true, providerId: 'mistral', moveOriginalPdf: false },
      [{ id: 'mistral', type: 'mistral', apiKey: 'test-key' }],
    )
    const converter = new OcrConverter(app, () => settings)

    const firstRun = converter.convertFile(pdf)
    const duplicateResult = await converter.convertFile(pdf)

    expect(duplicateResult).toEqual({
      status: 'skipped',
      reason: 'already-in-flight',
    })
    expect(Notice).toHaveBeenCalledWith(
      'report.pdf is already being converted.',
    )

    resolveProcess({
      pages: [{ index: 0, markdown: 'Done', images: [] }],
    })
    await expect(firstRun).resolves.toMatchObject({
      status: 'pending-review',
      targetPath: 'docs/report.md',
    })
  })

  it('invokes onReviewCommitted when the staged ApplyView onCommit hook runs', async () => {
    const { app, setViewStateMock } = createMockApp()
    const pdf = createPdf('docs/report.pdf')
    mockProcess.mockResolvedValue({
      pages: [{ index: 0, markdown: 'Hello world', images: [] }],
    })

    const settings = createSettings(
      { enabled: true, providerId: 'mistral', moveOriginalPdf: false },
      [{ id: 'mistral', type: 'mistral', apiKey: 'test-key' }],
    )
    const converter = new OcrConverter(app, () => settings)
    const onReviewCommitted = jest.fn()

    await converter.convertFile(pdf, {
      suppressCompletionNotice: true,
      onReviewCommitted,
    })

    expect(onReviewCommitted).not.toHaveBeenCalled()

    const applyState = getStagedApplyState(setViewStateMock)
    const savedFile = createPdf('docs/report.md')
    await applyState.onCommit?.(savedFile)

    expect(onReviewCommitted).toHaveBeenCalledTimes(1)
    expect(onReviewCommitted).toHaveBeenCalledWith(savedFile)
  })
})
