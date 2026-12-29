import { App, TFile } from 'obsidian'

import { isSupportedApplyTargetFile } from '../../utils/chat/apply'
import { DiffBlock } from '../../utils/chat/diff'
import { readTFileContent } from '../../utils/obsidian'

export type ExternalFileStatus = 'clean' | 'modified' | 'deleted'

export type GuardedWriteResult =
  | { status: 'locked' }
  | { status: 'deleted' }
  | { status: 'conflict' }
  | { status: 'saved' }
  | { status: 'error'; error: unknown }

export const assembleDiffContent = (diff: DiffBlock[]): string => {
  return diff
    .map((diffBlock) => {
      if (diffBlock.type === 'modified') {
        return diffBlock.modifiedValue
      }
      return diffBlock.value
    })
    .filter((value): value is string => value !== undefined)
    .join('\n')
}

export const checkExternalFileStatus = async ({
  app,
  file,
  originalContent,
}: {
  app: App
  file: TFile
  originalContent: string
}): Promise<ExternalFileStatus> => {
  const existing = app.vault.getAbstractFileByPath(file.path)
  if (!(existing instanceof TFile)) {
    return 'deleted'
  }
  const currentContent = await readTFileContent(existing, app)
  return currentContent !== originalContent ? 'modified' : 'clean'
}

export const executeGuardedApplyWrite = async ({
  app,
  file,
  originalContent,
  newContent,
  forceOverwrite = false,
  lockRef,
}: {
  app: App
  file: TFile
  originalContent: string
  newContent: string
  forceOverwrite?: boolean
  lockRef: { current: boolean }
}): Promise<GuardedWriteResult> => {
  if (lockRef.current) {
    return { status: 'locked' }
  }

  lockRef.current = true
  try {
    const existing = app.vault.getAbstractFileByPath(file.path)
    if (!(existing instanceof TFile)) {
      return { status: 'deleted' }
    }

    if (!isSupportedApplyTargetFile(existing)) {
      return {
        status: 'error',
        error: new Error(
          `Cannot apply changes to "${existing.path}". Apply is only supported for markdown (.md) files.`,
        ),
      }
    }

    if (!forceOverwrite) {
      const currentContent = await readTFileContent(existing, app)
      if (currentContent !== originalContent) {
        return { status: 'conflict' }
      }
    }

    await app.vault.modify(existing, newContent)
    return { status: 'saved' }
  } catch (error) {
    return { status: 'error', error }
  } finally {
    lockRef.current = false
  }
}
