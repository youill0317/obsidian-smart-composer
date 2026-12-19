import { AudioLines } from 'lucide-react'

export function LiveVoiceButton({
  isActive,
  onClick,
}: {
  isActive: boolean
  onClick: () => void
}) {
  return (
    <div
      className={`smtcmp-chat-user-input-submit-button${
        isActive ? ' smtcmp-live-button--active' : ''
      }`}
      onClick={onClick}
      aria-label={isActive ? 'End Live voice' : 'Start Live voice'}
    >
      <div className="smtcmp-chat-user-input-submit-button-icons">
        <AudioLines size={12} />
      </div>
      <div>Live</div>
    </div>
  )
}
