import { clsx } from 'clsx'
import { Globe } from 'lucide-react'

import { ChatActionButton } from './ChatActionButton'

export function WebSearchButton({
  isActive,
  onClick,
}: {
  isActive: boolean
  onClick: () => void
}) {
  return (
    <ChatActionButton
      className={clsx(
        'smtcmp-chat-user-input-compact-action',
        isActive && 'smtcmp-web-search-button--active',
      )}
      onClick={onClick}
      aria-label={isActive ? 'Disable web search' : 'Enable web search'}
      aria-pressed={isActive}
      icon={<Globe size={12} aria-hidden="true" />}
      label="Web"
    />
  )
}
