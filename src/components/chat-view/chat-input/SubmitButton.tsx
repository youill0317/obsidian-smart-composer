import { CornerDownLeftIcon } from 'lucide-react'

import { ChatActionButton } from './ChatActionButton'

export function SubmitButton({ onClick }: { onClick: () => void }) {
  return (
    <ChatActionButton
      onClick={onClick}
      icon={<CornerDownLeftIcon size={12} aria-hidden="true" />}
      label="Chat"
    />
  )
}
