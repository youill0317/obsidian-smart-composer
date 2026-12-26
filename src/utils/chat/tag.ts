import { App, TFile, getAllTags } from 'obsidian'

export type VaultTagWithCount = {
  tag: string
  noteCount: number
}

export function normalizeTag(rawTag: string): string {
  const trimmed = rawTag.trim().replace(/\/+$/, '')
  if (!trimmed) return '#'
  return trimmed.startsWith('#') ? trimmed : `#${trimmed}`
}

export function matchesTag(candidateTag: string, targetTag: string): boolean {
  const candidate = normalizeTag(candidateTag).toLowerCase()
  const target = normalizeTag(targetTag).toLowerCase()
  if (target === '#') return false
  return candidate === target || candidate.startsWith(`${target}/`)
}

function getTagWithAncestors(tag: string): string[] {
  const normalized = normalizeTag(tag)
  if (normalized === '#') return []
  const body = normalized.slice(1)
  const segments = body.split('/').filter(Boolean)
  const result: string[] = []
  let current = ''
  for (const segment of segments) {
    current = current ? `${current}/${segment}` : `#${segment}`
    result.push(current)
  }
  return result
}

function getFileTags(app: App, file: TFile): string[] {
  const cache = app.metadataCache?.getFileCache?.(file)
  if (!cache) return []
  return getAllTags(cache) ?? []
}

export function getVaultTagsWithCounts(app: App): VaultTagWithCount[] {
  if (!app.metadataCache?.getFileCache) {
    return []
  }

  const tagCounts = new Map<string, { displayTag: string; count: number }>()

  for (const file of app.vault.getMarkdownFiles()) {
    const rawTags = getFileTags(app, file)
    if (rawTags.length === 0) continue

    const matchedKeysForFile = new Set<string>()
    for (const rawTag of rawTags) {
      for (const candidate of getTagWithAncestors(rawTag)) {
        const key = candidate.toLowerCase()
        if (matchedKeysForFile.has(key)) continue
        matchedKeysForFile.add(key)

        const existing = tagCounts.get(key)
        if (existing) {
          existing.count += 1
        } else {
          tagCounts.set(key, { displayTag: candidate, count: 1 })
        }
      }
    }
  }

  return Array.from(tagCounts.values())
    .map(({ displayTag, count }) => ({
      tag: displayTag,
      noteCount: count,
    }))
    .sort((a, b) => a.tag.localeCompare(b.tag))
}

export function resolveFilesForTags(app: App, tags: string[]): TFile[] {
  if (tags.length === 0 || !app.metadataCache?.getFileCache) {
    return []
  }

  const normalizedTargets = Array.from(
    new Set(
      tags
        .map((tag) => normalizeTag(tag).toLowerCase())
        .filter((tag) => tag.length > 1),
    ),
  )
  if (normalizedTargets.length === 0) {
    return []
  }

  const matchedFiles: TFile[] = []
  const seenPaths = new Set<string>()

  for (const file of app.vault.getMarkdownFiles()) {
    if (seenPaths.has(file.path)) continue
    const rawTags = getFileTags(app, file)
    if (rawTags.length === 0) continue

    const isMatch = rawTags.some((candidate) =>
      normalizedTargets.some((target) => matchesTag(candidate, target)),
    )
    if (isMatch) {
      seenPaths.add(file.path)
      matchedFiles.push(file)
    }
  }

  return matchedFiles
}
