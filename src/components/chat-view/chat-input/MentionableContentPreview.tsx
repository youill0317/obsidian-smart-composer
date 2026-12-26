import { useQuery } from '@tanstack/react-query'
import { Platform } from 'obsidian'
import { useMemo } from 'react'

import { useApp } from '../../../contexts/app-context'
import {
  Mentionable,
  MentionableImage,
  MentionableUrl,
} from '../../../types/mentionable'
import { isCanvasFile, parseCanvasToMarkdown } from '../../../utils/chat/canvas'
import { extractHeadingSection } from '../../../utils/chat/heading'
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

  const { data: displayFileContent } = useQuery({
    enabled:
      !!displayedMentionable &&
      ['file', 'current-file', 'block', 'heading'].includes(
        displayedMentionable.type,
      ),
    queryKey: [
      'file',
      displayedMentionableKey,
      mentionables.map((m) => getMentionableKey(serializeMentionable(m))), // should be updated when mentionables change (especially on delete)
    ],
    queryFn: async () => {
      if (!displayedMentionable) return null
      if (
        displayedMentionable.type === 'file' ||
        displayedMentionable.type === 'current-file'
      ) {
        if (!displayedMentionable.file) return null
        const content = await readTFileContent(displayedMentionable.file, app)
        if (
          displayedMentionable.type === 'file' &&
          isCanvasFile(displayedMentionable.file)
        ) {
          return parseCanvasToMarkdown(content, {
            maxLength: MAX_PREVIEW_LENGTH,
            filePath: displayedMentionable.file.path,
          })
        }
        return content.slice(0, MAX_PREVIEW_LENGTH)
      } else if (displayedMentionable.type === 'block') {
        const fileContent = await readTFileContent(
          displayedMentionable.file,
          app,
        )

        return fileContent
          .split('\n')
          .slice(
            displayedMentionable.startLine - 1,
            displayedMentionable.endLine,
          )
          .join('\n')
          .slice(0, MAX_PREVIEW_LENGTH)
      } else if (displayedMentionable.type === 'heading') {
        const result = await extractHeadingSection(
          app,
          displayedMentionable.file,
          displayedMentionable.heading,
          displayedMentionable.level,
          displayedMentionable.startLine,
        )
        const content = result.found ? result.content : result.notice
        return content.slice(0, MAX_PREVIEW_LENGTH)
      }

      return null
    },
  })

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
