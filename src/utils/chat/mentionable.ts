import { App, TAbstractFile, TFile, TFolder } from 'obsidian'

import {
  Mentionable,
  MentionableFile,
  MentionableFolder,
  SerializedMentionable,
} from '../../types/mentionable'

export const serializeMentionable = (
  mentionable: Mentionable,
): SerializedMentionable => {
  switch (mentionable.type) {
    case 'file':
      return mentionable.pinnedFromCurrentFile
        ? {
            type: 'file',
            file: mentionable.file.path,
            pinnedFromCurrentFile: true,
          }
        : {
            type: 'file',
            file: mentionable.file.path,
          }
    case 'folder':
      return {
        type: 'folder',
        folder: mentionable.folder.path,
      }
    case 'vault':
      return {
        type: 'vault',
      }
    case 'current-file':
      return {
        type: 'current-file',
        file: mentionable.file?.path ?? null,
      }
    case 'block':
      return {
        type: 'block',
        content: mentionable.content,
        file: mentionable.file.path,
        startLine: mentionable.startLine,
        endLine: mentionable.endLine,
      }
    case 'url':
      return {
        type: 'url',
        url: mentionable.url,
      }
    case 'image':
      return {
        type: 'image',
        name: mentionable.name,
        mimeType: mentionable.mimeType,
        data: mentionable.data,
      }
  }
}

export const deserializeMentionable = (
  mentionable: SerializedMentionable,
  app: App,
): Mentionable | null => {
  try {
    switch (mentionable.type) {
      case 'file': {
        const file = app.vault.getFileByPath(mentionable.file)
        if (!file) {
          return null
        }
        return mentionable.pinnedFromCurrentFile
          ? {
              type: 'file',
              file: file,
              pinnedFromCurrentFile: true,
            }
          : {
              type: 'file',
              file: file,
            }
      }
      case 'folder': {
        const folder = app.vault.getFolderByPath(mentionable.folder)
        if (!folder) {
          return null
        }
        return {
          type: 'folder',
          folder: folder,
        }
      }
      case 'vault':
        return {
          type: 'vault',
        }
      case 'current-file': {
        if (!mentionable.file) {
          return {
            type: 'current-file',
            file: null,
          }
        }
        const file = app.vault.getFileByPath(mentionable.file)
        return {
          type: 'current-file',
          file: file,
        }
      }
      case 'block': {
        const file = app.vault.getFileByPath(mentionable.file)
        if (!file) {
          return null
        }
        return {
          type: 'block',
          content: mentionable.content,
          file: file,
          startLine: mentionable.startLine,
          endLine: mentionable.endLine,
        }
      }
      case 'url': {
        return {
          type: 'url',
          url: mentionable.url,
        }
      }
      case 'image': {
        return {
          type: 'image',
          name: mentionable.name,
          mimeType: mentionable.mimeType,
          data: mentionable.data,
        }
      }
    }
  } catch (e) {
    console.error('Error deserializing mentionable', e)
    return null
  }
}

export function getMentionableKey(mentionable: SerializedMentionable): string {
  switch (mentionable.type) {
    case 'file':
      return `file:${mentionable.file}`
    case 'folder':
      return `folder:${mentionable.folder}`
    case 'vault':
      return 'vault'
    case 'current-file':
      return `current-file:${mentionable.file ?? 'current'}`
    case 'block':
      return `block:${mentionable.file}:${mentionable.startLine}:${mentionable.endLine}:${mentionable.content}`
    case 'url':
      return `url:${mentionable.url}`
    case 'image':
      return `image:${mentionable.name}:${mentionable.data.length}:${mentionable.data.slice(-32)}`
  }
}

export function getMentionableName(mentionable: Mentionable): string {
  switch (mentionable.type) {
    case 'file':
      return mentionable.file.name
    case 'folder':
      return mentionable.folder.name
    case 'vault':
      return 'Vault'
    case 'current-file':
      return mentionable.file?.name ?? 'Current File'
    case 'block':
      return `${mentionable.file.name} (${mentionable.startLine}:${mentionable.endLine})`
    case 'url':
      return mentionable.url
    case 'image':
      return mentionable.name
  }
}

export function filterContextMenuMentionables(
  files: readonly TAbstractFile[],
): (MentionableFile | MentionableFolder)[] {
  const seenKeys = new Set<string>()
  const mentionables: (MentionableFile | MentionableFolder)[] = []

  for (const item of files) {
    let mentionable: MentionableFile | MentionableFolder | null = null
    if (item instanceof TFile) {
      if (item.extension.toLowerCase() === 'md') {
        mentionable = {
          type: 'file',
          file: item,
        }
      }
    } else if (item instanceof TFolder) {
      mentionable = {
        type: 'folder',
        folder: item,
      }
    }

    if (!mentionable) continue
    const key = getMentionableKey(serializeMentionable(mentionable))
    if (seenKeys.has(key)) continue
    seenKeys.add(key)
    mentionables.push(mentionable)
  }

  return mentionables
}

export function mergeUniqueMentionables(
  existing: readonly Mentionable[],
  additions: readonly Mentionable[],
): Mentionable[] {
  if (additions.length === 0) {
    return [...existing]
  }

  const seenKeys = new Set(
    existing.map((mentionable) =>
      getMentionableKey(serializeMentionable(mentionable)),
    ),
  )
  const newItems: Mentionable[] = []

  for (const mentionable of additions) {
    const key = getMentionableKey(serializeMentionable(mentionable))
    if (seenKeys.has(key)) continue
    seenKeys.add(key)
    newItems.push(mentionable)
  }

  if (newItems.length === 0) {
    return [...existing]
  }

  return [...existing, ...newItems]
}
