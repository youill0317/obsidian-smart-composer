import { clsx } from 'clsx'
import { Keymap } from 'obsidian'
import { ButtonHTMLAttributes, ReactNode } from 'react'

import { CHAT_VIEW_TYPE } from '../../constants'
import { useApp } from '../../contexts/app-context'
import { useOptionalChatView } from '../../contexts/chat-view-context'
import { openMarkdownFile } from '../../utils/obsidian'

export type FileLinkButtonProps = {
  path: string
  startLine?: number
  children?: ReactNode
} & Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'type'>

export function FileLinkButton({
  path,
  startLine,
  children,
  className,
  onClick,
  onMouseEnter,
  title,
  ...props
}: FileLinkButtonProps) {
  const app = useApp()
  const chatView = useOptionalChatView()

  const handleClick: ButtonHTMLAttributes<HTMLButtonElement>['onClick'] = (
    event,
  ) => {
    const newLeaf = Keymap.isModEvent(event?.nativeEvent)
    if (newLeaf) {
      openMarkdownFile(app, path, startLine, newLeaf)
    } else {
      openMarkdownFile(app, path, startLine)
    }
    onClick?.(event)
  }

  const handleMouseEnter: ButtonHTMLAttributes<HTMLButtonElement>['onMouseEnter'] =
    (event) => {
      app.workspace.trigger('hover-link', {
        event: event.nativeEvent,
        source: CHAT_VIEW_TYPE,
        hoverParent: chatView ?? { hoverPopover: null },
        targetEl: event.currentTarget,
        linktext: path,
        sourcePath: app.workspace.getActiveFile()?.path ?? '',
        ...(startLine ? { state: { scroll: startLine - 1 } } : {}),
      })
      onMouseEnter?.(event)
    }

  return (
    <button
      type="button"
      className={clsx('smtcmp-file-link-button', className)}
      title={title ?? path}
      onClick={handleClick}
      onMouseEnter={handleMouseEnter}
      {...props}
    >
      {children ?? path}
    </button>
  )
}
