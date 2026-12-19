import { Loader2, Mic, MicOff, PhoneOff } from 'lucide-react'
import {
  forwardRef,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
} from 'react'

import {
  LiveVoiceStatus,
  getLiveVoiceModelInfo,
} from '../../core/live/liveVoiceTypes'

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
  onToggleMute: () => void
  onStop: () => void
}

const STATE_LABELS = {
  connecting: 'Connecting...',
  speaking: 'Speaking',
  approval: 'Waiting for approval',
  working: 'Working',
  muted: 'Muted',
  listening: 'Listening',
}

// Keeps the captions, which change with every word, out of the chat's state.
export const LiveVoicePanel = forwardRef<
  LiveVoicePanelRef,
  LiveVoicePanelProps
>(function LiveVoicePanel(
  { modelId, status, activity, muted, onToggleMute, onStop },
  ref,
) {
  const [captions, setCaptions] = useState<Caption[]>([])
  const captionsRef = useRef<HTMLDivElement>(null)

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
  const state =
    status === 'connecting' || status === 'speaking'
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
            {muted && state !== 'muted' && ' · Muted'}
          </span>
          <span className="smtcmp-live-panel__model">
            {getLiveVoiceModelInfo(modelId)?.label ?? modelId}
          </span>
        </div>

        <div className="smtcmp-live-panel__controls">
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

          <button
            type="button"
            className="clickable-icon smtcmp-live-panel__btn--end"
            onClick={onStop}
            aria-label="End Live voice"
          >
            <PhoneOff size={15} />
          </button>
        </div>
      </div>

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
