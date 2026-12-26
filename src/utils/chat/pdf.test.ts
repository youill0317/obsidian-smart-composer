import { App, TFile, loadPdfJs } from 'obsidian'

import { clearPdfExtractionCache, extractPdfText } from './pdf'

const mockLoadPdfJs = loadPdfJs as jest.Mock

function createMockPdfFile(path: string, mtime = 1000, size = 1024): TFile {
  const file = Object.create(TFile.prototype) as TFile
  const name = path.split('/').pop() ?? path
  Object.assign(file, {
    path,
    name,
    basename: name.replace(/\.pdf$/i, ''),
    extension: 'pdf',
    stat: { ctime: mtime, mtime, size },
  })
  return file
}

function createMockPdfDocument(pages: string[]) {
  const destroy = jest.fn().mockResolvedValue(undefined)
  const getPage = jest.fn(async (pageNum: number) => ({
    getTextContent: async () => ({
      items: pages[pageNum - 1]
        ? [{ str: pages[pageNum - 1], hasEOL: true }]
        : [],
    }),
  }))

  return {
    doc: {
      numPages: pages.length,
      getPage,
      destroy,
    },
    spies: { getPage, destroy },
  }
}

describe('extractPdfText', () => {
  beforeEach(() => {
    clearPdfExtractionCache()
    mockLoadPdfJs.mockReset()
  })

  it('extracts page-labeled text and caches by path and mtime', async () => {
    const { doc, spies } = createMockPdfDocument([
      'First page text',
      'Second page text',
    ])
    mockLoadPdfJs.mockResolvedValue({
      getDocument: jest.fn(() => ({ promise: Promise.resolve(doc) })),
    })

    const readBinary = jest
      .fn()
      .mockResolvedValue(new Uint8Array([1, 2, 3]).buffer)
    const app = {
      vault: { readBinary },
    } as unknown as App

    const file = createMockPdfFile('Papers/paper.pdf', 1000)

    const first = await extractPdfText(file, app)
    expect(first).toEqual({
      text: '--- Page 1 ---\nFirst page text\n\n--- Page 2 ---\nSecond page text',
      pageCount: 2,
      extractedPages: 2,
      truncated: false,
      hasText: true,
    })
    expect(readBinary).toHaveBeenCalledTimes(1)
    expect(spies.destroy).toHaveBeenCalledTimes(1)

    // Second call with same path and mtime hits cache
    const second = await extractPdfText(file, app)
    expect(second).toEqual(first)
    expect(readBinary).toHaveBeenCalledTimes(1)

    // Updated mtime invalidates cache
    const updatedFile = createMockPdfFile('Papers/paper.pdf', 2000)
    await extractPdfText(updatedFile, app)
    expect(readBinary).toHaveBeenCalledTimes(2)
  })

  it('truncates extracted text when exceeding maxChars cap', async () => {
    const { doc } = createMockPdfDocument([
      'A'.repeat(40),
      'B'.repeat(40),
      'C'.repeat(40),
    ])
    mockLoadPdfJs.mockResolvedValue({
      getDocument: jest.fn(() => ({ promise: Promise.resolve(doc) })),
    })
    const app = {
      vault: {
        readBinary: jest.fn().mockResolvedValue(new ArrayBuffer(8)),
      },
    } as unknown as App

    const file = createMockPdfFile('Papers/long.pdf', 1000)
    const result = await extractPdfText(file, app, { maxChars: 60 })

    expect(result.truncated).toBe(true)
    expect(result.hasText).toBe(true)
    expect(result.text.length).toBeLessThanOrEqual(60)
    expect(result.text).toContain('--- Page 1 ---')
  })

  it('reports hasText=false when PDF has no extractable text layer', async () => {
    const { doc } = createMockPdfDocument(['   ', ''])
    mockLoadPdfJs.mockResolvedValue({
      getDocument: jest.fn(() => ({ promise: Promise.resolve(doc) })),
    })
    const app = {
      vault: {
        readBinary: jest.fn().mockResolvedValue(new ArrayBuffer(8)),
      },
    } as unknown as App

    const file = createMockPdfFile('Papers/scanned.pdf', 1000)
    const result = await extractPdfText(file, app)

    expect(result.hasText).toBe(false)
    expect(result.text).toBe('')
    expect(result.pageCount).toBe(2)
  })
})
