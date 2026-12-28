const MARKDOWN_SEPARATORS = [
  '\n## ',
  '\n### ',
  '\n#### ',
  '\n##### ',
  '\n###### ',
  '```\n\n',
  '\n\n***\n\n',
  '\n\n---\n\n',
  '\n\n___\n\n',
  '\n\n',
  '\n',
  ' ',
  '',
]

export type MarkdownTextSplitterOptions = {
  chunkSize?: number
  chunkOverlap?: number
  keepSeparator?: boolean
}

export type MarkdownChunk = {
  content: string
  startLine: number
  endLine: number
}

function compileLookaheadSeparator(separator: string): RegExp {
  const regexEscapedSeparator = separator.replace(
    /[/\-\\^$*+?.()|[\]{}]/g,
    '\\$&',
  )
  return new RegExp(`(?=${regexEscapedSeparator})`)
}

const KEEP_SEPARATOR_REGEXES = new Map<string, RegExp>(
  MARKDOWN_SEPARATORS.filter((s) => s !== '').map((s) => [
    s,
    compileLookaheadSeparator(s),
  ]),
)

function countNewLines(text: string, start?: number, end?: number): number {
  const len = text.length
  const from =
    start === undefined
      ? 0
      : start < 0
        ? Math.max(len + start, 0)
        : Math.min(start, len)
  const to =
    end === undefined
      ? len
      : end < 0
        ? Math.max(len + end, 0)
        : Math.min(end, len)

  if (from >= to) {
    return 0
  }

  let count = 0
  let pos = text.indexOf('\n', from)
  while (pos !== -1 && pos < to) {
    count += 1
    pos = text.indexOf('\n', pos + 1)
  }
  return count
}

function splitOnSeparator(
  text: string,
  separator: string,
  keepSeparator: boolean,
): string[] {
  let splits: string[]
  if (separator) {
    if (keepSeparator) {
      const regex =
        KEEP_SEPARATOR_REGEXES.get(separator) ??
        compileLookaheadSeparator(separator)
      splits = text.split(regex)
    } else {
      splits = text.split(separator)
    }
  } else {
    splits = text.split('')
  }
  return splits.filter((s) => s !== '')
}

function joinDocs(docs: string[], separator: string): string | null {
  const text = docs.join(separator).trim()
  return text === '' ? null : text
}

export class MarkdownTextSplitter {
  readonly chunkSize: number
  readonly chunkOverlap: number
  readonly keepSeparator: boolean

  constructor(options?: MarkdownTextSplitterOptions) {
    this.chunkSize = options?.chunkSize ?? 1000
    this.chunkOverlap = options?.chunkOverlap ?? 200
    this.keepSeparator = options?.keepSeparator ?? true

    if (this.chunkOverlap >= this.chunkSize) {
      throw new Error('Cannot have chunkOverlap >= chunkSize')
    }
  }

  splitText(text: string): string[] {
    return this.splitRecursive(text, MARKDOWN_SEPARATORS)
  }

  splitWithLines(text: string): MarkdownChunk[] {
    const chunks: MarkdownChunk[] = []
    let lineCounterIndex = 1
    let prevChunk: string | null = null
    let indexPrevChunk = -1

    for (const chunk of this.splitText(text)) {
      const indexChunk = text.indexOf(chunk, indexPrevChunk + 1)

      if (prevChunk === null) {
        const newLinesBeforeFirstChunk = countNewLines(text, 0, indexChunk)
        lineCounterIndex += newLinesBeforeFirstChunk
      } else {
        const indexEndPrevChunk = indexPrevChunk + prevChunk.length
        if (indexEndPrevChunk < indexChunk) {
          const numberOfIntermediateNewLines = countNewLines(
            text,
            indexEndPrevChunk,
            indexChunk,
          )
          lineCounterIndex += numberOfIntermediateNewLines
        } else if (indexEndPrevChunk > indexChunk) {
          const numberOfIntermediateNewLines = countNewLines(
            text,
            indexChunk,
            indexEndPrevChunk,
          )
          lineCounterIndex -= numberOfIntermediateNewLines
        }
      }

      const newLinesCount = countNewLines(chunk)
      chunks.push({
        content: chunk,
        startLine: lineCounterIndex,
        endLine: lineCounterIndex + newLinesCount,
      })

      lineCounterIndex += newLinesCount
      prevChunk = chunk
      indexPrevChunk = indexChunk
    }

    return chunks
  }

  private mergeSplits(splits: string[], separator: string): string[] {
    const docs: string[] = []
    const currentDoc: string[] = []
    let headIdx = 0
    let total = 0

    for (const d of splits) {
      const len = d.length
      const activeCount = currentDoc.length - headIdx
      if (total + len + activeCount * separator.length > this.chunkSize) {
        if (activeCount > 0) {
          const doc = joinDocs(
            headIdx === 0 ? currentDoc : currentDoc.slice(headIdx),
            separator,
          )
          if (doc !== null) {
            docs.push(doc)
          }
          while (
            headIdx < currentDoc.length &&
            (total > this.chunkOverlap ||
              (total + len + (currentDoc.length - headIdx) * separator.length >
                this.chunkSize &&
                total > 0))
          ) {
            total -= currentDoc[headIdx].length
            headIdx += 1
          }
          if (headIdx === currentDoc.length) {
            currentDoc.length = 0
            headIdx = 0
          } else if (headIdx >= 1024 && headIdx * 2 >= currentDoc.length) {
            currentDoc.splice(0, headIdx)
            headIdx = 0
          }
        }
      }
      currentDoc.push(d)
      total += len
    }

    if (headIdx < currentDoc.length) {
      const doc = joinDocs(
        headIdx === 0 ? currentDoc : currentDoc.slice(headIdx),
        separator,
      )
      if (doc !== null) {
        docs.push(doc)
      }
    }

    return docs
  }

  private splitRecursive(text: string, separators: string[]): string[] {
    const finalChunks: string[] = []
    let separator = separators[separators.length - 1]
    let newSeparators: string[] | undefined

    for (let i = 0; i < separators.length; i += 1) {
      const s = separators[i]
      if (s === '') {
        separator = s
        break
      }
      if (text.includes(s)) {
        separator = s
        newSeparators = separators.slice(i + 1)
        break
      }
    }

    const splits = splitOnSeparator(text, separator, this.keepSeparator)
    let goodSplits: string[] = []
    const joinSeparator = this.keepSeparator ? '' : separator

    for (const s of splits) {
      if (s.length < this.chunkSize) {
        goodSplits.push(s)
      } else {
        if (goodSplits.length > 0) {
          finalChunks.push(...this.mergeSplits(goodSplits, joinSeparator))
          goodSplits = []
        }
        if (!newSeparators) {
          finalChunks.push(s)
        } else {
          finalChunks.push(...this.splitRecursive(s, newSeparators))
        }
      }
    }

    if (goodSplits.length > 0) {
      finalChunks.push(...this.mergeSplits(goodSplits, joinSeparator))
    }

    return finalChunks
  }
}
