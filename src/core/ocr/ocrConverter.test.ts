import { App, Notice, TFile, TFolder } from 'obsidian'

import {
  SmartComposerSettings,
  smartComposerSettingsSchema,
} from '../../settings/schema/setting.types'
import { LLMProvider } from '../../types/provider.types'

import { MistralOcrClient } from './mistralOcrClient'
import { OcrConverter } from './ocrConverter'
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

const mockProcess = jest.fn<
  Promise<MistralOcrResponse>,
  [ArrayBuffer, string, ((stage: 'uploading' | 'processing') => void)?]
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
    createFolderMock,
    createMock,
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
})
