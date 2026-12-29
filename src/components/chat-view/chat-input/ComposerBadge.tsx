import { clsx } from 'clsx'
import { Eye, EyeOff, X } from 'lucide-react'
import { PropsWithChildren, ReactNode } from 'react'

export type ComposerBadgeVisibilityToggle = {
  isVisible: boolean
  onToggle: () => void
  ariaLabel: string
}

export type ComposerBadgeAction = {
  onClick: () => void
  ariaLabel: string
  title?: string
  icon: ReactNode
  className?: string
}

export type ComposerBadgeProps = PropsWithChildren<{
  onClick: () => void
  primaryTitle?: string
  primaryAriaLabel?: string
  primaryAriaPressed?: boolean
  isFocused?: boolean
  className?: string
  visibilityToggle?: ComposerBadgeVisibilityToggle
  action?: ComposerBadgeAction
  onDelete?: () => void
  deleteAriaLabel?: string
}>

export function ComposerBadge({
  children,
  onClick,
  primaryTitle,
  primaryAriaLabel,
  primaryAriaPressed,
  isFocused = false,
  className,
  visibilityToggle,
  action,
  onDelete,
  deleteAriaLabel,
}: ComposerBadgeProps) {
  return (
    <div
      className={clsx(
        'smtcmp-chat-user-input-file-badge',
        isFocused && 'smtcmp-chat-user-input-file-badge-focused',
        className,
      )}
    >
      <button
        type="button"
        className="smtcmp-chat-user-input-file-badge-main"
        onClick={onClick}
        title={primaryTitle}
        aria-label={primaryAriaLabel}
        aria-pressed={primaryAriaPressed}
      >
        {children}
      </button>
      {visibilityToggle && (
        <button
          type="button"
          className="smtcmp-chat-user-input-file-badge-eye"
          onClick={visibilityToggle.onToggle}
          aria-label={visibilityToggle.ariaLabel}
          aria-pressed={visibilityToggle.isVisible}
        >
          {visibilityToggle.isVisible ? (
            <Eye size={12} aria-hidden="true" />
          ) : (
            <EyeOff size={12} aria-hidden="true" />
          )}
        </button>
      )}
      {action && (
        <button
          type="button"
          className={clsx(
            'smtcmp-chat-user-input-file-badge-action',
            action.className,
          )}
          onClick={action.onClick}
          aria-label={action.ariaLabel}
          title={action.title}
        >
          {action.icon}
        </button>
      )}
      {onDelete && (
        <button
          type="button"
          className="smtcmp-chat-user-input-file-badge-delete"
          onClick={onDelete}
          aria-label={deleteAriaLabel}
        >
          <X size={12} aria-hidden="true" />
        </button>
      )}
    </div>
  )
}
