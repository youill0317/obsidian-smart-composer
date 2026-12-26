// Code blocks that plugins run as JavaScript when the note or message is rendered.
// Broad container/whitespace prefix used when neutralizing executable fence
// info strings so tabs after container markers (e.g. `>\t`, `-\t`, `1.\t`) and
// deeply indented fences inside multi-line or nested lists remain defensively
// neutralized even where Obsidian and CommonMark parsers differ.
const DEFENSIVE_CONTAINER_PREFIX_SOURCE =
  '(?:[ \\t]*(?:>|(?:[-*+]|\\d+[.)])(?=[ \\t])(?:[ \\t]+\\[[ xX]\\](?=[ \\t]))?))*[ \\t]*'

const DEFENSIVE_FENCED_CODE_OPENING_LINE_REGEX = new RegExp(
  `^(${DEFENSIVE_CONTAINER_PREFIX_SOURCE})(\`{3,}|~{3,})([ \\t]*)([^\\r\\n]*)(\\r?\\n?)$`,
)

const DEFENSIVE_LINE_START_CONTAINER_PREFIX_REGEX = new RegExp(
  `^${DEFENSIVE_CONTAINER_PREFIX_SOURCE}$`,
)

// Strict CommonMark prefix (0-3 ASCII spaces, no tabs) used only when deciding
// whether a fence may suppress neutralization of subsequent lines.
const STRICT_CONTAINER_MARKER_SOURCE =
  ' {0,3}(?:> ?|(?:[-*+]|\\d+[.)]) (?: {0,3}\\[[ xX]\\] )?)'

const STRICT_CONTAINER_PREFIX_SOURCE = `(?:${STRICT_CONTAINER_MARKER_SOURCE})* {0,3}`

const STRICT_FENCED_CODE_OPENING_LINE_REGEX = new RegExp(
  `^(${STRICT_CONTAINER_PREFIX_SOURCE})(\`{3,}|~{3,})([ \\t]*)([^\\r\\n]*)(\\r?\\n?)$`,
)

const LINE_START_CONTAINER_PREFIX_REGEX = new RegExp(
  `^${STRICT_CONTAINER_PREFIX_SOURCE}$`,
)

const INDENTED_CODE_LINE_PREFIX_REGEX = new RegExp(
  `^(?:${STRICT_CONTAINER_MARKER_SOURCE})*(?: {4}| {0,3}\\t)`,
)

const LIST_MARKER_PREFIX_REGEX = /^( {0,3}(?:[-*+]|\d+[.)]) {1,4})/
const TASK_CHECKBOX_PREFIX_REGEX = /^( {0,3}\[[ xX]\] )/

const SHARED_NAMED_HTML_ENTITIES: Record<string, string> = {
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
}

type NeutralizerProfile = {
  executableLanguages: ReadonlySet<string>
  tokenRegex: RegExp
  namedEntities: Record<string, string>
  guardSurrogates: boolean
  decodeFullInfoString: boolean
  blankLinePatternSource: string
  skipFencedCodeOpenings: boolean
  normalizeCodeSpan: boolean
}

type OpenFence = {
  char: '`' | '~'
  length: number
  quoteDepth: number
  listIndent: number
}

const MARKDOWN_PROFILE: NeutralizerProfile = {
  executableLanguages: new Set([
    'dataviewjs',
    'js-engine',
    'meta-bind-js-view',
  ]),
  tokenRegex:
    /\\([^\r\n])|&#([0-9]{1,7});|&#[xX]([0-9a-fA-F]{1,6});|&([a-zA-Z][a-zA-Z0-9]*);/g,
  namedEntities: {
    ...SHARED_NAMED_HTML_ENTITIES,
    nbsp: '\u00a0',
    tilde: '~',
  },
  guardSurrogates: true,
  decodeFullInfoString: true,
  blankLinePatternSource: '\\r?\\n(?:[ \\t]*>)*[ \\t]*\\r?\\n',
  skipFencedCodeOpenings: true,
  normalizeCodeSpan: false,
}

const BLOCK_PROFILE: NeutralizerProfile = {
  executableLanguages: new Set(['dataviewjs', 'js-engine']),
  tokenRegex:
    /\\([!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~])|&#([0-9]+);|&#[xX]([0-9a-fA-F]+);|&([a-zA-Z][a-zA-Z0-9]+);/g,
  namedEntities: {
    ...SHARED_NAMED_HTML_ENTITIES,
    midast: '*',
    lbrack: '[',
    rbrack: ']',
    UnderBar: '_',
    DiacriticalGrave: '`',
    lbrace: '{',
    vert: '|',
    VerticalLine: '|',
    rbrace: '}',
  },
  guardSurrogates: false,
  decodeFullInfoString: false,
  blankLinePatternSource: '\\r?\\n[ \\t]*\\r?\\n',
  skipFencedCodeOpenings: false,
  normalizeCodeSpan: true,
}

function decodeCodePoint(codePoint: number, guardSurrogates: boolean): string {
  if (
    !Number.isFinite(codePoint) ||
    codePoint <= 0 ||
    codePoint > 0x10ffff ||
    (guardSurrogates && codePoint >= 0xd800 && codePoint <= 0xdfff)
  ) {
    return '\ufffd'
  }
  return String.fromCodePoint(codePoint)
}

function decodeCommonMarkTokens(
  rawInfo: string,
  profile: NeutralizerProfile,
): string {
  return rawInfo.replace(
    profile.tokenRegex,
    (
      match,
      escaped?: string,
      dec?: string,
      hex?: string,
      entityName?: string,
    ) => {
      if (escaped !== undefined) return escaped
      if (dec !== undefined || hex !== undefined) {
        const codePoint =
          dec !== undefined
            ? Number.parseInt(dec, 10)
            : Number.parseInt(hex ?? '', 16)
        return decodeCodePoint(codePoint, profile.guardSurrogates)
      }
      if (
        entityName !== undefined &&
        Object.prototype.hasOwnProperty.call(profile.namedEntities, entityName)
      ) {
        return profile.namedEntities[entityName]
      }
      return match
    },
  )
}

/**
 * Decodes CommonMark backslash escapes and HTML character references in a
 * fenced code block info string in a single left-to-right pass.
 */
export function decodeCommonMarkInfoString(rawInfo: string): string {
  return decodeCommonMarkTokens(rawInfo, MARKDOWN_PROFILE)
}

export function isExecutableCodeBlockLanguage(language: string): boolean {
  return MARKDOWN_PROFILE.executableLanguages.has(language.trim().toLowerCase())
}

function neutralizeFenceInfoString(
  rawInfo: string,
  profile: NeutralizerProfile,
): string {
  if (!rawInfo) return rawInfo

  if (profile.decodeFullInfoString) {
    const decodedInfo = decodeCommonMarkTokens(rawInfo, profile).trim()
    const firstWord = /^(\S+)/.exec(decodedInfo)?.[1]
    if (
      !firstWord ||
      !profile.executableLanguages.has(firstWord.toLowerCase())
    ) {
      return rawInfo
    }

    const rawTokenMatch = /^(\S+)([\s\S]*)$/.exec(rawInfo)
    if (rawTokenMatch) {
      const [, rawFirstToken, rawRest] = rawTokenMatch
      if (
        decodeCommonMarkTokens(rawFirstToken, profile).trim().toLowerCase() ===
        firstWord.toLowerCase()
      ) {
        return `js${rawRest}`
      }
    }
    return 'js'
  }

  const firstWordMatch = /^(\S+)([\s\S]*)$/.exec(rawInfo)
  if (!firstWordMatch) return rawInfo
  const [, rawFirstWord, rest] = firstWordMatch
  const decoded = decodeCommonMarkTokens(rawFirstWord, profile)
  const language = decoded.trim().split(/\s+/)[0]?.toLowerCase() ?? ''
  return profile.executableLanguages.has(language) ? `js${rest}` : rawInfo
}

function scanLeadingQuoteMarkers(line: string): {
  depth: number
  index: number
} {
  let depth = 0
  let i = 0
  while (i < line.length) {
    let spaces = 0
    while (spaces < 3 && i + spaces < line.length && line[i + spaces] === ' ') {
      spaces++
    }
    if (i + spaces < line.length && line[i + spaces] === '>') {
      depth++
      i += spaces + 1
      if (i < line.length && line[i] === ' ') {
        i++
      }
    } else {
      break
    }
  }
  return { depth, index: i }
}

function getListContainerIndent(prefixAfterQuotes: string): number {
  let indent = 0
  let rest = prefixAfterQuotes
  while (rest.length > 0) {
    const markerMatch = LIST_MARKER_PREFIX_REGEX.exec(rest)
    if (!markerMatch) break
    indent += markerMatch[1].length
    rest = rest.slice(markerMatch[1].length)
    const checkboxMatch = TASK_CHECKBOX_PREFIX_REGEX.exec(rest)
    if (checkboxMatch) {
      rest = rest.slice(checkboxMatch[1].length)
    }
  }
  return indent
}

function isBlankAfterIndex(line: string, index: number): boolean {
  for (let i = index; i < line.length; i++) {
    const ch = line[i]
    if (ch !== ' ' && ch !== '\t' && ch !== '\r' && ch !== '\n') return false
  }
  return true
}

function countLeadingIndentColumns(line: string, index: number): number {
  let col = 0
  for (let i = index; i < line.length; i++) {
    const ch = line[i]
    if (ch === ' ') {
      col++
    } else if (ch === '\t') {
      col += 4 - (col % 4)
    } else {
      break
    }
  }
  return col
}

function isClosingFenceLine(line: string, fence: OpenFence): boolean {
  const { depth, index } = scanLeadingQuoteMarkers(line)
  if (depth !== fence.quoteDepth) return false
  let i = index
  const maxSpaces = fence.listIndent + 3
  let spaces = 0
  while (spaces < maxSpaces && i < line.length && line[i] === ' ') {
    i++
    spaces++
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

function isNonStrictLineStartPrefixAt(text: string, index: number): boolean {
  const prevNewline = text.lastIndexOf('\n', index - 1)
  const linePrefix = text.slice(prevNewline + 1, index)
  if (INDENTED_CODE_LINE_PREFIX_REGEX.test(linePrefix)) return true
  return (
    DEFENSIVE_LINE_START_CONTAINER_PREFIX_REGEX.test(linePrefix) &&
    !LINE_START_CONTAINER_PREFIX_REGEX.test(linePrefix)
  )
}

function isEscapedByBackslash(text: string, index: number): boolean {
  let backslashes = 0
  for (let pos = index - 1; pos >= 0 && text[pos] === '\\'; pos--) {
    backslashes++
  }
  return backslashes % 2 === 1
}

function isFencedCodeOpeningAt(
  text: string,
  tickStart: number,
  tickEnd: number,
): boolean {
  if (tickEnd - tickStart < 3) return false
  const prevNewline = text.lastIndexOf('\n', tickStart - 1)
  if (
    !LINE_START_CONTAINER_PREFIX_REGEX.test(
      text.slice(prevNewline + 1, tickStart),
    )
  ) {
    return false
  }
  const nextNewline = text.indexOf('\n', tickEnd)
  const lineEnd = nextNewline === -1 ? text.length : nextNewline
  return !text.slice(tickEnd, lineEnd).includes('`')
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

function neutralizeInlineDataviewJs(
  markdown: string,
  profile: NeutralizerProfile,
): string {
  const blankLinePattern = new RegExp(profile.blankLinePatternSource, 'g')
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
    let neutralized: string
    if (
      profile.skipFencedCodeOpenings &&
      isFencedCodeOpeningAt(markdown, i, openEnd)
    ) {
      neutralized = content
    } else if (profile.normalizeCodeSpan) {
      const normalized = normalizeCodeSpanContent(content)
      neutralized = normalized.trimStart().startsWith('$=')
        ? content.replace(/^(\s*)\$=/, '$1\\$=')
        : content
    } else {
      neutralized = content.replace(/^(\s*)\$=/, '$1\\$=')
    }

    if (neutralized === content && isNonStrictLineStartPrefixAt(markdown, i)) {
      const nextNewline = markdown.indexOf('\n', openEnd)
      if (nextNewline !== -1 && closeStart > nextNewline) {
        result += markdown.slice(i, openEnd)
        i = openEnd
        continue
      }
    }

    result +=
      markdown.slice(i, openEnd) +
      neutralized +
      markdown.slice(closeStart, closeEnd)
    i = closeEnd
  }

  return result
}

export function sanitizeExecutableFenceLanguage(language?: string): string {
  return neutralizeFenceInfoString(language?.trim() ?? '', BLOCK_PROFILE)
}

function neutralizeExecutableFenceLine(
  line: string,
  profile: NeutralizerProfile,
): string {
  const match = DEFENSIVE_FENCED_CODE_OPENING_LINE_REGEX.exec(line)
  if (!match) return line
  const [, prefix, fence, spacing, rawInfo, lineEnding] = match
  // Per CommonMark, backtick fence info strings cannot contain backticks;
  // such lines are inline code spans rather than fenced code blocks.
  if (!rawInfo || (fence.startsWith('`') && rawInfo.includes('`'))) {
    return line
  }
  const safeInfo = neutralizeFenceInfoString(rawInfo, profile)
  return safeInfo === rawInfo
    ? line
    : `${prefix}${fence}${spacing}${safeInfo}${lineEnding}`
}

/**
 * Neutralizes executable Obsidian plugin code fences (e.g. dataviewjs,
 * js-engine, meta-bind-js-view) and inline DataviewJS ($=) code spans so
 * untrusted Markdown renders safely without executing arbitrary JavaScript.
 */
export function neutralizeExecutableMarkdown(markdown: string): string {
  const neutralizedFences = markdown.replace(/[^\r\n]+/g, (line) =>
    neutralizeExecutableFenceLine(line, MARKDOWN_PROFILE),
  )

  return neutralizeInlineDataviewJs(neutralizedFences, MARKDOWN_PROFILE)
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
  let maybeOpenFence: OpenFence | null = null
  let pos = 0

  while (pos < markdown.length) {
    const newlineIdx = markdown.indexOf('\n', pos)
    const lineEnd = newlineIdx === -1 ? markdown.length : newlineIdx + 1
    const line = markdown.slice(pos, lineEnd)

    if (openFence !== null) {
      const { depth, index: afterQuotes } = scanLeadingQuoteMarkers(line)
      if (
        depth < openFence.quoteDepth ||
        (openFence.listIndent > 0 &&
          !isBlankAfterIndex(line, afterQuotes) &&
          countLeadingIndentColumns(line, afterQuotes) < openFence.listIndent)
      ) {
        openFence = null
        continue
      }
      if (isClosingFenceLine(line, openFence)) {
        result += line
        openFence = null
      } else {
        result += neutralizeExecutableFenceLine(line, BLOCK_PROFILE)
      }
      pos = lineEnd
      continue
    }

    if (maybeOpenFence !== null) {
      const { depth } = scanLeadingQuoteMarkers(line)
      if (depth < maybeOpenFence.quoteDepth) {
        maybeOpenFence = null
      } else if (isClosingFenceLine(line, maybeOpenFence)) {
        if (textBuffer.length > 0) {
          result += neutralizeInlineDataviewJs(textBuffer, BLOCK_PROFILE)
          textBuffer = ''
        }
        result += line
        maybeOpenFence = null
        pos = lineEnd
        continue
      }
    }

    const strictFenceMatch = STRICT_FENCED_CODE_OPENING_LINE_REGEX.exec(line)
    if (strictFenceMatch) {
      const [, prefix, fence, spacing, info, lineEnding] = strictFenceMatch
      const fenceChar = fence[0] as '`' | '~'
      if (fenceChar === '~' || !info.includes('`')) {
        if (textBuffer.length > 0) {
          result += neutralizeInlineDataviewJs(textBuffer, BLOCK_PROFILE)
          textBuffer = ''
        }
        const safeInfo = neutralizeFenceInfoString(info, BLOCK_PROFILE)
        result += `${prefix}${fence}${spacing}${safeInfo}${lineEnding}`
        const { depth: quoteDepth, index: quoteEnd } =
          scanLeadingQuoteMarkers(prefix)
        openFence = {
          char: fenceChar,
          length: fence.length,
          quoteDepth,
          listIndent: getListContainerIndent(prefix.slice(quoteEnd)),
        }
        maybeOpenFence = null
        pos = lineEnd
        continue
      }
    }

    const defensiveFenceMatch =
      DEFENSIVE_FENCED_CODE_OPENING_LINE_REGEX.exec(line)
    if (defensiveFenceMatch) {
      const [, prefix, fence, spacing, info, lineEnding] = defensiveFenceMatch
      const fenceChar = fence[0] as '`' | '~'
      if (fenceChar === '~' || !info.includes('`')) {
        maybeOpenFence = {
          char: fenceChar,
          length: fence.length,
          quoteDepth: scanLeadingQuoteMarkers(prefix).depth,
          listIndent: 0,
        }
        if (info) {
          const safeInfo = neutralizeFenceInfoString(info, BLOCK_PROFILE)
          if (safeInfo !== info) {
            if (textBuffer.length > 0) {
              result += neutralizeInlineDataviewJs(textBuffer, BLOCK_PROFILE)
              textBuffer = ''
            }
            result += `${prefix}${fence}${spacing}${safeInfo}${lineEnding}`
            pos = lineEnd
            continue
          }
        }
      }
    }

    textBuffer += line
    pos = lineEnd
  }

  if (textBuffer.length > 0) {
    result += neutralizeInlineDataviewJs(textBuffer, BLOCK_PROFILE)
  }

  return result
}
