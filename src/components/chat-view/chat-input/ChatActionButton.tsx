import { clsx } from 'clsx'
import { ComponentPropsWithoutRef, ReactNode, forwardRef } from 'react'

export type ChatActionButtonProps = {
  icon?: ReactNode
  label: string
} & Omit<ComponentPropsWithoutRef<'button'>, 'children' | 'type'>

export const ChatActionButton = forwardRef<
  HTMLButtonElement,
  ChatActionButtonProps
>(({ icon, label, className, ...props }, ref) => {
  return (
    <button
      ref={ref}
      type="button"
      className={clsx('smtcmp-chat-user-input-submit-button', className)}
      {...props}
    >
      {icon && (
        <span
          className="smtcmp-chat-user-input-submit-button-icons"
          aria-hidden="true"
        >
          {icon}
        </span>
      )}
      <span>{label}</span>
    </button>
  )
})

ChatActionButton.displayName = 'ChatActionButton'
