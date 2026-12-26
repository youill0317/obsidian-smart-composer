import { App, HeadingCache, TFile } from 'obsidian'

import { readTFileContent } from '../obsidian'

export type HeadingSliceResult =
  | {
      found: true
      content: string
      startLine: number
      endLine: number
    }
  | {
      found: false
      notice: string
    }

type NormalizedHeading = {
  heading: string
  level: number
  line: number // 0-indexed
}

const ATX_HEADING_REGEX = /^(#{1,6})\s+(.+?)\s*#*\s*$/
const FENCE_REGEX = /^\s*(`{3,}|~{3,})/

function parseAtxHeadings(lines: string[]): NormalizedHeading[] {
  const headings: NormalizedHeading[] = []
  let activeFenceChar: string | null = null
  let activeFenceLength = 0

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]
    const fenceMatch = FENCE_REGEX.exec(line)
    if (fenceMatch) {
      const fence = fenceMatch[1]
      const fenceChar = fence[0]
      if (!activeFenceChar) {
        activeFenceChar = fenceChar
        activeFenceLength = fence.length
      } else if (
        fenceChar === activeFenceChar &&
        fence.length >= activeFenceLength
      ) {
        activeFenceChar = null
        activeFenceLength = 0
      }
      continue
    }

    if (activeFenceChar) {
      continue
    }

    const match = ATX_HEADING_REGEX.exec(line)
    if (match) {
      headings.push({
        heading: match[2].trim(),
        level: match[1].length,
        line: i,
      })
    }
  }

  return headings
}

function normalizeCacheHeadings(headings: HeadingCache[]): NormalizedHeading[] {
  return headings
    .filter(
      (h) =>
        typeof h.heading === 'string' &&
        typeof h.level === 'number' &&
        typeof h.position?.start?.line === 'number',
    )
    .map((h) => ({
      heading: h.heading,
      level: h.level,
      line: h.position.start.line,
    }))
}

function findMatchingHeadingIndex(
  headings: NormalizedHeading[],
  targetHeading: string,
  level?: number,
  startLine?: number,
): number {
  const pickClosest = (indices: number[]): number => {
    if (indices.length === 0) return -1
    if (indices.length === 1 || startLine === undefined) return indices[0]
    const targetZeroLine = startLine - 1
    let bestIdx = indices[0]
    let bestDist = Math.abs(headings[bestIdx].line - targetZeroLine)
    for (let i = 1; i < indices.length; i += 1) {
      const candidateIdx = indices[i]
      const dist = Math.abs(headings[candidateIdx].line - targetZeroLine)
      if (dist < bestDist) {
        bestDist = dist
        bestIdx = candidateIdx
      }
    }
    return bestIdx
  }

  // 1. Exact heading text and exact line number
  if (startLine !== undefined) {
    const exactLineIdx = headings.findIndex(
      (h) => h.heading === targetHeading && h.line === startLine - 1,
    )
    if (exactLineIdx !== -1) {
      return exactLineIdx
    }
  }

  // 2. Exact heading text and matching level (handles moved headings)
  if (level !== undefined) {
    const exactLevelMatches: number[] = []
    for (let i = 0; i < headings.length; i += 1) {
      if (
        headings[i].heading === targetHeading &&
        headings[i].level === level
      ) {
        exactLevelMatches.push(i)
      }
    }
    if (exactLevelMatches.length > 0) {
      return pickClosest(exactLevelMatches)
    }
  }

  // 3. Exact heading text at any level
  const exactTextMatches: number[] = []
  for (let i = 0; i < headings.length; i += 1) {
    if (headings[i].heading === targetHeading) {
      exactTextMatches.push(i)
    }
  }
  if (exactTextMatches.length > 0) {
    return pickClosest(exactTextMatches)
  }

  // 4. Case-insensitive trimmed match
  const normalizedTarget = targetHeading.trim().toLowerCase()
  const caseInsensitiveMatches: number[] = []
  for (let i = 0; i < headings.length; i += 1) {
    if (headings[i].heading.trim().toLowerCase() === normalizedTarget) {
      caseInsensitiveMatches.push(i)
    }
  }
  return pickClosest(caseInsensitiveMatches)
}

export function sliceHeadingFromLines(
  lines: string[],
  headings: NormalizedHeading[],
  targetHeading: string,
  level?: number,
  startLine?: number,
): HeadingSliceResult | null {
  const matchedIdx = findMatchingHeadingIndex(
    headings,
    targetHeading,
    level,
    startLine,
  )
  if (matchedIdx === -1) {
    return null
  }

  const matched = headings[matchedIdx]
  if (matched.line < 0 || matched.line >= lines.length) {
    return null
  }

  let endLineIdx = lines.length
  for (let i = matchedIdx + 1; i < headings.length; i += 1) {
    if (headings[i].level <= matched.level) {
      endLineIdx = Math.min(headings[i].line, lines.length)
      break
    }
  }

  const content = lines.slice(matched.line, endLineIdx).join('\n').trimEnd()
  return {
    found: true,
    content,
    startLine: matched.line + 1,
    endLine: Math.max(matched.line + 1, endLineIdx),
  }
}

export async function extractHeadingSection(
  app: App,
  file: TFile,
  heading: string,
  level?: number,
  startLine?: number,
): Promise<HeadingSliceResult> {
  const rawContent = await readTFileContent(file, app)
  const lines = rawContent.split(/\r?\n/)

  const cachedHeadings = app.metadataCache?.getFileCache?.(file)?.headings
  if (cachedHeadings && cachedHeadings.length > 0) {
    const normalized = normalizeCacheHeadings(cachedHeadings)
    const fromCache = sliceHeadingFromLines(
      lines,
      normalized,
      heading,
      level,
      startLine,
    )
    if (fromCache) {
      return fromCache
    }
  }

  // Fallback to scanning ATX headings in file content (e.g. unsaved edits or cold cache)
  const scannedHeadings = parseAtxHeadings(lines)
  const fromContent = sliceHeadingFromLines(
    lines,
    scannedHeadings,
    heading,
    level,
    startLine,
  )
  if (fromContent) {
    return fromContent
  }

  return {
    found: false,
    notice: `[Heading "#${heading}" was not found in ${file.path}]`,
  }
}
