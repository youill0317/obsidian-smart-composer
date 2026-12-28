import { Platform } from 'obsidian'
import { useEffect, useMemo, useState } from 'react'

import { useApp } from '../../../contexts/app-context'
import {
  Mentionable,
  MentionableImage,
  MentionableUrl,
} from '../../../types/mentionable'
import {
  getMentionableKey,
  serializeMentionable,
} from '../../../utils/chat/mentionable'
import { readTFileContent } from '../../../utils/obsidian'
import { ObsidianMarkdown } from '../ObsidianMarkdown'

// Rendering a huge note can freeze Obsidian; the preview only needs the start.
const MAX_PREVIEW_LENGTH = 20_000

export function MentionableContentPreview({
  displayedMentionableKey,
  mentionables,
  onConvertUrlToPlainText,
  onRemoveMentionable,
}: {
  displayedMentionableKey: string | null
  mentionables: Mentionable[]
  onConvertUrlToPlainText?: (mentionable: MentionableUrl) => void
  onRemoveMentionable?: (mentionable: Mentionable) => void
}) {
  const app = useApp()

  const displayedMentionable: Mentionable | null = useMemo(() => {
    return (
      mentionables.find(
        (m) =>
          getMentionableKey(serializeMentionable(m)) ===
          displayedMentionableKey,
      ) ?? null
    )
  }, [displayedMentionableKey, mentionables])

  const isFilePreviewEnabled =
    !!displayedMentionable &&
    (displayedMentionable.type === 'file' ||
      displayedMentionable.type === 'current-file' ||
      displayedMentionable.type === 'block')

  const mentionablesSignature = useMemo(
    () =>
      mentionables
        .map((m) => getMentionableKey(serializeMentionable(m)))
        .join('\0'),
    [mentionables],
  )

  const previewKey =
    isFilePreviewEnabled && displayedMentionableKey !== null
      ? `${displayedMentionableKey}\0${mentionablesSignature}`
      : null

  const [loadedPreview, setLoadedPreview] = useState<{
    key: string
    content: string | null
  } | null>(null)

  const displayFileContent =
    previewKey !== null && loadedPreview?.key === previewKey
      ? loadedPreview.content
      : null

  useEffect(() => {
    if (!previewKey || !displayedMentionable) {
      setLoadedPreview((prev) => (prev === null ? prev : null))
      return
    }

    setLoadedPreview((prev) =>
      prev === null || prev.key === previewKey ? prev : null,
    )

    let cancelled = false

    const loadPreviewContent = async () => {
      try {
        let nextContent: string | null = null
        if (
          displayedMentionable.type === 'file' ||
          displayedMentionable.type === 'current-file'
        ) {
          if (displayedMentionable.file) {
            const content = await readTFileContent(
              displayedMentionable.file,
              app,
            )
            nextContent = content.slice(0, MAX_PREVIEW_LENGTH)
          }
        } else if (displayedMentionable.type === 'block') {
          const fileContent = await readTFileContent(
            displayedMentionable.file,
            app,
          )
          nextContent = fileContent
            .split('\n')
            .slice(
              displayedMentionable.startLine - 1,
              displayedMentionable.endLine,
            )
            .join('\n')
            .slice(0, MAX_PREVIEW_LENGTH)
        }

        if (!cancelled) {
          setLoadedPreview({ key: previewKey, content: nextContent })
        }
      } catch (error) {
        if (!cancelled) {
          console.error('Failed to read mentionable preview content:', error)
          setLoadedPreview({ key: previewKey, content: null })
        }
      }
    }

    void loadPreviewContent()

    return () => {
      cancelled = true
    }
  }, [app, displayedMentionable, previewKey])

  const displayImage: MentionableImage | null = useMemo(() => {
    return displayedMentionable?.type === 'image' ? displayedMentionable : null
  }, [displayedMentionable])

  const displayMobileUrl: MentionableUrl | null =
    !Platform.isDesktop && displayedMentionable?.type === 'url'
      ? displayedMentionable
      : null

  return displayFileContent ? (
    <div className="smtcmp-chat-user-input-file-content-preview">
      <ObsidianMarkdown content={displayFileContent} scale="xs" />
    </div>
  ) : displayImage ? (
    <div className="smtcmp-chat-user-input-file-content-preview">
      <img src={displayImage.data} alt={displayImage.name} />
    </div>
  ) : displayMobileUrl ? (
    <div
      className="smtcmp-chat-user-input-file-content-preview smtcmp-chat-user-input-url-mobile-notice"
      role="note"
    >
      <p className="smtcmp-chat-user-input-url-mobile-notice-text">
        URL fetching is only supported on desktop for security reasons.
      </p>
      {(onConvertUrlToPlainText || onRemoveMentionable) && (
        <div className="smtcmp-chat-user-input-url-mobile-notice-actions">
          {onConvertUrlToPlainText && (
            <button
              type="button"
              className="smtcmp-chat-user-input-url-mobile-notice-button"
              onClick={() => onConvertUrlToPlainText(displayMobileUrl)}
            >
              Keep as plain text
            </button>
          )}
          {onRemoveMentionable && (
            <button
              type="button"
              className="smtcmp-chat-user-input-url-mobile-notice-button"
              onClick={() => onRemoveMentionable(displayMobileUrl)}
            >
              Remove
            </button>
          )}
        </div>
      )}
    </div>
  ) : null
}
