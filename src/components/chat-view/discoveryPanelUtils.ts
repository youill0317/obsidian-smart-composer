import { SearchScope } from '../../database/modules/vector/VectorStore'

export function formatSimilarityPercent(similarity: number): string {
  const numeric = Number(similarity)
  if (!Number.isFinite(numeric)) {
    return '0%'
  }
  const clamped = Math.max(0, Math.min(1, numeric))
  return `${Math.round(clamped * 100)}%`
}

export function buildWikiLink(filePath: string): string {
  const withoutExtension = filePath.replace(/\.md$/i, '')
  return `[[${withoutExtension}]]`
}

export function getNoteTitle(filePath: string): string {
  const segments = filePath.split('/')
  const filename = segments[segments.length - 1] ?? filePath
  return filename.replace(/\.md$/i, '')
}

export function getRelativeFolder(filePath: string): string {
  const lastSlash = filePath.lastIndexOf('/')
  if (lastSlash <= 0) {
    return ''
  }
  return filePath.slice(0, lastSlash)
}

export function truncateSnippet(content: string, maxLength = 160): string {
  const normalized = content.replace(/\s+/g, ' ').trim()
  if (normalized.length <= maxLength) {
    return normalized
  }
  return `${normalized.slice(0, Math.max(0, maxLength - 1)).trimEnd()}…`
}

export type ScopeOption = {
  type: 'folder' | 'file'
  path: string
}

export function buildSearchScope(
  scopeOption: ScopeOption | null,
): SearchScope | undefined {
  if (!scopeOption || !scopeOption.path.trim()) {
    return undefined
  }
  if (scopeOption.type === 'folder') {
    return { files: [], folders: [scopeOption.path] }
  }
  return { files: [scopeOption.path], folders: [] }
}
