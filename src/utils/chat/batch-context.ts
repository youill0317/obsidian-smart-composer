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

function collectCandidateFiles(
  app: App,
  source: BatchContextSource,
  sourceFile: TFile | null,
): TFile[] {
  switch (source) {
    case 'open-tabs':
      return getOpenFiles(app)

    case 'linked-notes': {
      if (!sourceFile) return []
      const resolvedLinks = app.metadataCache?.resolvedLinks
      if (!resolvedLinks) return []

      const outgoing = resolvedLinks[sourceFile.path]
      if (!outgoing) return []

      const files: TFile[] = []
      for (const [targetPath, count] of Object.entries(outgoing)) {
        if (count <= 0 || targetPath === sourceFile.path) continue
        const targetFile = app.vault.getFileByPath(targetPath)
        if (targetFile) {
          files.push(targetFile)
        }
      }
      return files
    }

    case 'backlinks': {
      if (!sourceFile) return []
      const resolvedLinks = app.metadataCache?.resolvedLinks
      if (!resolvedLinks) return []

      const files: TFile[] = []
      for (const [referencingPath, targets] of Object.entries(resolvedLinks)) {
        if (referencingPath === sourceFile.path || !targets) continue
        if (
          !Object.prototype.hasOwnProperty.call(targets, sourceFile.path) ||
          targets[sourceFile.path] <= 0
        ) {
          continue
        }
        const referencingFile = app.vault.getFileByPath(referencingPath)
        if (referencingFile) {
          files.push(referencingFile)
        }
      }
      return files
    }
  }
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

  const candidates = collectCandidateFiles(app, source, sourceFile)
  const excludeMatchers =
    excludePatterns.length > 0 ? compileGlobPatterns([...excludePatterns]) : []

  const seenPaths = new Set<string>()
  const eligibleFiles: TFile[] = []

  for (const file of candidates) {
    if (!isMarkdownTFile(file)) continue
    if (source !== 'open-tabs' && sourceFile && file.path === sourceFile.path) {
      continue
    }
    if (seenPaths.has(file.path)) continue
    if (
      excludeMatchers.length > 0 &&
      matchesAnyGlob(file.path, excludeMatchers)
    ) {
      continue
    }
    seenPaths.add(file.path)
    eligibleFiles.push(file)
  }

  eligibleFiles.sort((a, b) => a.path.localeCompare(b.path))

  const totalEligibleCount = eligibleFiles.length
  const files = eligibleFiles.slice(0, maxFiles)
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
