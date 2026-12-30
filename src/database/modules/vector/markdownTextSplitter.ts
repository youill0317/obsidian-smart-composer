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

function isAsciiWhitespace(code: number): boolean {
  return code === 0x20 || (code >= 0x09 && code <= 0x0d)
}

function pushTrimmedSpan(
  text: string,
  start: number,
  end: number,
  outStarts: number[],
  outEnds: number[],
): void {
  let s = start
  let e = end

  while (s < e) {
    const code = text.charCodeAt(s)
    if (code <= 0x7f) {
      if (!isAsciiWhitespace(code)) {
        break
      }
      s += 1
    } else if (text[s].trim() === '') {
      s += 1
    } else {
      break
    }
  }

  while (e > s) {
    const code = text.charCodeAt(e - 1)
    if (code <= 0x7f) {
      if (!isAsciiWhitespace(code)) {
        break
      }
      e -= 1
    } else if (text[e - 1].trim() === '') {
      e -= 1
    } else {
      break
    }
  }

  if (s < e) {
    outStarts.push(s)
    outEnds.push(e)
  }
}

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

function splitOnSeparator(text: string, separator: string): string[] {
  const splits = separator ? text.split(separator) : text.split('')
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
    if (!this.keepSeparator) {
      return this.splitRecursive(text, MARKDOWN_SEPARATORS)
    }

    const { starts, ends } = this.splitSpans(text)
    const chunks: string[] = new Array<string>(starts.length)
    for (let i = 0; i < starts.length; i += 1) {
      chunks[i] = text.slice(starts[i], ends[i])
    }
    return chunks
  }

  splitWithLines(text: string): MarkdownChunk[] {
    if (!this.keepSeparator) {
      return this.splitWithLinesFallback(text)
    }

    const { starts, ends } = this.splitSpans(text)
    const chunks: MarkdownChunk[] = new Array<MarkdownChunk>(starts.length)
    let startLine = 1
    let endLine = 1
    let nextNewLineStart = text.indexOf('\n', 0)
    let nextNewLineEnd = nextNewLineStart

    for (let i = 0; i < starts.length; i += 1) {
      const start = starts[i]
      const end = ends[i]

      while (nextNewLineStart !== -1 && nextNewLineStart < start) {
        startLine += 1
        nextNewLineStart = text.indexOf('\n', nextNewLineStart + 1)
      }

      while (nextNewLineEnd !== -1 && nextNewLineEnd < end) {
        endLine += 1
        nextNewLineEnd = text.indexOf('\n', nextNewLineEnd + 1)
      }

      chunks[i] = {
        content: text.slice(start, end),
        startLine,
        endLine,
      }
    }

    return chunks
  }

  private splitSpans(text: string): { starts: number[]; ends: number[] } {
    const starts: number[] = []
    const ends: number[] = []
    if (text.length === 0) {
      return { starts, ends }
    }
    if (this.chunkSize > 1 && text.length <= this.chunkSize) {
      pushTrimmedSpan(text, 0, text.length, starts, ends)
      return { starts, ends }
    }
    const nextMatch = new Array<number>(MARKDOWN_SEPARATORS.length).fill(-2)
    this.splitRecursiveSpans(text, 0, text.length, 0, nextMatch, starts, ends)
    return { starts, ends }
  }

  private findNextSeparator(
    text: string,
    sepIdx: number,
    from: number,
    nextMatch: number[],
  ): number {
    const cached = nextMatch[sepIdx]
    if (cached === -1 || cached >= from) {
      return cached
    }
    const found = text.indexOf(MARKDOWN_SEPARATORS[sepIdx], from)
    nextMatch[sepIdx] = found
    return found
  }

  private splitRecursiveSpans(
    text: string,
    start: number,
    end: number,
    sepIndex: number,
    nextMatch: number[],
    outStarts: number[],
    outEnds: number[],
  ): void {
    if (start >= end) {
      return
    }

    if (this.chunkSize > 1 && end - start <= this.chunkSize) {
      pushTrimmedSpan(text, start, end, outStarts, outEnds)
      return
    }

    let separator = ''
    let chosenSepIdx = -1
    let nextSepIndex = -1
    let firstMatch = -1

    for (let i = sepIndex; i < MARKDOWN_SEPARATORS.length; i += 1) {
      const s = MARKDOWN_SEPARATORS[i]
      if (s === '') {
        separator = ''
        nextSepIndex = -1
        break
      }
      const match = this.findNextSeparator(text, i, start, nextMatch)
      if (match !== -1 && match + s.length <= end) {
        separator = s
        chosenSepIdx = i
        nextSepIndex = i + 1
        firstMatch = match
        break
      }
    }

    if (separator === '') {
      if (this.chunkSize <= 1) {
        for (let i = start; i < end; i += 1) {
          outStarts.push(i)
          outEnds.push(i + 1)
        }
        return
      }

      const step = this.chunkSize - Math.max(0, this.chunkOverlap)
      let pos = start
      while (pos < end) {
        const chunkEnd = Math.min(pos + this.chunkSize, end)
        pushTrimmedSpan(text, pos, chunkEnd, outStarts, outEnds)
        if (chunkEnd === end) {
          break
        }
        pos += step
      }
      return
    }

    const sepLen = separator.length
    const goodBoundaries: number[] = []
    let partStart = start
    let pos =
      firstMatch === start
        ? this.findNextSeparator(text, chosenSepIdx, start + 1, nextMatch)
        : firstMatch

    while (true) {
      const hasNext = pos !== -1 && pos + sepLen <= end
      const partEnd = hasNext ? pos : end

      if (partEnd - partStart < this.chunkSize) {
        if (goodBoundaries.length === 0) {
          goodBoundaries.push(partStart, partEnd)
        } else {
          goodBoundaries.push(partEnd)
        }
      } else {
        if (goodBoundaries.length > 0) {
          this.mergeSplitSpans(text, goodBoundaries, outStarts, outEnds)
          goodBoundaries.length = 0
        }
        this.splitRecursiveSpans(
          text,
          partStart,
          partEnd,
          nextSepIndex,
          nextMatch,
          outStarts,
          outEnds,
        )
      }

      if (!hasNext) {
        break
      }
      partStart = pos
      pos = this.findNextSeparator(text, chosenSepIdx, pos + 1, nextMatch)
    }

    if (goodBoundaries.length > 0) {
      this.mergeSplitSpans(text, goodBoundaries, outStarts, outEnds)
    }
  }

  private mergeSplitSpans(
    text: string,
    boundaries: number[],
    outStarts: number[],
    outEnds: number[],
  ): void {
    const count = boundaries.length - 1
    let headIdx = 0

    for (let i = 0; i < count; i += 1) {
      if (boundaries[i + 1] - boundaries[headIdx] > this.chunkSize) {
        if (headIdx < i) {
          pushTrimmedSpan(
            text,
            boundaries[headIdx],
            boundaries[i],
            outStarts,
            outEnds,
          )
          while (
            headIdx < i &&
            (boundaries[i] - boundaries[headIdx] > this.chunkOverlap ||
              boundaries[i + 1] - boundaries[headIdx] > this.chunkSize)
          ) {
            headIdx += 1
          }
        }
      }
    }

    if (headIdx < count) {
      pushTrimmedSpan(
        text,
        boundaries[headIdx],
        boundaries[count],
        outStarts,
        outEnds,
      )
    }
  }

  private splitWithLinesFallback(text: string): MarkdownChunk[] {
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

    const splits = splitOnSeparator(text, separator)
    let goodSplits: string[] = []

    for (const s of splits) {
      if (s.length < this.chunkSize) {
        goodSplits.push(s)
      } else {
        if (goodSplits.length > 0) {
          finalChunks.push(...this.mergeSplits(goodSplits, separator))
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
      finalChunks.push(...this.mergeSplits(goodSplits, separator))
    }

    return finalChunks
  }
}
