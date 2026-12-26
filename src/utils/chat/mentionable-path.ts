import { Mentionable } from '../../types/mentionable'

import { getMentionableKey, serializeMentionable } from './mentionable'

/**
 * Returns the vault-relative parent folder path for a file or folder path,
 * or an empty string for items located at the vault root.
 */
export function getParentFolderPath(filePath: string): string {
  const normalized = filePath.replace(/^\/+|\/+$/g, '')
  const lastSlash = normalized.lastIndexOf('/')
  if (lastSlash <= 0) {
    return ''
  }
  return normalized.slice(0, lastSlash)
}

/**
 * Returns the full vault path for vault-backed mentionables so callers can
 * expose it in native hover tooltips.
 */
export function getMentionableFullPath(
  mentionable: Mentionable,
): string | undefined {
  switch (mentionable.type) {
    case 'file':
    case 'block':
      return mentionable.file.path
    case 'heading':
      return `${mentionable.file.path}#${mentionable.heading}`
    case 'current-file':
      return mentionable.file?.path
    case 'folder':
      return mentionable.folder.path
    case 'vault':
    case 'url':
    case 'image':
      return undefined
  }
}

type PathMentionableInfo = {
  key: string
  displayName: string
  fullPath: string
  parentSegments: string[]
}

function getPathMentionableInfo(
  mentionable: Mentionable,
): PathMentionableInfo | null {
  let displayName: string
  let fullPath: string

  switch (mentionable.type) {
    case 'file':
    case 'block':
    case 'heading':
      displayName = mentionable.file.name
      fullPath = mentionable.file.path
      break
    case 'current-file':
      if (!mentionable.file) {
        return null
      }
      displayName = mentionable.file.name
      fullPath = mentionable.file.path
      break
    case 'folder':
      displayName = mentionable.folder.name
      fullPath = mentionable.folder.path
      break
    case 'vault':
    case 'url':
    case 'image':
      return null
  }

  const parentPath = getParentFolderPath(fullPath)
  const parentSegments = parentPath ? parentPath.split('/') : []

  return {
    key: getMentionableKey(serializeMentionable(mentionable)),
    displayName,
    fullPath,
    parentSegments,
  }
}

/**
 * Computes the shortest unique trailing parent folder prefix (e.g. `alpha/`
 * or `projects/alpha/`) for mentionables that share a display name with at
 * least one other mentionable pointing to a different vault path.
 *
 * Non-colliding mentionables and vault-root items are omitted from the map.
 */
export function getMentionableDisambiguators(
  mentionables: Mentionable[],
): Map<string, string> {
  const result = new Map<string, string>()
  const groupsByName = new Map<string, PathMentionableInfo[]>()

  for (const mentionable of mentionables) {
    const info = getPathMentionableInfo(mentionable)
    if (!info) continue

    const group = groupsByName.get(info.displayName)
    if (group) {
      group.push(info)
    } else {
      groupsByName.set(info.displayName, [info])
    }
  }

  for (const group of groupsByName.values()) {
    const uniquePathSegments = new Map<string, string[]>()
    for (const item of group) {
      if (!uniquePathSegments.has(item.fullPath)) {
        uniquePathSegments.set(item.fullPath, item.parentSegments)
      }
    }

    if (uniquePathSegments.size < 2) {
      continue
    }

    const distinctEntries = Array.from(uniquePathSegments.entries())
    const prefixByFullPath = new Map<string, string>()

    for (const [fullPath, segments] of distinctEntries) {
      if (segments.length === 0) {
        // Vault-root items never show a stray slash or empty folder label.
        continue
      }

      let chosenPrefix = `${segments.join('/')}/`

      for (let depth = 1; depth <= segments.length; depth += 1) {
        const candidate = segments.slice(-depth).join('/')
        const collidesWithOther = distinctEntries.some(
          ([otherFullPath, otherSegments]) =>
            otherFullPath !== fullPath &&
            otherSegments.length >= depth &&
            otherSegments.slice(-depth).join('/') === candidate,
        )

        if (!collidesWithOther) {
          chosenPrefix = `${candidate}/`
          break
        }
      }

      prefixByFullPath.set(fullPath, chosenPrefix)
    }

    for (const item of group) {
      const prefix = prefixByFullPath.get(item.fullPath)
      if (prefix) {
        result.set(item.key, prefix)
      }
    }
  }

  return result
}
