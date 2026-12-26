// Code blocks that plugins run as JavaScript when the note is opened.
const EXECUTABLE_FENCE_PATTERN =
  /^((?:[ \t]*(?:>|(?:[-*+]|\d+[.)])(?=[ \t])(?:[ \t]+\[[ xX]\](?=[ \t]))?))*[ \t]*(?:`{3,}|~{3,})[ \t]*)(dataviewjs|js-engine)(?![\w-])/gim

const EXECUTABLE_LANGUAGE_PATTERN = /^(dataviewjs|js-engine)(?![\w-])/i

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

export function sanitizeExecutableFenceLanguage(language?: string): string {
  const trimmed = language?.trim() ?? ''
  return trimmed.replace(EXECUTABLE_LANGUAGE_PATTERN, 'js')
}

/**
 * Turns code blocks and inline expressions that plugins would execute
 * (DataviewJS, JS Engine) into non-executable Markdown, so untrusted text
 * never runs as code.
 */
export function neutralizeExecutableCodeBlocks(markdown: string): string {
  return neutralizeInlineDataviewJs(
    markdown.replace(EXECUTABLE_FENCE_PATTERN, '$1js'),
  )
}
