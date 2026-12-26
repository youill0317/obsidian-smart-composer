import { useLexicalComposerContext } from '@lexical/react/LexicalComposerContext'
import { DRAG_DROP_PASTE } from '@lexical/rich-text'
import { COMMAND_PRIORITY_LOW } from 'lexical'
import { Notice } from 'obsidian'
import { useEffect } from 'react'

import { MentionableImage } from '../../../../../types/mentionable'
import { filesToMentionableImages } from '../../../../../utils/llm/image'

export default function DragDropPaste({
  onCreateImageMentionables,
}: {
  onCreateImageMentionables?: (mentionables: MentionableImage[]) => void
}): null {
  const [editor] = useLexicalComposerContext()

  useEffect(() => {
    return editor.registerCommand(
      DRAG_DROP_PASTE, // dispatched in RichTextPlugin
      (files) => {
        void (async () => {
          const images = files.filter((file) => file.type.startsWith('image/'))
          const nonImages = files.filter(
            (file) => !file.type.startsWith('image/'),
          )

          if (nonImages.length > 0) {
            const skippedNames = nonImages
              .map((file) => file.name || 'unnamed file')
              .join(', ')
            new Notice(
              `Skipped unsupported file${nonImages.length > 1 ? 's' : ''}: ${skippedNames}. Only images are supported for external drops.`,
            )
          }

          if (images.length === 0) return

          try {
            const mentionableImages = await filesToMentionableImages(images)
            if (mentionableImages.length > 0) {
              onCreateImageMentionables?.(mentionableImages)
            }
          } catch (error) {
            console.error('Failed to read dropped images', error)
            new Notice('Failed to attach dropped image.')
          }
        })()
        return true
      },
      COMMAND_PRIORITY_LOW,
    )
  }, [editor, onCreateImageMentionables])

  return null
}
