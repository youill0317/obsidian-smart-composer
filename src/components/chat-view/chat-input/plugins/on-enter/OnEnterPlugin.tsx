import { useLexicalComposerContext } from '@lexical/react/LexicalComposerContext'
import { COMMAND_PRIORITY_LOW, KEY_ENTER_COMMAND } from 'lexical'
import { Platform } from 'obsidian'
import { useEffect, useRef } from 'react'

import { SendShortcut } from '../../../../../settings/schema/setting.types'

export default function OnEnterPlugin({
  onEnter,
  onVaultChat,
  sendShortcut = 'enter',
}: {
  onEnter: (evt: KeyboardEvent) => void
  onVaultChat?: () => void
  sendShortcut?: SendShortcut
}) {
  const [editor] = useLexicalComposerContext()
  const sendShortcutRef = useRef<SendShortcut>(sendShortcut)
  sendShortcutRef.current = sendShortcut

  useEffect(() => {
    const removeListener = editor.registerCommand(
      KEY_ENTER_COMMAND,
      (evt: KeyboardEvent | null) => {
        if (!evt || evt.isComposing || evt.keyCode === 229) {
          return false
        }
        if (
          onVaultChat &&
          evt.shiftKey &&
          (Platform.isMacOS ? evt.metaKey : evt.ctrlKey)
        ) {
          evt.preventDefault()
          evt.stopPropagation()
          onVaultChat()
          return true
        }
        const shouldSubmit =
          sendShortcutRef.current === 'shift-enter'
            ? evt.shiftKey && !evt.metaKey && !evt.ctrlKey && !evt.altKey
            : !evt.shiftKey
        if (!shouldSubmit) {
          return false
        }
        evt.preventDefault()
        evt.stopPropagation()
        onEnter(evt)
        return true
      },
      COMMAND_PRIORITY_LOW,
    )

    return () => {
      removeListener()
    }
  }, [editor, onEnter, onVaultChat])

  return null
}
