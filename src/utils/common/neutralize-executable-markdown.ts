const EXECUTABLE_CODE_BLOCK_LANGUAGES = new Set([
  'dataviewjs',
  'js-engine',
  'meta-bind-js-view',
])

const CONTAINER_PREFIX_SOURCE =
  '(?:[ \\t]*(?:>|(?:[-*+]|\\d+[.)])(?=[ \\t])(?:[ \\t]+\\[[ xX]\\](?=[ \\t]))?))*[ \\t]*'

const FENCED_CODE_OPENING_LINE_REGEX = new RegExp(
  `^(${CONTAINER_PREFIX_SOURCE})([\`]{3,}|[~]{3,})([ \\t]*)([^\\r\\n]*)$`,
)

const LINE_START_CONTAINER_PREFIX_REGEX = new RegExp(
  `^${CONTAINER_PREFIX_SOURCE}$`,
)

const NAMED_HTML_ENTITIES: Record<string, string> = {
  Tab: '\t',
  NewLine: '\n',
  nbsp: '\u00a0',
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
  bsol: '\\',
  rsqb: ']',
  Hat: '^',
  lowbar: '_',
  grave: '`',
  lcub: '{',
  verbar: '|',
  rcub: '}',
  tilde: '~',
}

const INFO_STRING_TOKEN_REGEX =
  /\\([^\r\n])|&#[xX]([0-9a-fA-F]{1,6});|&#([0-9]{1,7});|&([a-zA-Z][a-zA-Z0-9]*);/g

function decodeCodePoint(codePoint: number): string {
  if (
    !Number.isFinite(codePoint) ||
    codePoint <= 0 ||
    codePoint > 0x10ffff ||
    (codePoint >= 0xd800 && codePoint <= 0xdfff)
  ) {
    return '\ufffd'
  }
  return String.fromCodePoint(codePoint)
}

/**
 * Decodes CommonMark backslash escapes and HTML character references in a
 * fenced code block info string in a single left-to-right pass.
 */
export function decodeCommonMarkInfoString(rawInfo: string): string {
  return rawInfo.replace(
    INFO_STRING_TOKEN_REGEX,
    (
      match,
      escapedChar?: string,
      hexDigits?: string,
      decDigits?: string,
      entityName?: string,
    ) => {
      if (escapedChar !== undefined) {
        return escapedChar
      }
      if (hexDigits !== undefined) {
        return decodeCodePoint(parseInt(hexDigits, 16))
      }
      if (decDigits !== undefined) {
        return decodeCodePoint(parseInt(decDigits, 10))
      }
      if (entityName !== undefined) {
        return NAMED_HTML_ENTITIES[entityName] ?? match
      }
      return match
    },
  )
}

export function isExecutableCodeBlockLanguage(language: string): boolean {
  return EXECUTABLE_CODE_BLOCK_LANGUAGES.has(language.trim().toLowerCase())
}

function neutralizeExecutableFenceLine(line: string): string {
  const match = FENCED_CODE_OPENING_LINE_REGEX.exec(line)
  if (!match) {
    return line
  }

  const [, prefix, fence, leadingSpaces, rawInfo] = match
  if (!rawInfo) {
    return line
  }

  // Per CommonMark, backtick fence info strings cannot contain backticks;
  // such lines are inline code spans rather than fenced code blocks.
  if (fence.startsWith('`') && rawInfo.includes('`')) {
    return line
  }

  const decodedInfo = decodeCommonMarkInfoString(rawInfo).trim()
  if (!decodedInfo) {
    return line
  }

  const firstWordMatch = /^(\S+)/.exec(decodedInfo)
  if (!firstWordMatch) {
    return line
  }

  const firstWord = firstWordMatch[1]
  if (!isExecutableCodeBlockLanguage(firstWord)) {
    return line
  }

  const rawTokenMatch = /^(\S+)([\s\S]*)$/.exec(rawInfo)
  if (rawTokenMatch) {
    const [, rawFirstToken, rawRest] = rawTokenMatch
    if (
      decodeCommonMarkInfoString(rawFirstToken).trim().toLowerCase() ===
      firstWord.toLowerCase()
    ) {
      return `${prefix}${fence}${leadingSpaces}js${rawRest}`
    }
  }

  return `${prefix}${fence}${leadingSpaces}js`
}

function neutralizeExecutableFences(markdown: string): string {
  return markdown.replace(/[^\r\n]+/g, (line) =>
    neutralizeExecutableFenceLine(line),
  )
}

function isEscapedByBackslash(text: string, index: number): boolean {
  let backslashes = 0
  let pos = index - 1
  while (pos >= 0 && text[pos] === '\\') {
    backslashes++
    pos--
  }
  return backslashes % 2 === 1
}

function isFencedCodeOpeningAt(
  text: string,
  tickStart: number,
  tickEnd: number,
): boolean {
  if (tickEnd - tickStart < 3) {
    return false
  }
  const prevNewline = text.lastIndexOf('\n', tickStart - 1)
  const linePrefix = text.slice(prevNewline + 1, tickStart)
  if (!LINE_START_CONTAINER_PREFIX_REGEX.test(linePrefix)) {
    return false
  }
  let lineEnd = text.indexOf('\n', tickEnd)
  if (lineEnd === -1) {
    lineEnd = text.length
  }
  const restOfLine = text.slice(tickEnd, lineEnd)
  return !restOfLine.includes('`')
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
  const blankLinePattern = /\r?\n(?:[ \t]*>)*[ \t]*\r?\n/g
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

    // In CommonMark, a backslash-escaped backtick outside a code span is
    // literal and cannot open a code span.
    if (isEscapedByBackslash(markdown, i)) {
      result += '`'
      i++
      continue
    }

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
    const isFencedBlock = isFencedCodeOpeningAt(markdown, i, openEnd)
    const neutralized = isFencedBlock
      ? content
      : content.replace(/^(\s*)\$=/, '$1\\$=')

    result +=
      markdown.slice(i, openEnd) +
      neutralized +
      markdown.slice(closeStart, closeEnd)
    i = closeEnd
  }

  return result
}

/**
 * Neutralizes executable Obsidian plugin code fences (e.g. dataviewjs,
 * js-engine, meta-bind-js-view) and inline DataviewJS ($=) code spans so
 * untrusted Markdown renders safely without executing arbitrary JavaScript.
 */
export function neutralizeExecutableMarkdown(markdown: string): string {
  return neutralizeInlineDataviewJs(neutralizeExecutableFences(markdown))
}
