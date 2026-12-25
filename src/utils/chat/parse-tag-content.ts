export type ParsedTagContent =
  | { type: 'string'; content: string }
  | {
      type: 'smtcmp_block'
      content: string
      language?: string
      filename?: string
      startLine?: number
      endLine?: number
    }
  | {
      type: 'think'
      content: string
    }

const CUSTOM_TAG_HINT_REGEX = /<(?:smtcmp_block|think)/i
const SMTCMP_BLOCK_TAG = 'smtcmp_block'
const THINK_TAG = 'think'

type BlockAttributes = {
  language?: string
  filename?: string
  startLine?: number
  endLine?: number
}

type ParsedOpeningTag = {
  tagEnd: number
  selfClosing: boolean
  attributes: BlockAttributes
}

function isAsciiWhitespace(code: number): boolean {
  return (
    code === 32 /* ' ' */ ||
    code === 9 /* '\t' */ ||
    code === 10 /* '\n' */ ||
    code === 13 /* '\r' */ ||
    code === 12 /* '\f' */
  )
}

function isTagNameBoundary(code: number): boolean {
  return (
    isAsciiWhitespace(code) || code === 62 /* '>' */ || code === 47 /* '/' */
  )
}

function matchesTagName(
  input: string,
  start: number,
  lowerTagName: string,
): boolean {
  for (let i = 0; i < lowerTagName.length; i++) {
    let code = input.charCodeAt(start + i)
    if (code >= 65 && code <= 90) {
      code += 32
    }
    if (code !== lowerTagName.charCodeAt(i)) {
      return false
    }
  }
  return true
}

function trimSingleNewlines(content: string): string {
  let start = 0
  let end = content.length
  if (start < end && content.charCodeAt(start) === 10) {
    start++
  }
  if (start < end && content.charCodeAt(end - 1) === 10) {
    end--
  }
  return start === 0 && end === content.length
    ? content
    : content.slice(start, end)
}

function parseOpeningTag(
  input: string,
  attrStart: number,
  parseAttributes: boolean,
): ParsedOpeningTag | null {
  const len = input.length
  let i = attrStart
  let language: string | undefined
  let filename: string | undefined
  let startLineRaw: string | undefined
  let endLineRaw: string | undefined

  while (i < len) {
    while (i < len && isAsciiWhitespace(input.charCodeAt(i))) {
      i++
    }
    if (i >= len) {
      return null
    }

    const ch = input.charCodeAt(i)
    if (ch === 62 /* '>' */) {
      return {
        tagEnd: i + 1,
        selfClosing: false,
        attributes: {
          language,
          filename,
          startLine: startLineRaw ? parseInt(startLineRaw, 10) : undefined,
          endLine: endLineRaw ? parseInt(endLineRaw, 10) : undefined,
        },
      }
    }

    if (ch === 47 /* '/' */) {
      if (i + 1 < len && input.charCodeAt(i + 1) === 62 /* '>' */) {
        return {
          tagEnd: i + 2,
          selfClosing: true,
          attributes: {
            language,
            filename,
            startLine: startLineRaw ? parseInt(startLineRaw, 10) : undefined,
            endLine: endLineRaw ? parseInt(endLineRaw, 10) : undefined,
          },
        }
      }
      i++
      continue
    }

    const nameStart = i
    while (i < len) {
      const c = input.charCodeAt(i)
      if (
        isAsciiWhitespace(c) ||
        c === 61 /* '=' */ ||
        c === 62 /* '>' */ ||
        c === 47 /* '/' */
      ) {
        break
      }
      i++
    }

    if (i === nameStart) {
      // Malformed character such as a stray '=' without an attribute name
      i++
      continue
    }

    const rawName = parseAttributes
      ? input.slice(nameStart, i).toLowerCase()
      : ''

    while (i < len && isAsciiWhitespace(input.charCodeAt(i))) {
      i++
    }

    if (i < len && input.charCodeAt(i) === 61 /* '=' */) {
      i++
      while (i < len && isAsciiWhitespace(input.charCodeAt(i))) {
        i++
      }
      if (i >= len) {
        return null
      }

      let value: string
      const quote = input.charCodeAt(i)
      if (quote === 34 /* '"' */ || quote === 39 /* "'" */) {
        i++
        const closeQuote = input.indexOf(quote === 34 ? '"' : "'", i)
        if (closeQuote === -1) {
          return null
        }
        value = parseAttributes ? input.slice(i, closeQuote) : ''
        i = closeQuote + 1
      } else {
        const valueStart = i
        while (i < len) {
          const c = input.charCodeAt(i)
          if (isAsciiWhitespace(c) || c === 62 /* '>' */) {
            break
          }
          i++
        }
        value = parseAttributes ? input.slice(valueStart, i) : ''
      }

      if (parseAttributes) {
        if (rawName === 'language' && language === undefined) {
          language = value
        } else if (rawName === 'filename' && filename === undefined) {
          filename = value
        } else if (rawName === 'startline' && startLineRaw === undefined) {
          startLineRaw = value
        } else if (rawName === 'endline' && endLineRaw === undefined) {
          endLineRaw = value
        }
      }
    }
  }

  return null
}

function findClosingTag(
  input: string,
  lowerTagName: string,
  fromIndex: number,
): { start: number; end: number } | null {
  const len = input.length
  const nameLen = lowerTagName.length
  let pos = fromIndex

  while (pos < len) {
    const closeStart = input.indexOf('</', pos)
    if (closeStart === -1) {
      return null
    }
    const nameStart = closeStart + 2
    if (
      nameStart + nameLen <= len &&
      matchesTagName(input, nameStart, lowerTagName)
    ) {
      let i = nameStart + nameLen
      while (i < len && isAsciiWhitespace(input.charCodeAt(i))) {
        i++
      }
      if (i < len && input.charCodeAt(i) === 62 /* '>' */) {
        return { start: closeStart, end: i + 1 }
      }
    }
    pos = closeStart + 2
  }

  return null
}

/**
 * A block with a line range quotes a file instead of proposing content.
 */
export function isReferenceBlock(block: ParsedTagContent): block is Extract<
  ParsedTagContent,
  { type: 'smtcmp_block' }
> & {
  filename: string
  startLine: number
  endLine: number
} {
  return (
    block.type === 'smtcmp_block' &&
    !!block.startLine &&
    !!block.endLine &&
    !!block.filename
  )
}

/**
 * Parses text containing <smtcmp_block> and <think> tags into structured content
 */
export function parseTagContents(input: string): ParsedTagContent[] {
  if (input.length === 0) {
    return []
  }

  if (!CUSTOM_TAG_HINT_REGEX.test(input)) {
    return [{ type: 'string', content: trimSingleNewlines(input) }]
  }

  const parsedResult: ParsedTagContent[] = []
  const len = input.length
  let lastEndOffset = 0
  let pos = 0

  while (pos < len) {
    const tagStart = input.indexOf('<', pos)
    if (tagStart === -1) {
      break
    }

    const nameStart = tagStart + 1
    let tagType: 'smtcmp_block' | 'think' | null = null
    let attrStart = 0

    if (
      nameStart + SMTCMP_BLOCK_TAG.length < len &&
      matchesTagName(input, nameStart, SMTCMP_BLOCK_TAG) &&
      isTagNameBoundary(input.charCodeAt(nameStart + SMTCMP_BLOCK_TAG.length))
    ) {
      tagType = 'smtcmp_block'
      attrStart = nameStart + SMTCMP_BLOCK_TAG.length
    } else if (
      nameStart + THINK_TAG.length < len &&
      matchesTagName(input, nameStart, THINK_TAG) &&
      isTagNameBoundary(input.charCodeAt(nameStart + THINK_TAG.length))
    ) {
      tagType = 'think'
      attrStart = nameStart + THINK_TAG.length
    }

    if (!tagType) {
      pos = tagStart + 1
      continue
    }

    const openingTag = parseOpeningTag(
      input,
      attrStart,
      tagType === 'smtcmp_block',
    )
    if (!openingTag) {
      pos = tagStart + 1
      continue
    }

    if (tagStart > lastEndOffset) {
      parsedResult.push({
        type: 'string',
        content: trimSingleNewlines(input.slice(lastEndOffset, tagStart)),
      })
    }

    const contentStart = openingTag.tagEnd
    let contentEnd: number
    let nextPos: number

    if (openingTag.selfClosing) {
      contentEnd = contentStart
      nextPos = contentStart
    } else {
      const closingTag = findClosingTag(input, tagType, contentStart)
      if (closingTag) {
        contentEnd = closingTag.start
        nextPos = closingTag.end
      } else {
        contentEnd = len
        nextPos = len
      }
    }

    if (tagType === 'smtcmp_block') {
      parsedResult.push({
        type: 'smtcmp_block',
        content:
          contentEnd > contentStart
            ? trimSingleNewlines(input.slice(contentStart, contentEnd))
            : '',
        language: openingTag.attributes.language,
        filename: openingTag.attributes.filename,
        startLine: openingTag.attributes.startLine,
        endLine: openingTag.attributes.endLine,
      })
    } else if (contentEnd > contentStart) {
      parsedResult.push({
        type: 'think',
        content: trimSingleNewlines(input.slice(contentStart, contentEnd)),
      })
    }

    lastEndOffset = nextPos
    pos = nextPos
  }

  if (lastEndOffset < len) {
    parsedResult.push({
      type: 'string',
      content: trimSingleNewlines(input.slice(lastEndOffset)),
    })
  }

  return parsedResult
}
