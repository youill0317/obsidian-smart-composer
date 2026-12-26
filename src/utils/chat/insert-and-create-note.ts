import {
  App,
  MarkdownView,
  Notice,
  TFile,
  WorkspaceLeaf,
  normalizePath,
} from 'obsidian'

import { AssistantToolMessageGroup } from '../../types/chat'

import {
  ensureVaultFolderExists,
  formatAssistantContentToMarkdown,
  resolveUniqueMarkdownPath,
} from './export-markdown'

const DEFAULT_NOTE_TITLE = 'Untitled note'

export const NO_ACTIVE_MARKDOWN_VIEW_NOTICE =
  'No active Markdown note found. Open a Markdown note in Editing view to insert at cursor.'

export const READING_VIEW_NOTICE =
  'The active note is in Reading view. Switch to Editing view to insert at cursor.'

export async function formatMessageGroupToMarkdown(
  messages: AssistantToolMessageGroup,
  app: App,
): Promise<string> {
  const formattedParts = await Promise.all(
    messages.map(async (message) => {
      if (message.role !== 'assistant' || message.content === '') {
        return null
      }
      return await formatAssistantContentToMarkdown(message.content, {
        app,
        includeThinking: false,
      })
    }),
  )
  return formattedParts.filter(Boolean).join('\n\n')
}

export function resolveTargetMarkdownView(
  app: App,
  lastActiveLeaf: WorkspaceLeaf | null,
): { view: MarkdownView } | { error: string } {
  let targetView: MarkdownView | null =
    app.workspace.getActiveViewOfType?.(MarkdownView) ?? null

  if (
    !targetView &&
    lastActiveLeaf &&
    lastActiveLeaf.view instanceof MarkdownView
  ) {
    const markdownLeaves = app.workspace.getLeavesOfType?.('markdown')
    const isStillOpen =
      !markdownLeaves || markdownLeaves.includes(lastActiveLeaf)
    if (isStillOpen) {
      targetView = lastActiveLeaf.view
    }
  }

  if (!targetView) {
    return { error: NO_ACTIVE_MARKDOWN_VIEW_NOTICE }
  }

  if (targetView.getMode?.() === 'preview' || !targetView.editor) {
    return { error: READING_VIEW_NOTICE }
  }

  return { view: targetView }
}

export function insertTextAtCursor(
  app: App,
  text: string,
  lastActiveLeaf: WorkspaceLeaf | null,
): boolean {
  if (!text.trim()) {
    new Notice('Nothing to insert')
    return false
  }

  const resolved = resolveTargetMarkdownView(app, lastActiveLeaf)
  if ('error' in resolved) {
    new Notice(resolved.error)
    return false
  }

  resolved.view.editor.replaceSelection(text)
  return true
}

export function extractTitleFromMarkdown(content: string): string | null {
  const lines = content.split(/\r?\n/)
  let activeFence: { char: string; length: number } | null = null

  for (const line of lines) {
    const trimmed = line.trim()
    const fenceMatch = trimmed.match(/^(`{3,}|~{3,})/)
    if (fenceMatch) {
      const char = fenceMatch[1][0]
      const length = fenceMatch[1].length
      if (!activeFence) {
        activeFence = { char, length }
      } else if (activeFence.char === char && length >= activeFence.length) {
        activeFence = null
      }
      continue
    }

    if (activeFence) continue

    const headingMatch = trimmed.match(/^#{1,6}\s+(.+?)\s*#*\s*$/)
    const headingText = headingMatch?.[1]?.trim()
    if (headingText) {
      return headingText
    }
  }

  return null
}

function parseTargetFilename(
  filename: string,
): { folder: string; title: string } | null {
  const normalizedSlashes = filename.trim().replace(/\\/g, '/')
  if (!normalizedSlashes) return null

  const normalized = normalizePath(normalizedSlashes).replace(/^\/+|\/+$/g, '')
  const segments = normalized
    .split('/')
    .map((segment) => segment.trim())
    .filter((segment) => segment && segment !== '.' && segment !== '..')

  if (segments.length === 0) return null

  const rawFileName = segments[segments.length - 1]
  const title = rawFileName.replace(/\.md$/i, '').trim()
  if (!title) return null

  const folder = segments.slice(0, -1).join('/')
  return { folder, title }
}

export async function createNoteFromContent(options: {
  app: App
  content: string
  filename?: string
  exportFolder?: string
  conversationTitle?: string
}): Promise<TFile | null> {
  const { app, content, filename, exportFolder, conversationTitle } = options

  if (!content.trim()) {
    new Notice('Nothing to save')
    return null
  }

  try {
    const parsedTarget = filename ? parseTargetFilename(filename) : null
    const folder = parsedTarget ? parsedTarget.folder : (exportFolder ?? '')
    const fallbackTitle = conversationTitle?.trim()
    const title = parsedTarget
      ? parsedTarget.title
      : (extractTitleFromMarkdown(content) ??
        (fallbackTitle ? fallbackTitle : DEFAULT_NOTE_TITLE))

    await ensureVaultFolderExists(app, folder)
    const filePath = await resolveUniqueMarkdownPath(app, folder, title)
    const createdFile = await app.vault.create(filePath, content)

    const leaf = app.workspace.getLeaf('tab')
    await leaf.openFile(createdFile)

    new Notice(`Created note: ${createdFile.path}`)
    return createdFile
  } catch (error) {
    console.error('Failed to create note', error)
    new Notice('Failed to create note')
    return null
  }
}
