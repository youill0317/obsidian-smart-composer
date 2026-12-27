import { CornerDownLeftIcon } from 'lucide-react'

import { ChatActionButton } from './ChatActionButton'

export function SubmitButton({
  onClick,
  disabled = false,
}: {
  onClick: () => void
  disabled?: boolean
}) {
  return (
    <ChatActionButton
      onClick={onClick}
      disabled={disabled}
      icon={<CornerDownLeftIcon size={12} aria-hidden="true" />}
      label="Chat"
    />
  )
}
