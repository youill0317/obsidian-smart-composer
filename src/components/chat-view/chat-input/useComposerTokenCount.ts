import { SerializedEditorState } from 'lexical'
import { App, TFile } from 'obsidian'
import { useEffect, useMemo, useRef, useState } from 'react'

import { Mentionable } from '../../../types/mentionable'
import { tokenCount } from '../../../utils/llm/token'
import { getNestedFiles, readTFileContent } from '../../../utils/obsidian'

import { editorStateToPlainText } from './utils/editor-state-to-plain-text'

export const TOKEN_COUNT_DEBOUNCE_MS = 250
export const APPROXIMATE_CHAR_THRESHOLD = 100_000
const MAX_FILE_CACHE_ENTRIES = 500

export type ExcludedMentionableType = 'vault' | 'url' | 'image'

export type ComposerTokenCountResult = {
  draftTokens: number
  attachedFileTokens: number
  thresholdTokens: number
  exceedsRagThreshold: boolean
  isApproximate: boolean
  excludedMentionables: ExcludedMentionableType[]
}

type FileTokenCacheEntry = {
  mtime: number
  tokens: number
  isApproximate: boolean
}

const fileTokenCache = new Map<string, FileTokenCacheEntry>()

export function clearComposerTokenCountCache(): void {
  fileTokenCache.clear()
}

function estimateTokensByChars(text: string): number {
  return Math.ceil(text.length / 4)
}

function estimateTokensByByteSize(size: number): number {
  return size > 0 ? Math.ceil(size / 4) : 0
}

function getCountableMentionablesKey(mentionables: Mentionable[]): string {
  const parts: string[] = []
  for (const mentionable of mentionables) {
    if (mentionable.type === 'file') {
      parts.push(
        `file:${mentionable.file.path}:${mentionable.file.stat?.mtime ?? ''}:${mentionable.file.stat?.size ?? ''}`,
      )
    } else if (mentionable.type === 'current-file') {
      if (mentionable.file) {
        parts.push(
          `current-file:${mentionable.file.path}:${mentionable.file.stat?.mtime ?? ''}:${mentionable.file.stat?.size ?? ''}`,
        )
      }
    } else if (mentionable.type === 'folder') {
      parts.push(`folder:${mentionable.folder.path}`)
    } else if (mentionable.type === 'block') {
      parts.push(
        `block:${mentionable.file.path}:${mentionable.startLine}:${mentionable.endLine}:${mentionable.content}`,
      )
    }
  }
  return parts.join('\0')
}

function setCachedFileTokens(path: string, entry: FileTokenCacheEntry): void {
  if (fileTokenCache.size >= MAX_FILE_CACHE_ENTRIES) {
    const oldest = fileTokenCache.keys().next()
    if (!oldest.done) {
      fileTokenCache.delete(oldest.value)
    }
  }
  fileTokenCache.set(path, entry)
}

function collectExcludedMentionables(
  mentionables: Mentionable[],
): ExcludedMentionableType[] {
  const seen = new Set<ExcludedMentionableType>()
  for (const mentionable of mentionables) {
    if (
      mentionable.type === 'vault' ||
      mentionable.type === 'url' ||
      mentionable.type === 'image'
    ) {
      seen.add(mentionable.type)
    }
  }
  const ordered: ExcludedMentionableType[] = []
  for (const type of ['vault', 'url', 'image'] as const) {
    if (seen.has(type)) {
      ordered.push(type)
    }
  }
  return ordered
}

function collectMentionableFiles(
  mentionables: Mentionable[],
  app: App,
): TFile[] {
  const filesByPath = new Map<string, TFile>()
  const addFile = (file: TFile | null | undefined) => {
    if (!file) return
    if (!filesByPath.has(file.path)) {
      filesByPath.set(file.path, file)
    }
  }

  for (const mentionable of mentionables) {
    if (mentionable.type === 'file') {
      addFile(mentionable.file)
    } else if (mentionable.type === 'current-file') {
      addFile(mentionable.file)
    } else if (mentionable.type === 'folder') {
      try {
        const nestedFiles = getNestedFiles(mentionable.folder, app.vault)
        for (const file of nestedFiles) {
          addFile(file)
        }
      } catch {
        // Skip unreadable or deleted folders without throwing
      }
    }
  }

  return Array.from(filesByPath.values())
}

function collectMentionableBlocks(mentionables: Mentionable[]): string[] {
  const blocks: string[] = []
  for (const mentionable of mentionables) {
    if (mentionable.type === 'block') {
      blocks.push(mentionable.content)
    }
  }
  return blocks
}

async function countTextTokens(
  text: string,
  remainingExactCharBudget: number,
): Promise<{ tokens: number; isApproximate: boolean; charsConsumed: number }> {
  if (text.length === 0) {
    return { tokens: 0, isApproximate: false, charsConsumed: 0 }
  }
  if (
    text.length > APPROXIMATE_CHAR_THRESHOLD ||
    text.length > remainingExactCharBudget
  ) {
    return {
      tokens: estimateTokensByChars(text),
      isApproximate: true,
      charsConsumed: text.length,
    }
  }
  const tokens = await tokenCount(text)
  return { tokens, isApproximate: false, charsConsumed: text.length }
}

export function useComposerTokenCount({
  app,
  draftContent,
  mentionables,
  thresholdTokens,
}: {
  app: App
  draftContent: SerializedEditorState | null
  mentionables: Mentionable[]
  thresholdTokens: number
}): ComposerTokenCountResult {
  const draftText = useMemo(
    () => (draftContent ? editorStateToPlainText(draftContent) : ''),
    [draftContent],
  )

  const excludedMentionables = useMemo(
    () => collectExcludedMentionables(mentionables),
    [mentionables],
  )

  const countableMentionablesKey = useMemo(
    () => getCountableMentionablesKey(mentionables),
    [mentionables],
  )

  const mentionablesRef = useRef(mentionables)
  mentionablesRef.current = mentionables

  const [draftCount, setDraftCount] = useState<{
    tokens: number
    isApproximate: boolean
  }>({
    tokens: 0,
    isApproximate: false,
  })

  const [attachedCount, setAttachedCount] = useState<{
    tokens: number
    isApproximate: boolean
  }>({
    tokens: 0,
    isApproximate: false,
  })

  const draftRunIdRef = useRef(0)
  const attachedRunIdRef = useRef(0)

  useEffect(() => {
    const runId = ++draftRunIdRef.current
    let cancelled = false

    if (draftText.length === 0) {
      setDraftCount((prev) =>
        prev.tokens === 0 && !prev.isApproximate
          ? prev
          : { tokens: 0, isApproximate: false },
      )
      return () => {
        cancelled = true
      }
    }

    const timer = setTimeout(() => {
      void (async () => {
        const draftResult = await countTextTokens(
          draftText,
          APPROXIMATE_CHAR_THRESHOLD,
        )
        if (cancelled || draftRunIdRef.current !== runId) return

        setDraftCount({
          tokens: draftResult.tokens,
          isApproximate: draftResult.isApproximate,
        })
      })()
    }, TOKEN_COUNT_DEBOUNCE_MS)

    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [draftText])

  useEffect(() => {
    const runId = ++attachedRunIdRef.current
    let cancelled = false

    if (countableMentionablesKey === '') {
      setAttachedCount((prev) =>
        prev.tokens === 0 && !prev.isApproximate
          ? prev
          : { tokens: 0, isApproximate: false },
      )
      return () => {
        cancelled = true
      }
    }

    const timer = setTimeout(() => {
      void (async () => {
        const currentMentionables = mentionablesRef.current
        const files = collectMentionableFiles(currentMentionables, app)
        const blocks = collectMentionableBlocks(currentMentionables)

        if (files.length === 0 && blocks.length === 0) {
          if (cancelled || attachedRunIdRef.current !== runId) return
          setAttachedCount((prev) =>
            prev.tokens === 0 && !prev.isApproximate
              ? prev
              : { tokens: 0, isApproximate: false },
          )
          return
        }

        let remainingExactCharBudget = APPROXIMATE_CHAR_THRESHOLD
        let isApproximate = false
        let attachedFileTokens = 0

        for (const file of files) {
          if (cancelled || attachedRunIdRef.current !== runId) return

          const mtime = file.stat?.mtime
          const cached =
            typeof mtime === 'number' ? fileTokenCache.get(file.path) : null

          if (cached && cached.mtime === mtime) {
            attachedFileTokens += cached.tokens
            if (cached.isApproximate) {
              isApproximate = true
            }
            continue
          }

          const size = file.stat?.size
          const hasValidSize =
            typeof size === 'number' && Number.isFinite(size) && size >= 0

          if (
            remainingExactCharBudget <= 0 ||
            (hasValidSize && size > remainingExactCharBudget)
          ) {
            isApproximate = true
            if (hasValidSize) {
              attachedFileTokens += estimateTokensByByteSize(size)
            }
            remainingExactCharBudget = 0
            continue
          }

          let content: string
          try {
            content = await readTFileContent(file, app)
          } catch {
            // Skip unreadable or deleted files without throwing
            continue
          }

          if (cancelled || attachedRunIdRef.current !== runId) return

          const fileResult = await countTextTokens(
            content,
            remainingExactCharBudget,
          )
          if (cancelled || attachedRunIdRef.current !== runId) return

          remainingExactCharBudget = Math.max(
            0,
            remainingExactCharBudget - fileResult.charsConsumed,
          )
          attachedFileTokens += fileResult.tokens
          if (fileResult.isApproximate) {
            isApproximate = true
          }

          if (
            typeof mtime === 'number' &&
            (!fileResult.isApproximate ||
              content.length > APPROXIMATE_CHAR_THRESHOLD)
          ) {
            setCachedFileTokens(file.path, {
              mtime,
              tokens: fileResult.tokens,
              isApproximate: fileResult.isApproximate,
            })
          }
        }

        for (const blockContent of blocks) {
          if (cancelled || attachedRunIdRef.current !== runId) return

          const blockResult = await countTextTokens(
            blockContent,
            remainingExactCharBudget,
          )
          if (cancelled || attachedRunIdRef.current !== runId) return

          remainingExactCharBudget = Math.max(
            0,
            remainingExactCharBudget - blockResult.charsConsumed,
          )
          attachedFileTokens += blockResult.tokens
          if (blockResult.isApproximate) {
            isApproximate = true
          }
        }

        if (cancelled || attachedRunIdRef.current !== runId) return

        setAttachedCount({
          tokens: attachedFileTokens,
          isApproximate,
        })
      })()
    }, TOKEN_COUNT_DEBOUNCE_MS)

    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [app, countableMentionablesKey])

  return {
    draftTokens: draftCount.tokens,
    attachedFileTokens: attachedCount.tokens,
    thresholdTokens,
    exceedsRagThreshold: attachedCount.tokens > thresholdTokens,
    isApproximate: draftCount.isApproximate || attachedCount.isApproximate,
    excludedMentionables,
  }
}
