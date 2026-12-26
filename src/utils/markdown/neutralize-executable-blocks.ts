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

export function sanitizeExecutableFenceLanguage(language?: string): string {
  const trimmed = language?.trim() ?? ''
  return neutralizeFenceInfoString(trimmed)
}

/**
 * Turns code blocks and inline expressions that plugins would execute
 * (DataviewJS, JS Engine) into non-executable Markdown, so untrusted text
 * never runs as code.
 */
export function neutralizeExecutableCodeBlocks(markdown: string): string {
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
