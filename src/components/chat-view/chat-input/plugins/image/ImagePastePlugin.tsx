import { useLexicalComposerContext } from '@lexical/react/LexicalComposerContext'
import { COMMAND_PRIORITY_LOW, PASTE_COMMAND, PasteCommandType } from 'lexical'
import { Notice } from 'obsidian'
import { useEffect, useRef } from 'react'

import { MentionableImage } from '../../../../../types/mentionable'
import { filesToMentionableImages } from '../../../../../utils/llm/image'

export default function ImagePastePlugin({
  onCreateImageMentionables,
}: {
  onCreateImageMentionables?: (mentionables: MentionableImage[]) => void
}) {
  const [editor] = useLexicalComposerContext()
  const isMountedRef = useRef(true)

  useEffect(() => {
    isMountedRef.current = true
    return () => {
      isMountedRef.current = false
    }
  }, [])

  useEffect(() => {
    const handlePaste = (event: PasteCommandType) => {
      const clipboardData =
        event instanceof ClipboardEvent ? event.clipboardData : null
      if (!clipboardData) return false

      const images = Array.from(clipboardData.files).filter((file) =>
        file.type.startsWith('image/'),
      )
      if (images.length === 0) return false

      void filesToMentionableImages(images)
        .then((mentionableImages) => {
          if (!isMountedRef.current) return
          if (mentionableImages.length > 0) {
            onCreateImageMentionables?.(mentionableImages)
          }
        })
        .catch((error) => {
          if (!isMountedRef.current) return
          console.error('Failed to read pasted images', error)
          new Notice('Failed to attach pasted image.')
        })
      return true
    }

    return editor.registerCommand(
      PASTE_COMMAND,
      handlePaste,
      COMMAND_PRIORITY_LOW,
    )
  }, [editor, onCreateImageMentionables])

  return null
}
