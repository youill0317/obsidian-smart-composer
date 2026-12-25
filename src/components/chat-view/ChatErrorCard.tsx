import { AlertTriangle, ChevronDown, ChevronUp, X } from 'lucide-react'
import { useState } from 'react'

import { NormalizedChatError } from '../../utils/chat/chat-error'

type ChatErrorCardProps = {
  error: NormalizedChatError
  onRetry: () => void
  onDismiss: () => void
  onOpenSettings?: () => void
  isRetrying?: boolean
}

export function ChatErrorCard({
  error,
  onRetry,
  onDismiss,
  onOpenSettings,
  isRetrying = false,
}: ChatErrorCardProps) {
  const [showDetails, setShowDetails] = useState(false)

  return (
    <div className="smtcmp-chat-error-card" role="alert">
      <button
        type="button"
        className="clickable-icon smtcmp-chat-error-card__dismiss"
        onClick={onDismiss}
        aria-label="Dismiss error"
      >
        <X size={14} />
      </button>

      <div className="smtcmp-chat-error-card__header">
        <AlertTriangle
          size={15}
          className="smtcmp-chat-error-card__icon"
          aria-hidden="true"
        />
        <div className="smtcmp-chat-error-card__title">{error.title}</div>
      </div>

      <div className="smtcmp-chat-error-card__message">{error.message}</div>

      {showDetails && error.details && (
        <pre className="smtcmp-chat-error-card__details">{error.details}</pre>
      )}

      <div className="smtcmp-chat-error-card__actions">
        <div className="smtcmp-chat-error-card__action-buttons">
          <button
            type="button"
            className="mod-cta smtcmp-chat-error-card__btn"
            onClick={onRetry}
            disabled={isRetrying}
          >
            Retry
          </button>
          {error.showSettingsButton && onOpenSettings && (
            <button
              type="button"
              className="smtcmp-chat-error-card__btn"
              onClick={onOpenSettings}
            >
              Open Settings
            </button>
          )}
        </div>

        {error.details && (
          <button
            type="button"
            className="smtcmp-chat-error-card__details-toggle"
            onClick={() => setShowDetails((prev) => !prev)}
            aria-expanded={showDetails}
          >
            <span>Details</span>
            {showDetails ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
          </button>
        )}
      </div>
    </div>
  )
}
