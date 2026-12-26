import { App, TAbstractFile, TFile, TFolder, normalizePath } from 'obsidian'

import { isPdf } from '../../core/ocr/ocrConverter'
import {
  MentionableFile,
  MentionableFolder,
  MentionablePdf,
} from '../../types/mentionable'

import { getMentionableKey, serializeMentionable } from './mentionable'

export type VaultDropMentionable =
  | MentionableFile
  | MentionableFolder
  | MentionablePdf

type ObsidianDraggable = {
  type?: unknown
  file?: unknown
  folder?: unknown
  files?: unknown
}

type ObsidianDragManager = {
  draggable?: ObsidianDraggable | null
}

type ObsidianAppWithDragManager = App & {
  dragManager?: ObsidianDragManager | null
}

type DragDataTransferLike = Pick<DataTransfer, 'getData'> & {
  types?: ArrayLike<string>
}

const WIKILINK_LINE_REGEX = /^!?\[\[([^\]]+)\]\]$/

function toVaultMentionable(item: unknown): VaultDropMentionable | null {
  if (item instanceof TFile) {
    if (isPdf(item)) {
      return {
        type: 'pdf',
        file: item,
      }
    }
    return {
      type: 'file',
      file: item,
    }
  }
  if (item instanceof TFolder) {
    return {
      type: 'folder',
      folder: item,
    }
  }
  return null
}

function deduplicateMentionables(
  mentionables: VaultDropMentionable[],
): VaultDropMentionable[] {
  const seen = new Set<string>()
  const result: VaultDropMentionable[] = []
  for (const mentionable of mentionables) {
    const key = getMentionableKey(serializeMentionable(mentionable))
    if (seen.has(key)) continue
    seen.add(key)
    result.push(mentionable)
  }
  return result
}

function getDraggable(app: App): ObsidianDraggable | null {
  const dragManager = (app as ObsidianAppWithDragManager).dragManager
  if (!dragManager || typeof dragManager !== 'object') {
    return null
  }
  const draggable = dragManager.draggable
  if (!draggable || typeof draggable !== 'object') {
    return null
  }
  return draggable
}

function getMentionablesFromDragManager(app: App): VaultDropMentionable[] {
  const draggable = getDraggable(app)
  if (!draggable) return []

  const items: VaultDropMentionable[] = []

  if (Array.isArray(draggable.files)) {
    for (const entry of draggable.files) {
      const mentionable = toVaultMentionable(entry)
      if (mentionable) {
        items.push(mentionable)
      }
    }
  }

  const singleFile = toVaultMentionable(draggable.file)
  if (singleFile) {
    items.push(singleFile)
  }

  const singleFolder = toVaultMentionable(draggable.folder)
  if (singleFolder) {
    items.push(singleFolder)
  }

  return deduplicateMentionables(items)
}

function parseObsidianOpenUri(rawLine: string, app: App): string | null {
  let url: URL
  try {
    url = new URL(rawLine)
  } catch {
    return null
  }

  if (url.protocol !== 'obsidian:') {
    return null
  }

  const action = url.hostname || url.pathname.replace(/^\/+/, '')
  if (action !== 'open') {
    return null
  }

  const vaultParam = url.searchParams.get('vault')
  if (vaultParam !== null && vaultParam !== app.vault.getName()) {
    return null
  }

  const fileParam = url.searchParams.get('file')
  if (!fileParam) {
    return null
  }

  return fileParam
}

function parseWikilinkLine(rawLine: string): string | null {
  const match = WIKILINK_LINE_REGEX.exec(rawLine)
  if (!match) return null

  const inner = match[1]
  const withoutAlias = inner.split('|')[0]
  const target = withoutAlias.split('#')[0].trim()
  return target.length > 0 ? target : null
}

function extractCandidatePathsFromText(
  text: string,
  app: App,
  isUriList: boolean,
): string[] {
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !(isUriList && line.startsWith('#')))

  if (lines.length === 0) return []

  const paths: string[] = []
  for (const line of lines) {
    if (line.startsWith('obsidian://')) {
      const parsed = parseObsidianOpenUri(line, app)
      if (parsed) {
        paths.push(parsed)
      }
      continue
    }

    const wikilinkTarget = parseWikilinkLine(line)
    if (wikilinkTarget) {
      paths.push(wikilinkTarget)
      continue
    }

    // If any non-empty line is plain prose rather than an Obsidian URI or wikilink,
    // treat the entire payload as a plain-text drop.
    return []
  }

  return paths
}

function resolvePathToVaultMentionable(
  rawPath: string,
  app: App,
): VaultDropMentionable | null {
  const cleaned = rawPath.trim().replace(/^\/+/, '')
  if (!cleaned) return null

  const normalized = normalizePath(cleaned)

  const direct: TAbstractFile | null =
    app.vault.getAbstractFileByPath(normalized)
  const directMentionable = toVaultMentionable(direct)
  if (directMentionable) {
    return directMentionable
  }

  if (!normalized.endsWith('.md')) {
    const withMd = app.vault.getAbstractFileByPath(`${normalized}.md`)
    const mdMentionable = toVaultMentionable(withMd)
    if (mdMentionable) {
      return mdMentionable
    }
  }

  const linked = app.metadataCache.getFirstLinkpathDest(normalized, '')
  return toVaultMentionable(linked)
}

function safeGetData(
  dataTransfer: DragDataTransferLike | null | undefined,
  type: string,
): string {
  if (!dataTransfer || typeof dataTransfer.getData !== 'function') {
    return ''
  }
  try {
    return dataTransfer.getData(type)
  } catch {
    return ''
  }
}

function getDataTransferTypes(
  dataTransfer: DragDataTransferLike | null | undefined,
): string[] {
  if (!dataTransfer?.types) return []
  return Array.from(dataTransfer.types)
}

export function hasDraggableVaultItems(app: App): boolean {
  return getMentionablesFromDragManager(app).length > 0
}

export function isPotentialVaultDrag(
  app: App,
  dataTransfer: DragDataTransferLike | null | undefined,
): boolean {
  if (hasDraggableVaultItems(app)) {
    return true
  }

  const types = getDataTransferTypes(dataTransfer)
  if (types.includes('Files')) {
    return false
  }

  return types.includes('text/uri-list')
}

export function resolveVaultDropMentionables(
  app: App,
  dataTransfer: DragDataTransferLike | null | undefined,
): VaultDropMentionable[] {
  const fromDragManager = getMentionablesFromDragManager(app)
  if (fromDragManager.length > 0) {
    return fromDragManager
  }

  const uriListText = safeGetData(dataTransfer, 'text/uri-list')
  if (uriListText) {
    const uriPaths = extractCandidatePathsFromText(uriListText, app, true)
    const resolvedFromUriList = deduplicateMentionables(
      uriPaths
        .map((path) => resolvePathToVaultMentionable(path, app))
        .filter((item): item is VaultDropMentionable => item !== null),
    )
    if (resolvedFromUriList.length > 0) {
      return resolvedFromUriList
    }
  }

  const plainText = safeGetData(dataTransfer, 'text/plain')
  if (plainText) {
    const plainPaths = extractCandidatePathsFromText(plainText, app, false)
    return deduplicateMentionables(
      plainPaths
        .map((path) => resolvePathToVaultMentionable(path, app))
        .filter((item): item is VaultDropMentionable => item !== null),
    )
  }

  return []
}
