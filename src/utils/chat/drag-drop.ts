import { App, TAbstractFile, TFile, TFolder, normalizePath } from 'obsidian'

import { MentionableFile, MentionableFolder } from '../../types/mentionable'
import { getVaultImageMimeType } from '../llm/image'
import { isMarkdownFile } from '../obsidian'

export type VaultDropMentionable = MentionableFile | MentionableFolder

export type VaultDropResolution = {
  mentionables: VaultDropMentionable[]
  imageFiles: TFile[]
  unsupportedFiles: TFile[]
}

type VaultDropItem = TFile | TFolder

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

function toVaultItem(item: unknown): VaultDropItem | null {
  if (item instanceof TFile || item instanceof TFolder) {
    return item
  }
  return null
}

function deduplicateVaultItems(items: VaultDropItem[]): VaultDropItem[] {
  const seen = new Set<string>()
  const result: VaultDropItem[] = []
  for (const item of items) {
    const key =
      item instanceof TFolder ? `folder:${item.path}` : `file:${item.path}`
    if (seen.has(key)) continue
    seen.add(key)
    result.push(item)
  }
  return result
}

function classifyVaultItems(items: VaultDropItem[]): VaultDropResolution {
  const mentionables: VaultDropMentionable[] = []
  const imageFiles: TFile[] = []
  const unsupportedFiles: TFile[] = []

  for (const item of deduplicateVaultItems(items)) {
    if (item instanceof TFolder) {
      mentionables.push({
        type: 'folder',
        folder: item,
      })
      continue
    }

    if (isMarkdownFile(item)) {
      mentionables.push({
        type: 'file',
        file: item,
      })
    } else if (getVaultImageMimeType(item.extension) !== null) {
      imageFiles.push(item)
    } else {
      unsupportedFiles.push(item)
    }
  }

  return { mentionables, imageFiles, unsupportedFiles }
}

function hasAnyResolvedItems(resolution: VaultDropResolution): boolean {
  return (
    resolution.mentionables.length > 0 ||
    resolution.imageFiles.length > 0 ||
    resolution.unsupportedFiles.length > 0
  )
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

function getVaultItemsFromDragManager(app: App): VaultDropItem[] {
  const draggable = getDraggable(app)
  if (!draggable) return []

  const items: VaultDropItem[] = []

  if (Array.isArray(draggable.files)) {
    for (const entry of draggable.files) {
      const item = toVaultItem(entry)
      if (item) {
        items.push(item)
      }
    }
  }

  const singleFile = toVaultItem(draggable.file)
  if (singleFile) {
    items.push(singleFile)
  }

  const singleFolder = toVaultItem(draggable.folder)
  if (singleFolder) {
    items.push(singleFolder)
  }

  return deduplicateVaultItems(items)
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

function resolvePathToVaultItem(
  rawPath: string,
  app: App,
): VaultDropItem | null {
  const cleaned = rawPath.trim().replace(/^\/+/, '')
  if (!cleaned) return null

  const normalized = normalizePath(cleaned)

  const direct: TAbstractFile | null =
    app.vault.getAbstractFileByPath(normalized)
  const directItem = toVaultItem(direct)
  if (directItem) {
    return directItem
  }

  if (!normalized.endsWith('.md')) {
    const withMd = app.vault.getAbstractFileByPath(`${normalized}.md`)
    const mdItem = toVaultItem(withMd)
    if (mdItem) {
      return mdItem
    }
  }

  const linked = app.metadataCache.getFirstLinkpathDest(normalized, '')
  return toVaultItem(linked)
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
  return getVaultItemsFromDragManager(app).length > 0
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

export function resolveVaultDrop(
  app: App,
  dataTransfer: DragDataTransferLike | null | undefined,
): VaultDropResolution {
  const fromDragManager = getVaultItemsFromDragManager(app)
  if (fromDragManager.length > 0) {
    return classifyVaultItems(fromDragManager)
  }

  const uriListText = safeGetData(dataTransfer, 'text/uri-list')
  if (uriListText) {
    const uriPaths = extractCandidatePathsFromText(uriListText, app, true)
    const resolvedFromUriList = classifyVaultItems(
      uriPaths
        .map((path) => resolvePathToVaultItem(path, app))
        .filter((item): item is VaultDropItem => item !== null),
    )
    if (hasAnyResolvedItems(resolvedFromUriList)) {
      return resolvedFromUriList
    }
  }

  const plainText = safeGetData(dataTransfer, 'text/plain')
  if (plainText) {
    const plainPaths = extractCandidatePathsFromText(plainText, app, false)
    return classifyVaultItems(
      plainPaths
        .map((path) => resolvePathToVaultItem(path, app))
        .filter((item): item is VaultDropItem => item !== null),
    )
  }

  return {
    mentionables: [],
    imageFiles: [],
    unsupportedFiles: [],
  }
}

export function resolveVaultDropMentionables(
  app: App,
  dataTransfer: DragDataTransferLike | null | undefined,
): VaultDropMentionable[] {
  return resolveVaultDrop(app, dataTransfer).mentionables
}
