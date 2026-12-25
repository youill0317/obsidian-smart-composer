import {
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronUp,
  Clipboard,
  RotateCw,
  Settings,
  X,
} from 'lucide-react'
import { useState } from 'react'

import { NormalizedChatError } from '../../utils/chat/chat-error'
import { ErrorCategory } from '../../utils/diagnostics/error-classifier'

export type ChatErrorCardProps = {
  kind?: 'chat' | 'apply'
  category?: ErrorCategory
  error: NormalizedChatError
  guidance?: string
  onRetry?: () => void
  onDismiss: () => void
  onOpenSettings?: () => void
  onCopyDiagnostics?: () => void | Promise<void>
  isRetrying?: boolean
}

export function ChatErrorCard({
  kind = 'chat',
  category,
  error,
  guidance,
  onRetry,
  onDismiss,
  onOpenSettings,
  onCopyDiagnostics,
  isRetrying = false,
}: ChatErrorCardProps) {
  const [showDetails, setShowDetails] = useState(false)
  const [copied, setCopied] = useState(false)

  const handleCopyDiagnostics = async () => {
    if (!onCopyDiagnostics) return
    await onCopyDiagnostics()
    setCopied(true)
    setTimeout(() => {
      setCopied(false)
    }, 1500)
  }

  return (
    <div
      className="smtcmp-chat-error-card"
      role="alert"
      data-error-category={category}
    >
      <button
        type="button"
        className="clickable-icon smtcmp-chat-error-card__dismiss"
        onClick={onDismiss}
        aria-label="Dismiss error"
        title="Dismiss"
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

      {guidance && (
        <div className="smtcmp-chat-error-card__guidance">{guidance}</div>
      )}

      {showDetails && error.details && (
        <pre className="smtcmp-chat-error-card__details">{error.details}</pre>
      )}

      <div className="smtcmp-chat-error-card__actions">
        <div className="smtcmp-chat-error-card__action-buttons">
          {onRetry && (
            <button
              type="button"
              className="mod-cta smtcmp-chat-error-card__btn"
              onClick={onRetry}
              disabled={isRetrying}
            >
              <RotateCw size={12} />
              <span>{kind === 'apply' ? 'Retry Apply' : 'Retry'}</span>
            </button>
          )}
          {error.showSettingsButton && onOpenSettings && (
            <button
              type="button"
              className="smtcmp-chat-error-card__btn"
              onClick={onOpenSettings}
            >
              <Settings size={12} />
              <span>Open Settings</span>
            </button>
          )}
          {onCopyDiagnostics && (
            <button
              type="button"
              className="smtcmp-chat-error-card__btn"
              onClick={copied ? undefined : handleCopyDiagnostics}
            >
              {copied ? <Check size={12} /> : <Clipboard size={12} />}
              <span>{copied ? 'Copied' : 'Copy Diagnostics'}</span>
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

export default ChatErrorCard
