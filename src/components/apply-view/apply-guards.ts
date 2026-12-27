import { App, TFile, TFolder } from 'obsidian'

import { DiffBlock } from '../../utils/chat/diff'
import { readTFileContent } from '../../utils/obsidian'

export type ExternalFileStatus = 'clean' | 'modified' | 'deleted'

export type GuardedWriteResult =
  | { status: 'locked' }
  | { status: 'deleted' }
  | { status: 'conflict' }
  | { status: 'saved' }
  | { status: 'error'; error: unknown }

export function getApplyTargetPath(state: {
  file?: TFile
  targetPath?: string
}): string {
  return state.file?.path ?? state.targetPath ?? ''
}

export function getFileNameFromPath(path: string): string {
  const slashIndex = path.lastIndexOf('/')
  return slashIndex === -1 ? path : path.slice(slashIndex + 1)
}

function isFolderLike(item: unknown): boolean {
  if (!item) return false
  if (typeof TFolder === 'function') {
    return item instanceof TFolder
  }
  return !(item instanceof TFile)
}

async function ensureParentFolder(app: App, filePath: string): Promise<void> {
  const lastSlash = filePath.lastIndexOf('/')
  if (lastSlash === -1) return
  const parentDir = filePath.slice(0, lastSlash)
  let current = ''
  for (const segment of parentDir.split('/').filter(Boolean)) {
    current = current ? `${current}/${segment}` : segment
    const existing = app.vault.getAbstractFileByPath(current)
    if (isFolderLike(existing)) continue
    if (existing) {
      throw new Error(`${current} already exists as a file.`)
    }
    try {
      await app.vault.createFolder(current)
    } catch (error) {
      if (!isFolderLike(app.vault.getAbstractFileByPath(current))) {
        throw error
      }
    }
  }
}

export const assembleDiffContent = (diff: DiffBlock[]): string => {
  return diff
    .map((diffBlock) => {
      if (diffBlock.type === 'modified') {
        return diffBlock.modifiedValue
      }
      return diffBlock.value
    })
    .join('\n')
}

export const checkExternalFileStatus = async ({
  app,
  file,
  targetPath,
  originalContent,
}: {
  app: App
  file?: TFile | null
  targetPath?: string
  originalContent: string
}): Promise<ExternalFileStatus> => {
  const path = file?.path ?? targetPath
  if (!path) {
    return 'deleted'
  }
  const existing = app.vault.getAbstractFileByPath(path)
  if (!file) {
    if (!existing) {
      return 'clean'
    }
    if (existing instanceof TFile) {
      return 'modified'
    }
    return 'clean'
  }
  if (!(existing instanceof TFile)) {
    return 'deleted'
  }
  const currentContent = await readTFileContent(existing, app)
  return currentContent !== originalContent ? 'modified' : 'clean'
}

export const executeGuardedApplyWrite = async ({
  app,
  file,
  targetPath,
  originalContent,
  newContent,
  forceOverwrite = false,
  lockRef,
  onFileSaved,
}: {
  app: App
  file?: TFile | null
  targetPath?: string
  originalContent: string
  newContent: string
  forceOverwrite?: boolean
  lockRef: { current: boolean }
  onFileSaved?: (savedFile: TFile) => void
}): Promise<GuardedWriteResult> => {
  if (lockRef.current) {
    return { status: 'locked' }
  }

  lockRef.current = true
  try {
    const path = file?.path ?? targetPath
    if (!path) {
      return { status: 'deleted' }
    }

    const existing = app.vault.getAbstractFileByPath(path)

    if (!file) {
      if (existing) {
        if (existing instanceof TFile) {
          if (!forceOverwrite) {
            return { status: 'conflict' }
          }
          await app.vault.modify(existing, newContent)
          onFileSaved?.(existing)
          return { status: 'saved' }
        }
        return {
          status: 'error',
          error: new Error(`${path} already exists as a folder.`),
        }
      }

      await ensureParentFolder(app, path)
      const created = await app.vault.create(path, newContent)
      onFileSaved?.(created)
      return { status: 'saved' }
    }

    if (!(existing instanceof TFile)) {
      return { status: 'deleted' }
    }

    if (!forceOverwrite) {
      const currentContent = await readTFileContent(existing, app)
      if (currentContent !== originalContent) {
        return { status: 'conflict' }
      }
    }

    await app.vault.modify(existing, newContent)
    onFileSaved?.(existing)
    return { status: 'saved' }
  } catch (error) {
    return { status: 'error', error }
  } finally {
    lockRef.current = false
  }
}
