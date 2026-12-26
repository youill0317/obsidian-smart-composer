import { App, Editor, MarkdownView, TFile, TFolder, Vault } from 'obsidian'

import { PLUGIN_ID } from '../constants'
import { MentionableBlockData } from '../types/mentionable'

// Includes edits in an open editor that are not saved yet.
export async function readTFileContent(file: TFile, app: App): Promise<string> {
  for (const { view } of app.workspace.getLeavesOfType('markdown')) {
    if (view instanceof MarkdownView && view.file?.path === file.path) {
      return view.getViewData()
    }
  }
  return await app.vault.cachedRead(file)
}

export async function readMultipleTFiles(
  files: TFile[],
  app: App,
): Promise<string[]> {
  // Read files in parallel
  const readPromises = files.map((file) => readTFileContent(file, app))
  return await Promise.all(readPromises)
}

export function getNestedFiles(folder: TFolder, vault: Vault): TFile[] {
  const files: TFile[] = []
  for (const child of folder.children) {
    if (child instanceof TFile) {
      files.push(child)
    } else if (child instanceof TFolder) {
      files.push(...getNestedFiles(child, vault))
    }
  }
  return files
}

export async function getMentionableBlockData(
  editor: Editor,
  view: MarkdownView,
): Promise<MentionableBlockData | null> {
  const file = view.file
  if (!file) return null

  const selection = editor.getSelection()
  if (!selection) return null

  const startLine = editor.getCursor('from').line
  const endLine = editor.getCursor('to').line
  const selectionContent = editor
    .getValue()
    .split('\n')
    .slice(startLine, endLine + 1)
    .join('\n')

  return {
    content: selectionContent,
    file,
    startLine: startLine + 1, // +1 because startLine is 0-indexed
    endLine: endLine + 1, // +1 because startLine is 0-indexed
  }
}

export function getOpenFiles(app: App): TFile[] {
  try {
    const leaves = [
      ...app.workspace.getLeavesOfType('markdown'),
      ...app.workspace.getLeavesOfType('canvas'),
    ]

    const seen = new Set<string>()
    const files: TFile[] = []
    for (const leaf of leaves) {
      const file = (leaf.view as { file?: TFile | null } | undefined)?.file
      if (file && !seen.has(file.path)) {
        seen.add(file.path)
        files.push(file)
      }
    }
    return files
  } catch (e) {
    return []
  }
}

const PATH_SEPARATOR_CODE = 47 // '/'

export function calculatePathDistanceFromSegments(
  basePathSegments: string[],
  targetPath: string,
): number | null {
  if (basePathSegments.length === 0) {
    return null
  }

  const topLevel = basePathSegments[0]
  const topLevelLen = topLevel.length

  // Check if target is in a different top-level folder without splitting targetPath
  if (targetPath.length < topLevelLen) {
    return null
  }
  if (targetPath.length === topLevelLen) {
    if (targetPath !== topLevel) {
      return null
    }
  } else if (
    targetPath.charCodeAt(topLevelLen) !== PATH_SEPARATOR_CODE ||
    !targetPath.startsWith(topLevel)
  ) {
    return null
  }

  const path2 = targetPath.split('/')

  let i = 1
  // Find the common ancestor (index 0 already matched)
  while (
    i < basePathSegments.length &&
    i < path2.length &&
    basePathSegments[i] === path2[i]
  ) {
    i++
  }

  // Calculate distance from common ancestor to each path
  return basePathSegments.length - i + (path2.length - i)
}

export function openMarkdownFile(
  app: App,
  filePath: string,
  startLine?: number,
) {
  const file = app.vault.getFileByPath(filePath)
  if (!file) return

  const isCanvas =
    file.extension?.toLowerCase() === 'canvas' ||
    file.path.toLowerCase().endsWith('.canvas')
  const existingLeaf = isCanvas
    ? app.workspace
        .getLeavesOfType('canvas')
        .find(
          (leaf) =>
            (leaf.view as { file?: TFile | null } | undefined)?.file?.path ===
            file.path,
        )
    : app.workspace
        .getLeavesOfType('markdown')
        .find(
          (leaf) =>
            leaf.view instanceof MarkdownView &&
            leaf.view.file?.path === file.path,
        )

  if (existingLeaf) {
    app.workspace.setActiveLeaf(existingLeaf, { focus: true })

    if (startLine && existingLeaf.view instanceof MarkdownView) {
      existingLeaf.view.setEphemeralState({ line: startLine - 1 }) // -1 because line is 0-indexed
    }
  } else {
    const leaf = app.workspace.getLeaf('tab')
    leaf.openFile(file, {
      eState: startLine ? { line: startLine - 1 } : undefined, // -1 because line is 0-indexed
    })
  }
}

export type TextInsertion = {
  offset: number
  text: string
}

/**
 * Resolves where and what to insert into LF content, so the text stands on
 * lines of its own.
 */
export function resolveTextInsertion(
  content: string,
  { offset, text }: TextInsertion,
): TextInsertion {
  const start = Math.min(offset, content.length)
  let formatted = text.replace(/\r\n/g, '\n')
  if (start > 0 && content[start - 1] !== '\n') {
    formatted = `\n${formatted}`
  }
  if (start < content.length && content[start] !== '\n') {
    formatted = `${formatted}\n`
  }
  return { offset: start, text: formatted }
}

/**
 * Applies an insertion using an LF-based editor offset to raw file content,
 * preserving CRLF line breaks.
 */
export function insertTextIntoFileContent(
  content: string,
  insertion: TextInsertion,
): string {
  const crlf = content.includes('\r\n')
  const lfContent = crlf ? content.replace(/\r\n/g, '\n') : content
  const { offset, text } = resolveTextInsertion(lfContent, insertion)
  const next = `${lfContent.slice(0, offset)}${text}${lfContent.slice(offset)}`
  return crlf ? next.replace(/\n/g, '\r\n') : next
}

type ObsidianSettingManager = {
  open: () => void
  openTabById: (id: string) => void
}

type AppWithSetting = App & {
  setting?: ObsidianSettingManager
}

export function openPluginSettings(
  app: App,
  pluginId: string = PLUGIN_ID,
): void {
  const setting = (app as AppWithSetting).setting
  if (!setting) return
  setting.open()
  setting.openTabById(pluginId)
}
