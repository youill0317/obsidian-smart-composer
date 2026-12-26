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

function countNewLines(text: string, start?: number, end?: number): number {
  const textSection = text.slice(start, end)
  return (textSection.match(/\n/g) ?? []).length
}

function splitOnSeparator(
  text: string,
  separator: string,
  keepSeparator: boolean,
): string[] {
  let splits: string[]
  if (separator) {
    if (keepSeparator) {
      const regexEscapedSeparator = separator.replace(
        /[/\-\\^$*+?.()|[\]{}]/g,
        '\\$&',
      )
      splits = text.split(new RegExp(`(?=${regexEscapedSeparator})`))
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
    let total = 0

    for (const d of splits) {
      const len = d.length
      if (total + len + currentDoc.length * separator.length > this.chunkSize) {
        if (currentDoc.length > 0) {
          const doc = joinDocs(currentDoc, separator)
          if (doc !== null) {
            docs.push(doc)
          }
          while (
            total > this.chunkOverlap ||
            (total + len + currentDoc.length * separator.length >
              this.chunkSize &&
              total > 0)
          ) {
            const removed = currentDoc.shift()
            if (removed !== undefined) {
              total -= removed.length
            }
          }
        }
      }
      currentDoc.push(d)
      total += len
    }

    const doc = joinDocs(currentDoc, separator)
    if (doc !== null) {
      docs.push(doc)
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
