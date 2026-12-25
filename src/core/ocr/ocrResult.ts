import { OCR_ASSET_FOLDER } from './ocrPaths'
import { MistralOcrPage } from './ocrTypes'

export type OcrImageFile = {
  /** Image id as returned by the API (unique within the document). */
  id: string
  /** File name written to the vault. */
  fileName: string
  /** Base64 data without any data: URI prefix. */
  base64: string
}

export type CombinedOcrResult = {
  markdown: string
  images: OcrImageFile[]
  pageCount: number
  /** False when no page has any text or image. */
  hasContent: boolean
}

const PAGE_SEPARATOR = '\n\n---\n\n'

const IMAGE_REF_PATTERN = /!\[([^\]]*)\]\(([^)]*)\)/g
// Image ids the API uses in markdown, e.g. img-0.jpeg
const API_IMAGE_ID_PATTERN = /^img-\d+\.[a-z0-9]+$/i
// Code blocks that plugins run as JavaScript when the note is opened.
const EXECUTABLE_FENCE_PATTERN =
  /^((?:[ \t]*(?:>|(?:[-*+]|\d+[.)])(?=[ \t])(?:[ \t]+\[[ xX]\](?=[ \t]))?))*[ \t]*(?:`{3,}|~{3,})[ \t]*)(dataviewjs|js-engine)(?![\w-])/gim

function findClosingBackticks(
  text: string,
  from: number,
  tickCount: number,
  limit: number,
): number {
  let pos = from
  while (pos < limit) {
    if (text[pos] === '`') {
      let end = pos
      while (end < limit && text[end] === '`') end++
      if (end - pos === tickCount) return pos
      pos = end
    } else {
      pos++
    }
  }
  return -1
}

function neutralizeInlineDataviewJs(markdown: string): string {
  const blankLinePattern = /\r?\n[ \t]*\r?\n/g
  let nextBlankLine = -1
  let result = ''
  let i = 0

  while (i < markdown.length) {
    const nextTick = markdown.indexOf('`', i)
    if (nextTick === -1) {
      result += markdown.slice(i)
      break
    }
    result += markdown.slice(i, nextTick)
    i = nextTick

    let openEnd = i
    while (openEnd < markdown.length && markdown[openEnd] === '`') openEnd++
    const tickCount = openEnd - i

    if (nextBlankLine < openEnd) {
      blankLinePattern.lastIndex = openEnd
      const match = blankLinePattern.exec(markdown)
      nextBlankLine = match ? match.index : markdown.length
    }

    const closeStart = findClosingBackticks(
      markdown,
      openEnd,
      tickCount,
      nextBlankLine,
    )
    if (closeStart === -1) {
      result += markdown.slice(i, openEnd)
      i = openEnd
      continue
    }

    const content = markdown.slice(openEnd, closeStart)
    const closeEnd = closeStart + tickCount
    const prefixPattern = tickCount < 3 ? /^(\s*)\$=/ : /^([ \t]*)\$=/
    const neutralized = content.replace(prefixPattern, '$1\\$=')
    result +=
      markdown.slice(i, openEnd) +
      neutralized +
      markdown.slice(closeStart, closeEnd)
    i = closeEnd
  }

  return result
}

/**
 * Turns code blocks and inline expressions that plugins would execute
 * (DataviewJS, JS Engine) into non-executable Markdown, so text from a PDF
 * never runs as code.
 */
function neutralizeExecutableCodeBlocks(markdown: string): string {
  return neutralizeInlineDataviewJs(
    markdown.replace(EXECUTABLE_FENCE_PATTERN, '$1js'),
  )
}

function stripDataUriPrefix(data: string): string {
  if (!data.startsWith('data:')) return data
  const comma = data.indexOf(',')
  return comma === -1 ? '' : data.slice(comma + 1)
}

// Characters that would break a markdown link target or be read as an
// Obsidian heading/block reference.
function encodeMarkdownLinkPath(path: string): string {
  return path.replace(
    /[% \t\r\n()<>#^[\]|]/g,
    (char) =>
      `%${char.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0')}`,
  )
}

function sanitizeFileNamePart(value: string): string {
  // eslint-disable-next-line no-control-regex
  return value.replace(/[\\/:*?"<>|#^[\]\u0000-\u001f]/g, '_')
}

function getImageFileName(pdfBaseName: string, imageId: string) {
  return `${sanitizeFileNamePart(pdfBaseName)}_${sanitizeFileNamePart(imageId)}`
}

/**
 * Combines OCR pages into one markdown document, collects extracted images and
 * rewrites image references to their files in the asset folder.
 */
export function combineOcrPages(
  pages: MistralOcrPage[],
  pdfBaseName: string,
): CombinedOcrResult {
  const images: OcrImageFile[] = []
  const usedIds = new Set<string>()
  const sortedPages = [...pages].sort((a, b) => (a.index ?? 0) - (b.index ?? 0))

  const pageMarkdowns = sortedPages.map((page) => {
    // id in this page's markdown -> link target to use instead
    const links = new Map<string, string>()
    const pageImageIds = new Set<string>()
    for (const image of page.images ?? []) {
      if (!image?.id) continue
      pageImageIds.add(image.id)
      const base64 = stripDataUriPrefix(image.image_base64 ?? '')
      if (!base64) continue
      const uniqueId = usedIds.has(image.id)
        ? `p${page.index}-${image.id}`
        : image.id
      usedIds.add(uniqueId)
      const fileName = getImageFileName(pdfBaseName, uniqueId)
      images.push({ id: uniqueId, fileName, base64 })
      links.set(
        image.id,
        encodeMarkdownLinkPath(`${OCR_ASSET_FOLDER}/${fileName}`),
      )
    }

    return neutralizeExecutableCodeBlocks(page.markdown ?? '').replace(
      IMAGE_REF_PATTERN,
      (match, alt: string, rawTarget: string) => {
        const target = rawTarget.trim()
        const link = links.get(target)
        if (link) return `![${alt}](${link})`
        // References to images we do not write would be broken links.
        if (pageImageIds.has(target) || API_IMAGE_ID_PATTERN.test(target)) {
          return ''
        }
        return match
      },
    )
  })

  const trimmedPages = pageMarkdowns.map((page) => page.trim())
  const markdown = trimmedPages.join(PAGE_SEPARATOR)
  return {
    markdown: markdown.length > 0 ? `${markdown}\n` : '',
    images,
    pageCount: sortedPages.length,
    hasContent: images.length > 0 || trimmedPages.some((page) => page !== ''),
  }
}
