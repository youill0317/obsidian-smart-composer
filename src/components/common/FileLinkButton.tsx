import { clsx } from 'clsx'
import { ButtonHTMLAttributes, ReactNode } from 'react'

import { useApp } from '../../contexts/app-context'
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
  title,
  ...props
}: FileLinkButtonProps) {
  const app = useApp()

  const handleClick: ButtonHTMLAttributes<HTMLButtonElement>['onClick'] = (
    event,
  ) => {
    openMarkdownFile(app, path, startLine)
    onClick?.(event)
  }

  return (
    <button
      type="button"
      className={clsx('smtcmp-file-link-button', className)}
      title={title ?? path}
      onClick={handleClick}
      {...props}
    >
      {children ?? path}
    </button>
  )
}
