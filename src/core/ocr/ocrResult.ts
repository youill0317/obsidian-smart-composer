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
const EXECUTABLE_LANGUAGES = new Set(['dataviewjs', 'js-engine'])
const FENCE_OPEN_PATTERN =
  /^((?:[ \t]*(?:>|(?:[-*+]|\d+[.)])(?=[ \t])(?:[ \t]+\[[ xX]\](?=[ \t]))?))*[ \t]*)(`{3,}|~{3,})([ \t]*)([^\r\n]*)(\r?\n?)$/
const COMMONMARK_ESCAPE_OR_ENTITY =
  /\\([!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~])|&#([0-9]+);|&#[xX]([0-9a-fA-F]+);|&([a-zA-Z][a-zA-Z0-9]+);/g
const ASCII_NAMED_ENTITIES: Record<string, string> = {
  Tab: '\t',
  NewLine: '\n',
  excl: '!',
  quot: '"',
  QUOT: '"',
  num: '#',
  dollar: '$',
  percnt: '%',
  amp: '&',
  AMP: '&',
  apos: "'",
  lpar: '(',
  rpar: ')',
  ast: '*',
  midast: '*',
  plus: '+',
  comma: ',',
  period: '.',
  sol: '/',
  colon: ':',
  semi: ';',
  lt: '<',
  LT: '<',
  equals: '=',
  gt: '>',
  GT: '>',
  quest: '?',
  commat: '@',
  lsqb: '[',
  lbrack: '[',
  bsol: '\\',
  rsqb: ']',
  rbrack: ']',
  Hat: '^',
  lowbar: '_',
  UnderBar: '_',
  grave: '`',
  DiacriticalGrave: '`',
  lcub: '{',
  lbrace: '{',
  verbar: '|',
  vert: '|',
  VerticalLine: '|',
  rcub: '}',
  rbrace: '}',
}

type OpenFence = {
  char: '`' | '~'
  length: number
  quoteDepth: number
}

function decodeCommonMarkEscapes(value: string): string {
  return value.replace(
    COMMONMARK_ESCAPE_OR_ENTITY,
    (match, escaped?: string, dec?: string, hex?: string, named?: string) => {
      if (escaped !== undefined) return escaped
      if (dec !== undefined || hex !== undefined) {
        const codePoint =
          dec !== undefined
            ? Number.parseInt(dec, 10)
            : Number.parseInt(hex ?? '', 16)
        if (codePoint === 0 || codePoint > 0x10ffff) return '\uFFFD'
        return String.fromCodePoint(codePoint)
      }
      if (named !== undefined && named in ASCII_NAMED_ENTITIES) {
        return ASCII_NAMED_ENTITIES[named]
      }
      return match
    },
  )
}

function countLeadingQuoteMarkers(line: string): number {
  let depth = 0
  let i = 0
  while (i < line.length) {
    while (i < line.length && (line[i] === ' ' || line[i] === '\t')) i++
    if (line[i] === '>') {
      depth++
      i++
    } else {
      break
    }
  }
  return depth
}

function isClosingFenceLine(line: string, fence: OpenFence): boolean {
  let i = 0
  while (i < line.length) {
    while (i < line.length && (line[i] === ' ' || line[i] === '\t')) i++
    if (line[i] === '>') {
      i++
    } else {
      break
    }
  }
  let count = 0
  while (i + count < line.length && line[i + count] === fence.char) count++
  if (count < fence.length) return false
  for (let j = i + count; j < line.length; j++) {
    const ch = line[j]
    if (ch !== ' ' && ch !== '\t' && ch !== '\r' && ch !== '\n') return false
  }
  return true
}

function neutralizeFenceInfoString(info: string): string {
  const firstWordMatch = /^(\S+)([\s\S]*)$/.exec(info)
  if (!firstWordMatch) return info
  const [, rawFirstWord, rest] = firstWordMatch
  const decoded = decodeCommonMarkEscapes(rawFirstWord)
  const language = decoded.trim().split(/\s+/)[0]?.toLowerCase() ?? ''
  if (!EXECUTABLE_LANGUAGES.has(language)) return info
  return `js${rest}`
}

function isEscapedByBackslash(text: string, pos: number): boolean {
  let backslashes = 0
  for (let i = pos - 1; i >= 0 && text[i] === '\\'; i--) backslashes++
  return backslashes % 2 === 1
}

function normalizeCodeSpanContent(raw: string): string {
  const singleLine = raw.replace(/\r\n|\r|\n/g, ' ')
  if (
    singleLine.length >= 2 &&
    singleLine.startsWith(' ') &&
    singleLine.endsWith(' ') &&
    !/^ +$/.test(singleLine)
  ) {
    return singleLine.slice(1, -1)
  }
  return singleLine
}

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
    if (isEscapedByBackslash(markdown, nextTick)) {
      result += '`'
      i = nextTick + 1
      continue
    }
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
    const normalized = normalizeCodeSpanContent(content)
    const neutralized = normalized.trimStart().startsWith('$=')
      ? content.replace(/^(\s*)\$=/, '$1\\$=')
      : content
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
  let result = ''
  let textBuffer = ''
  let openFence: OpenFence | null = null
  let pos = 0

  while (pos < markdown.length) {
    const newlineIdx = markdown.indexOf('\n', pos)
    const lineEnd = newlineIdx === -1 ? markdown.length : newlineIdx + 1
    const line = markdown.slice(pos, lineEnd)

    if (openFence !== null) {
      if (countLeadingQuoteMarkers(line) < openFence.quoteDepth) {
        openFence = null
        continue
      }
      result += line
      if (isClosingFenceLine(line, openFence)) {
        openFence = null
      }
      pos = lineEnd
      continue
    }

    const fenceMatch = FENCE_OPEN_PATTERN.exec(line)
    if (fenceMatch) {
      const [, prefix, fence, spacing, info, lineEnding] = fenceMatch
      const fenceChar = fence[0] as '`' | '~'
      if (fenceChar === '~' || !info.includes('`')) {
        if (textBuffer.length > 0) {
          result += neutralizeInlineDataviewJs(textBuffer)
          textBuffer = ''
        }
        const safeInfo = neutralizeFenceInfoString(info)
        result += `${prefix}${fence}${spacing}${safeInfo}${lineEnding}`
        openFence = {
          char: fenceChar,
          length: fence.length,
          quoteDepth: countLeadingQuoteMarkers(prefix),
        }
        pos = lineEnd
        continue
      }
    }

    textBuffer += line
    pos = lineEnd
  }

  if (textBuffer.length > 0) {
    result += neutralizeInlineDataviewJs(textBuffer)
  }

  return result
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

    const withImageLinks = (page.markdown ?? '').replace(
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

    return neutralizeExecutableCodeBlocks(withImageLinks)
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
