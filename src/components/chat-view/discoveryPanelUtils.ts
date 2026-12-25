import { SearchScope } from '../../database/modules/vector/VectorStore'

export type DiscoveryPanelMode = 'related' | 'lookup'

export type DiscoveryPanelState = {
  isExpanded: boolean
  mode: DiscoveryPanelMode
}

export const DISCOVERY_PANEL_STORAGE_KEY = 'smtcmp-chat-discovery-panel-state'

export const DEFAULT_DISCOVERY_PANEL_STATE: DiscoveryPanelState = {
  isExpanded: false,
  mode: 'related',
}

export function loadDiscoveryPanelState(
  storage?: Pick<Storage, 'getItem'> | null,
): DiscoveryPanelState {
  try {
    const targetStorage =
      storage !== undefined
        ? storage
        : typeof window !== 'undefined'
          ? window.localStorage
          : null
    const raw = targetStorage?.getItem(DISCOVERY_PANEL_STORAGE_KEY)
    if (!raw) {
      return { ...DEFAULT_DISCOVERY_PANEL_STATE }
    }
    const parsed = JSON.parse(raw) as Partial<DiscoveryPanelState>
    return {
      isExpanded:
        typeof parsed.isExpanded === 'boolean'
          ? parsed.isExpanded
          : DEFAULT_DISCOVERY_PANEL_STATE.isExpanded,
      mode:
        parsed.mode === 'related' || parsed.mode === 'lookup'
          ? parsed.mode
          : DEFAULT_DISCOVERY_PANEL_STATE.mode,
    }
  } catch {
    return { ...DEFAULT_DISCOVERY_PANEL_STATE }
  }
}

export function saveDiscoveryPanelState(
  state: DiscoveryPanelState,
  storage?: Pick<Storage, 'setItem'> | null,
): void {
  try {
    const targetStorage =
      storage !== undefined
        ? storage
        : typeof window !== 'undefined'
          ? window.localStorage
          : null
    targetStorage?.setItem(DISCOVERY_PANEL_STORAGE_KEY, JSON.stringify(state))
  } catch {
    // Ignore storage errors (e.g., private mode or quota limits)
  }
}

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
