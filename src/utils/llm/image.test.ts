import { App, Notice, TFile } from 'obsidian'

import {
  MAX_IMAGE_BYTES,
  filesToMentionableImages,
  getVaultImageMimeType,
  parseImageDataUrl,
  vaultFilesToMentionableImages,
} from './image'

function createMockImageFile(path: string, size: number): TFile {
  const file = Object.create(TFile.prototype) as TFile
  const name = path.split('/').pop() ?? path
  Object.assign(file, {
    path,
    name,
    basename: name.replace(/\.[^.]+$/, ''),
    extension: name.includes('.') ? (name.split('.').pop() ?? '') : '',
    stat: { size, ctime: 0, mtime: 0 },
  })
  return file
}

describe('getVaultImageMimeType', () => {
  it('maps supported raster image extensions case-insensitively', () => {
    expect(getVaultImageMimeType('png')).toBe('image/png')
    expect(getVaultImageMimeType('PNG')).toBe('image/png')
    expect(getVaultImageMimeType('jpg')).toBe('image/jpeg')
    expect(getVaultImageMimeType('JPEG')).toBe('image/jpeg')
    expect(getVaultImageMimeType('webp')).toBe('image/webp')
    expect(getVaultImageMimeType('gif')).toBe('image/gif')
  })

  it('returns null for unsupported extensions', () => {
    expect(getVaultImageMimeType('pdf')).toBeNull()
    expect(getVaultImageMimeType('mp3')).toBeNull()
    expect(getVaultImageMimeType('svg')).toBeNull()
    expect(getVaultImageMimeType('md')).toBeNull()
  })
})

describe('vaultFilesToMentionableImages', () => {
  const noticeMock = Notice as jest.Mock

  beforeEach(() => {
    noticeMock.mockClear()
  })

  it('reads vault images via readBinary and encodes data URLs with mapped MIME types', async () => {
    const pngFile = createMockImageFile('Assets/chart.PNG', 4)
    const jpgFile = createMockImageFile('Assets/photo.jpg', 3)
    const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47]).buffer
    const jpgBytes = new Uint8Array([0xff, 0xd8, 0xff]).buffer

    const readBinary = jest.fn(async (file: TFile) =>
      file === pngFile ? pngBytes : jpgBytes,
    )
    const app = { vault: { readBinary } } as unknown as App

    const result = await vaultFilesToMentionableImages([pngFile, jpgFile], app)

    expect(readBinary).toHaveBeenCalledTimes(2)
    expect(result).toHaveLength(2)
    expect(result[0]).toEqual({
      type: 'image',
      name: 'chart.PNG',
      mimeType: 'image/png',
      data: `data:image/png;base64,${Buffer.from(pngBytes).toString('base64')}`,
    })
    expect(parseImageDataUrl(result[0].data)).toEqual({
      mimeType: 'image/png',
      base64Data: Buffer.from(pngBytes).toString('base64'),
    })
    expect(result[1]).toEqual({
      type: 'image',
      name: 'photo.jpg',
      mimeType: 'image/jpeg',
      data: `data:image/jpeg;base64,${Buffer.from(jpgBytes).toString('base64')}`,
    })
    expect(noticeMock).not.toHaveBeenCalled()
  })

  it('skips images over 20 MB before calling readBinary and displays a Notice', async () => {
    const validFile = createMockImageFile('Assets/small.webp', 1024)
    const oversizedFile = createMockImageFile(
      'Assets/huge.png',
      MAX_IMAGE_BYTES + 1,
    )
    const bytes = new Uint8Array([1, 2, 3, 4]).buffer
    const readBinary = jest.fn(async () => bytes)
    const app = { vault: { readBinary } } as unknown as App

    const result = await vaultFilesToMentionableImages(
      [validFile, oversizedFile],
      app,
    )

    expect(readBinary).toHaveBeenCalledTimes(1)
    expect(readBinary).toHaveBeenCalledWith(validFile)
    expect(result).toHaveLength(1)
    expect(result[0].name).toBe('small.webp')
    expect(result[0].mimeType).toBe('image/webp')
    expect(noticeMock).toHaveBeenCalledWith('Skipped images larger than 20 MB.')
  })

  it('ignores unsupported extensions without reading them', async () => {
    const pdfFile = createMockImageFile('Docs/manual.pdf', 100)
    const readBinary = jest.fn()
    const app = { vault: { readBinary } } as unknown as App

    const result = await vaultFilesToMentionableImages([pdfFile], app)

    expect(result).toEqual([])
    expect(readBinary).not.toHaveBeenCalled()
    expect(noticeMock).not.toHaveBeenCalled()
  })
})

describe('filesToMentionableImages', () => {
  const originalFileReader = global.FileReader
  const noticeMock = Notice as jest.Mock

  beforeEach(() => {
    noticeMock.mockClear()
  })

  afterEach(() => {
    global.FileReader = originalFileReader
  })

  it('rejects cleanly when FileReader triggers onerror', async () => {
    class FailingFileReader {
      result: string | null = null
      onload: (() => void) | null = null
      onerror: (() => void) | null = null
      readAsDataURL() {
        setTimeout(() => this.onerror?.(), 0)
      }
    }
    global.FileReader = FailingFileReader as unknown as typeof FileReader

    const mockFile = {
      name: 'broken.png',
      type: 'image/png',
      size: 128,
    } as File

    await expect(filesToMentionableImages([mockFile])).rejects.toThrow(
      'Failed to read file',
    )
  })
})
