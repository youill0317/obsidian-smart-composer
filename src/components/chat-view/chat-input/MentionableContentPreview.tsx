import { useQuery } from '@tanstack/react-query'
import { Platform } from 'obsidian'
import { useMemo } from 'react'

import { useApp } from '../../../contexts/app-context'
import { isPdf } from '../../../core/ocr/ocrConverter'
import {
  Mentionable,
  MentionableImage,
  MentionableUrl,
} from '../../../types/mentionable'
import {
  getMentionableKey,
  serializeMentionable,
} from '../../../utils/chat/mentionable'
import { extractPdfText } from '../../../utils/chat/pdf'
import { resolveFilesForTags } from '../../../utils/chat/tag'
import { readTFileContent } from '../../../utils/obsidian'
import { ObsidianMarkdown } from '../ObsidianMarkdown'

// Rendering a huge note can freeze Obsidian; the preview only needs the start.
const MAX_PREVIEW_LENGTH = 20_000
const MAX_TAG_PREVIEW_FILES = 50

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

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
      ['file', 'current-file', 'block', 'pdf', 'tag'].includes(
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
        if (!displayedMentionable.file || isPdf(displayedMentionable.file)) {
          return null
        }
        const content = await readTFileContent(displayedMentionable.file, app)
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
      } else if (displayedMentionable.type === 'pdf') {
        const file = displayedMentionable.file
        const sizeLabel = formatFileSize(file.stat?.size ?? 0)
        try {
          const extracted = await extractPdfText(file, app, {
            maxChars: MAX_PREVIEW_LENGTH,
          })
          const header = `**${file.name}** (${sizeLabel}, ${extracted.pageCount} ${extracted.pageCount === 1 ? 'page' : 'pages'})`
          if (!extracted.hasText) {
            return `${header}\n\nNo extractable text layer found.`
          }
          return `${header}\n\n${extracted.text.slice(0, MAX_PREVIEW_LENGTH)}`
        } catch {
          return `**${file.name}** (${sizeLabel})`
        }
      } else if (displayedMentionable.type === 'tag') {
        const matchedFiles = resolveFilesForTags(app, [
          displayedMentionable.tag,
        ])
        const countLabel = `${matchedFiles.length} ${matchedFiles.length === 1 ? 'note' : 'notes'}`
        if (matchedFiles.length === 0) {
          return `**${displayedMentionable.tag}** (0 notes)`
        }
        const shown = matchedFiles.slice(0, MAX_TAG_PREVIEW_FILES)
        const list = shown.map((f) => `- ${f.path}`).join('\n')
        const overflow =
          matchedFiles.length > MAX_TAG_PREVIEW_FILES
            ? `\n- ...and ${matchedFiles.length - MAX_TAG_PREVIEW_FILES} more`
            : ''
        return `**${displayedMentionable.tag}** (${countLabel})\n\n${list}${overflow}`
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
