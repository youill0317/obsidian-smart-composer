import { App, TFile } from 'obsidian'

import { MentionableFile } from '../../types/mentionable'
import { compileGlobPatterns, matchesAnyGlob } from '../glob-utils'
import { getOpenFiles } from '../obsidian'

export const MAX_BATCH_CONTEXT_FILES = 20

export type BatchContextSource = 'open-tabs' | 'linked-notes' | 'backlinks'

export type ResolveBatchContextOptions = {
  sourceFile?: TFile | null
  excludePatterns?: readonly string[]
  maxFiles?: number
}

export type BatchContextResolution = {
  source: BatchContextSource
  files: TFile[]
  mentionables: MentionableFile[]
  totalEligibleCount: number
  truncatedCount: number
}

export function isMarkdownTFile(file: unknown): file is TFile {
  return (
    file instanceof TFile &&
    typeof file.extension === 'string' &&
    file.extension.toLowerCase() === 'md'
  )
}

export function getActiveMarkdownFile(app: App): TFile | null {
  const activeFile = app.workspace?.getActiveFile?.()
  return isMarkdownTFile(activeFile) ? activeFile : null
}

function insertIntoTopFiles(
  topFiles: TFile[],
  file: TFile,
  maxFiles: number,
): void {
  if (maxFiles <= 0) return

  if (
    topFiles.length === maxFiles &&
    file.path.localeCompare(topFiles[maxFiles - 1].path) >= 0
  ) {
    return
  }

  let low = 0
  let high = topFiles.length
  while (low < high) {
    const mid = (low + high) >>> 1
    if (file.path.localeCompare(topFiles[mid].path) < 0) {
      high = mid
    } else {
      low = mid + 1
    }
  }

  topFiles.splice(low, 0, file)
  if (topFiles.length > maxFiles) {
    topFiles.pop()
  }
}

function visitEligibleFiles(
  app: App,
  source: BatchContextSource,
  sourceFile: TFile | null,
  excludeMatchers: ReturnType<typeof compileGlobPatterns>,
  onEligibleFile: (file: TFile) => boolean,
): void {
  switch (source) {
    case 'open-tabs': {
      const seenPaths = new Set<string>()
      for (const file of getOpenFiles(app)) {
        if (!isMarkdownTFile(file)) continue
        if (seenPaths.has(file.path)) continue
        if (
          excludeMatchers.length > 0 &&
          matchesAnyGlob(file.path, excludeMatchers)
        ) {
          continue
        }
        seenPaths.add(file.path)
        if (onEligibleFile(file) === false) return
      }
      return
    }

    case 'linked-notes': {
      if (!sourceFile) return
      const resolvedLinks = app.metadataCache?.resolvedLinks
      if (!resolvedLinks) return

      const outgoing = resolvedLinks[sourceFile.path]
      if (!outgoing) return

      for (const targetPath in outgoing) {
        if (!Object.prototype.hasOwnProperty.call(outgoing, targetPath)) {
          continue
        }
        if (outgoing[targetPath] <= 0 || targetPath === sourceFile.path) {
          continue
        }
        if (
          excludeMatchers.length > 0 &&
          matchesAnyGlob(targetPath, excludeMatchers)
        ) {
          continue
        }
        const targetFile = app.vault.getFileByPath(targetPath)
        if (!isMarkdownTFile(targetFile)) continue
        if (onEligibleFile(targetFile) === false) return
      }
      return
    }

    case 'backlinks': {
      if (!sourceFile) return
      const resolvedLinks = app.metadataCache?.resolvedLinks
      if (!resolvedLinks) return

      for (const referencingPath in resolvedLinks) {
        if (
          !Object.prototype.hasOwnProperty.call(resolvedLinks, referencingPath)
        ) {
          continue
        }
        if (referencingPath === sourceFile.path) continue
        const targets = resolvedLinks[referencingPath]
        if (
          !targets ||
          !Object.prototype.hasOwnProperty.call(targets, sourceFile.path) ||
          targets[sourceFile.path] <= 0
        ) {
          continue
        }
        if (
          excludeMatchers.length > 0 &&
          matchesAnyGlob(referencingPath, excludeMatchers)
        ) {
          continue
        }
        const referencingFile = app.vault.getFileByPath(referencingPath)
        if (!isMarkdownTFile(referencingFile)) continue
        if (onEligibleFile(referencingFile) === false) return
      }
      return
    }
  }
}

export function hasEligibleBatchContext(
  app: App,
  source: BatchContextSource,
  options: Omit<ResolveBatchContextOptions, 'maxFiles'> = {},
): boolean {
  const sourceFile =
    options.sourceFile !== undefined
      ? options.sourceFile
      : getActiveMarkdownFile(app)
  const excludePatterns = options.excludePatterns ?? []
  const excludeMatchers =
    excludePatterns.length > 0 ? compileGlobPatterns([...excludePatterns]) : []

  let found = false
  visitEligibleFiles(app, source, sourceFile, excludeMatchers, () => {
    found = true
    return false
  })
  return found
}

export function resolveBatchContext(
  app: App,
  source: BatchContextSource,
  options: ResolveBatchContextOptions = {},
): BatchContextResolution {
  const sourceFile =
    options.sourceFile !== undefined
      ? options.sourceFile
      : getActiveMarkdownFile(app)
  const excludePatterns = options.excludePatterns ?? []
  const maxFiles = options.maxFiles ?? MAX_BATCH_CONTEXT_FILES
  const excludeMatchers =
    excludePatterns.length > 0 ? compileGlobPatterns([...excludePatterns]) : []

  const files: TFile[] = []
  let totalEligibleCount = 0

  visitEligibleFiles(app, source, sourceFile, excludeMatchers, (file) => {
    totalEligibleCount += 1
    insertIntoTopFiles(files, file, maxFiles)
    return true
  })

  const truncatedCount = Math.max(0, totalEligibleCount - files.length)
  const mentionables: MentionableFile[] = files.map((file) => ({
    type: 'file',
    file,
  }))

  return {
    source,
    files,
    mentionables,
    totalEligibleCount,
    truncatedCount,
  }
}

const SOURCE_LABELS: Record<
  BatchContextSource,
  { empty: string; plural: string }
> = {
  'open-tabs': {
    empty: 'open Markdown tabs',
    plural: 'open tabs',
  },
  'linked-notes': {
    empty: 'linked notes',
    plural: 'linked notes',
  },
  backlinks: {
    empty: 'backlinks',
    plural: 'backlinks',
  },
}

export function getBatchContextNoticeMessage(
  result: BatchContextResolution,
): string | null {
  const labels = SOURCE_LABELS[result.source]
  if (result.files.length === 0) {
    return `No eligible ${labels.empty} to add to chat.`
  }
  if (result.truncatedCount > 0) {
    return `Added ${result.files.length} ${labels.plural} to chat (${result.truncatedCount} skipped due to the ${MAX_BATCH_CONTEXT_FILES}-note limit).`
  }
  return null
}
