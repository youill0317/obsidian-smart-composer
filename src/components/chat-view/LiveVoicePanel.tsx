import {
  AlertTriangle,
  ChevronDown,
  ChevronUp,
  Loader2,
  Mic,
  MicOff,
  PhoneOff,
  X,
} from 'lucide-react'
import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
} from 'react'

import {
  LiveVoiceStatus,
  getLiveVoiceModelInfo,
} from '../../core/live/liveVoiceTypes'
import { NormalizedChatError } from '../../utils/chat/chat-error'

type Caption = { role: 'user' | 'assistant'; text: string }

export type LiveVoicePanelRef = {
  /** Shows what is being said; an empty text removes it. */
  setCaption: (role: Caption['role'], text: string) => void
}

type LiveVoicePanelProps = {
  modelId: string
  status: LiveVoiceStatus
  activity: 'working' | 'approval' | null
  muted: boolean
  error: NormalizedChatError | null
  onToggleMute: () => void
  onReconnect: () => void
  onOpenSettings: () => void
  onStop: () => void
}

const STATE_LABELS = {
  connecting: 'Connecting...',
  speaking: 'Speaking',
  approval: 'Waiting for approval',
  working: 'Working',
  muted: 'Muted',
  listening: 'Listening',
  error: 'Disconnected',
}

// Keeps the captions, which change with every word, out of the chat's state.
export const LiveVoicePanel = forwardRef<
  LiveVoicePanelRef,
  LiveVoicePanelProps
>(function LiveVoicePanel(
  {
    modelId,
    status,
    activity,
    muted,
    error,
    onToggleMute,
    onReconnect,
    onOpenSettings,
    onStop,
  },
  ref,
) {
  const [captions, setCaptions] = useState<Caption[]>([])
  const [showErrorDetails, setShowErrorDetails] = useState(false)
  const captionsRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    setShowErrorDetails(false)
  }, [error])

  useImperativeHandle(
    ref,
    () => ({
      setCaption: (role, text) =>
        setCaptions((prev) => {
          if (!text) return prev.filter((caption) => caption.role !== role)
          return prev.some((caption) => caption.role === role)
            ? prev.map((caption) =>
                caption.role === role ? { role, text } : caption,
              )
            : [...prev, { role, text }]
        }),
    }),
    [],
  )

  useLayoutEffect(() => {
    if (captionsRef.current) {
      captionsRef.current.scrollTop = captionsRef.current.scrollHeight
    }
  }, [captions])

  const isConnecting = status === 'connecting'
  const isDisconnected = status === 'idle'
  const state =
    isDisconnected && error
      ? 'error'
      : status === 'connecting' || status === 'speaking'
        ? status
        : (activity ?? (muted ? 'muted' : 'listening'))

  return (
    <div className="smtcmp-live-panel">
      <div className="smtcmp-live-panel__header">
        <div className="smtcmp-live-panel__status">
          {state === 'connecting' || state === 'working' ? (
            <Loader2 size={14} className="spinner" />
          ) : (
            <span className={`smtcmp-live-dot smtcmp-live-dot--${state}`} />
          )}
          <span
            className="smtcmp-live-panel__status-text"
            role="status"
            aria-live="polite"
          >
            {STATE_LABELS[state]}
            {!isDisconnected && muted && state !== 'muted' && ' · Muted'}
          </span>
          <span className="smtcmp-live-panel__model">
            {getLiveVoiceModelInfo(modelId)?.label ?? modelId}
          </span>
        </div>

        <div className="smtcmp-live-panel__controls">
          {!isDisconnected && (
            <button
              type="button"
              className={`clickable-icon${
                muted ? ' smtcmp-live-panel__btn--muted' : ''
              }`}
              onClick={onToggleMute}
              disabled={isConnecting}
              aria-label={muted ? 'Unmute' : 'Mute'}
              aria-pressed={muted}
            >
              {muted ? <MicOff size={15} /> : <Mic size={15} />}
            </button>
          )}

          <button
            type="button"
            className={`clickable-icon${
              isDisconnected ? '' : ' smtcmp-live-panel__btn--end'
            }`}
            onClick={onStop}
            aria-label={isDisconnected ? 'Close Live voice' : 'End Live voice'}
          >
            {isDisconnected ? <X size={15} /> : <PhoneOff size={15} />}
          </button>
        </div>
      </div>

      {error && (
        <div className="smtcmp-live-panel__error" role="alert">
          <div className="smtcmp-live-panel__error-header">
            <AlertTriangle
              size={14}
              className="smtcmp-chat-error-card__icon"
              aria-hidden="true"
            />
            <div className="smtcmp-live-panel__error-title">{error.title}</div>
          </div>
          <div className="smtcmp-live-panel__error-message">
            {error.message}
          </div>
          {showErrorDetails && error.details && (
            <pre className="smtcmp-chat-error-card__details">
              {error.details}
            </pre>
          )}
          <div className="smtcmp-chat-error-card__actions">
            <div className="smtcmp-chat-error-card__action-buttons">
              <button
                type="button"
                className="mod-cta smtcmp-chat-error-card__btn"
                onClick={onReconnect}
                disabled={isConnecting}
              >
                Reconnect
              </button>
              {error.showSettingsButton && (
                <button
                  type="button"
                  className="smtcmp-chat-error-card__btn"
                  onClick={onOpenSettings}
                >
                  Open Settings
                </button>
              )}
              <button
                type="button"
                className="smtcmp-chat-error-card__btn"
                onClick={onStop}
              >
                Close
              </button>
            </div>
            {error.details && (
              <button
                type="button"
                className="smtcmp-chat-error-card__details-toggle"
                onClick={() => setShowErrorDetails((prev) => !prev)}
                aria-expanded={showErrorDetails}
              >
                <span>Details</span>
                {showErrorDetails ? (
                  <ChevronUp size={13} />
                ) : (
                  <ChevronDown size={13} />
                )}
              </button>
            )}
          </div>
        </div>
      )}

      {captions.length > 0 && (
        <div className="smtcmp-live-panel__captions" ref={captionsRef}>
          {captions.map(({ role, text }) => (
            <div key={role} className="smtcmp-live-panel__caption">
              <span className="smtcmp-live-panel__caption-role">
                {role === 'user' ? 'You:' : 'AI:'}
              </span>{' '}
              <span>{text}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  )
})
