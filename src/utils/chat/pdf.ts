import { App, TFile, arrayBufferToBase64, loadPdfJs } from 'obsidian'

export const DEFAULT_PDF_MAX_CHARS = 100_000
const MAX_CACHE_ENTRIES = 50

export type PdfExtractionResult = {
  text: string
  pageCount: number
  extractedPages: number
  truncated: boolean
  hasText: boolean
}

type PdfTextItem = {
  str?: unknown
  hasEOL?: unknown
}

type PdfPageProxy = {
  getTextContent: () => Promise<{ items: PdfTextItem[] }>
}

type PdfDocumentProxy = {
  numPages: number
  getPage: (pageNumber: number) => Promise<PdfPageProxy>
  destroy?: () => Promise<void> | void
}

type PdfJsLib = {
  getDocument: (source: { data: Uint8Array }) => {
    promise: Promise<PdfDocumentProxy>
  }
}

type PdfCacheEntry = {
  mtime: number
  maxChars: number
  result: PdfExtractionResult
}

const extractionCache = new Map<string, PdfCacheEntry>()

export function clearPdfExtractionCache(): void {
  extractionCache.clear()
}

function getCacheKey(filePath: string, maxChars: number): string {
  return `${filePath}::${maxChars}`
}

function formatPageItems(items: PdfTextItem[]): string {
  const parts: string[] = []
  for (const item of items) {
    if (typeof item.str !== 'string') continue
    parts.push(item.str)
    if (item.hasEOL) {
      parts.push('\n')
    } else if (item.str.length > 0 && !item.str.endsWith(' ')) {
      parts.push(' ')
    }
  }
  return parts
    .join('')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

export async function extractPdfText(
  file: TFile,
  app: App,
  options?: { maxChars?: number },
): Promise<PdfExtractionResult> {
  const maxChars = options?.maxChars ?? DEFAULT_PDF_MAX_CHARS
  const mtime = file.stat?.mtime ?? 0
  const cacheKey = getCacheKey(file.path, maxChars)

  const cached = extractionCache.get(cacheKey)
  if (cached && cached.mtime === mtime && cached.maxChars === maxChars) {
    return cached.result
  }

  const pdfjsLib = (await loadPdfJs()) as PdfJsLib
  const buffer = await app.vault.readBinary(file)
  const loadingTask = pdfjsLib.getDocument({ data: new Uint8Array(buffer) })
  const pdf = await loadingTask.promise

  try {
    const pageCount = pdf.numPages ?? 0
    const pageSections: string[] = []
    let totalChars = 0
    let extractedPages = 0
    let truncated = false
    let hasText = false

    for (let pageNum = 1; pageNum <= pageCount; pageNum++) {
      const page = await pdf.getPage(pageNum)
      const textContent = await page.getTextContent()
      const pageText = formatPageItems(textContent.items ?? [])
      extractedPages = pageNum

      if (pageText.length > 0) {
        hasText = true
      }

      const section = `--- Page ${pageNum} ---\n${pageText}`
      const separatorLength = pageSections.length > 0 ? 2 : 0

      if (totalChars + separatorLength + section.length > maxChars) {
        const remaining = maxChars - totalChars - separatorLength
        if (remaining > 0) {
          pageSections.push(section.slice(0, remaining))
        }
        truncated = true
        break
      }

      pageSections.push(section)
      totalChars += separatorLength + section.length
    }

    const result: PdfExtractionResult = {
      text: hasText ? pageSections.join('\n\n') : '',
      pageCount,
      extractedPages,
      truncated,
      hasText,
    }

    if (extractionCache.size >= MAX_CACHE_ENTRIES) {
      const oldest = extractionCache.keys().next()
      if (!oldest.done) {
        extractionCache.delete(oldest.value)
      }
    }
    extractionCache.set(cacheKey, { mtime, maxChars, result })

    return result
  } finally {
    await pdf.destroy?.()
  }
}

export async function readPdfAsBase64(file: TFile, app: App): Promise<string> {
  const buffer = await app.vault.readBinary(file)
  return arrayBufferToBase64(buffer)
}
