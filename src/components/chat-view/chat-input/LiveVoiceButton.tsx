import { AudioLines } from 'lucide-react'

import { ChatActionButton } from './ChatActionButton'

export function LiveVoiceButton({
  isActive,
  onClick,
}: {
  isActive: boolean
  onClick: () => void
}) {
  return (
    <ChatActionButton
      className={isActive ? 'smtcmp-live-button--active' : undefined}
      onClick={onClick}
      aria-label={isActive ? 'End Live voice' : 'Start Live voice'}
      aria-pressed={isActive}
      icon={<AudioLines size={12} aria-hidden="true" />}
      label="Live"
    />
  )
}
