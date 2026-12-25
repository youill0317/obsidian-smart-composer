import {
  AlertCircle,
  Check,
  Clipboard,
  RotateCw,
  Settings,
  X,
} from 'lucide-react'
import { useState } from 'react'

import { ClassifiedError } from '../../utils/diagnostics/error-classifier'

export type ChatErrorCardProps = {
  kind: 'chat' | 'apply'
  classified: ClassifiedError
  onRetry?: () => void
  isRetrying?: boolean
  onOpenSettings: () => void
  onCopyDiagnostics: () => void | Promise<void>
  onDismiss: () => void
}

export default function ChatErrorCard({
  kind,
  classified,
  onRetry,
  isRetrying = false,
  onOpenSettings,
  onCopyDiagnostics,
  onDismiss,
}: ChatErrorCardProps) {
  const [copied, setCopied] = useState(false)

  const title =
    kind === 'apply' && classified.category === 'unknown'
      ? 'Apply failed'
      : classified.title

  const handleCopyDiagnostics = async () => {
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
      data-error-category={classified.category}
    >
      <div className="smtcmp-chat-error-card-header">
        <div className="smtcmp-chat-error-card-title-row">
          <AlertCircle size={15} className="smtcmp-chat-error-card-icon" />
          <span className="smtcmp-chat-error-card-title">{title}</span>
        </div>
        <button
          type="button"
          className="clickable-icon smtcmp-chat-error-card-dismiss"
          onClick={onDismiss}
          aria-label="Dismiss"
          title="Dismiss"
        >
          <X size={14} />
        </button>
      </div>
      <div className="smtcmp-chat-error-card-message">{classified.message}</div>
      {classified.guidance && (
        <div className="smtcmp-chat-error-card-guidance">
          {classified.guidance}
        </div>
      )}
      <div className="smtcmp-chat-error-card-actions">
        {onRetry && classified.retryable && (
          <button
            type="button"
            className="smtcmp-chat-error-card-btn mod-cta"
            onClick={onRetry}
            disabled={isRetrying}
          >
            <RotateCw size={12} />
            <span>{kind === 'apply' ? 'Retry Apply' : 'Retry'}</span>
          </button>
        )}
        {classified.openSettingsRecommended && (
          <button
            type="button"
            className="smtcmp-chat-error-card-btn"
            onClick={onOpenSettings}
          >
            <Settings size={12} />
            <span>Open Settings</span>
          </button>
        )}
        <button
          type="button"
          className="smtcmp-chat-error-card-btn"
          onClick={copied ? undefined : handleCopyDiagnostics}
        >
          {copied ? <Check size={12} /> : <Clipboard size={12} />}
          <span>{copied ? 'Copied' : 'Copy Diagnostics'}</span>
        </button>
      </div>
    </div>
  )
}
