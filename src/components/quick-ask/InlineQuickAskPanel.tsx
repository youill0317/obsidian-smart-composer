import {
  AlertCircle,
  ArrowDownToLine,
  Check,
  Copy,
  CornerDownLeft,
  MessageSquareShare,
  Replace,
  RotateCcw,
  Settings,
  Square,
  X,
} from 'lucide-react'
import React, { useEffect, useRef, useState } from 'react'

import {
  QuickAskPanelActions,
  QuickAskSessionSnapshot,
  getLatestAssistantOutput,
} from '../../core/quick-ask/quickAskTypes'

type InlineQuickAskPanelProps = {
  getSnapshot: () => QuickAskSessionSnapshot | null
  subscribe: (listener: () => void) => () => void
  actions: QuickAskPanelActions
}

export function InlineQuickAskPanel({
  getSnapshot,
  subscribe,
  actions,
}: InlineQuickAskPanelProps) {
  const [snapshot, setSnapshot] = useState<QuickAskSessionSnapshot | null>(() =>
    getSnapshot(),
  )
  const [prompt, setPrompt] = useState('')
  const [copied, setCopied] = useState(false)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const outputRef = useRef<HTMLDivElement>(null)
  const copiedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => {
    setSnapshot(getSnapshot())
    return subscribe(() => {
      setSnapshot(getSnapshot())
    })
  }, [getSnapshot, subscribe])

  useEffect(() => {
    requestAnimationFrame(() => {
      textareaRef.current?.focus()
    })
  }, [])

  useEffect(() => {
    if (outputRef.current) {
      outputRef.current.scrollTop = outputRef.current.scrollHeight
    }
  }, [snapshot?.turns])

  useEffect(() => {
    return () => {
      if (copiedTimerRef.current) {
        clearTimeout(copiedTimerRef.current)
      }
    }
  }, [])

  if (!snapshot) {
    return null
  }

  const isStreaming = snapshot.status === 'streaming'
  const latestOutput = getLatestAssistantOutput(snapshot.turns)
  const hasOutput = latestOutput.length > 0
  const hasTurns = snapshot.turns.length > 0

  const handleSubmit = () => {
    const trimmed = prompt.trim()
    if (!trimmed || isStreaming) return
    actions.onSubmit(trimmed, snapshot.modelId)
    setPrompt('')
  }

  const handleKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      actions.onClose()
      return
    }

    if (
      event.key === 'Enter' &&
      !event.shiftKey &&
      !event.nativeEvent.isComposing
    ) {
      event.preventDefault()
      handleSubmit()
    }
  }

  const handleCopy = async () => {
    const ok = await actions.onCopy()
    if (!ok) return
    setCopied(true)
    if (copiedTimerRef.current) {
      clearTimeout(copiedTimerRef.current)
    }
    copiedTimerRef.current = setTimeout(() => {
      setCopied(false)
    }, 1500)
  }

  const selectionLineCount = snapshot.selectedText
    ? snapshot.selectedText.split('\n').length
    : 0

  return (
    <div
      className="smtcmp-quick-ask"
      role="region"
      aria-label="Quick Ask"
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.preventDefault()
          event.stopPropagation()
          actions.onClose()
        }
      }}
    >
      <div className="smtcmp-quick-ask__header">
        <div className="smtcmp-quick-ask__title-group">
          <span className="smtcmp-quick-ask__title">Quick Ask</span>
          {snapshot.anchor.hasSelection && (
            <span className="smtcmp-quick-ask__selection-badge">
              {selectionLineCount} {selectionLineCount === 1 ? 'line' : 'lines'}{' '}
              selected
            </span>
          )}
        </div>
        <div className="smtcmp-quick-ask__header-controls">
          {snapshot.availableModels.length > 0 && (
            <select
              className="smtcmp-quick-ask__model-select dropdown"
              aria-label="Model"
              value={snapshot.modelId}
              disabled={isStreaming}
              onChange={(event) => actions.onModelChange(event.target.value)}
            >
              {snapshot.availableModels.map((model) => (
                <option key={model.id} value={model.id}>
                  {model.name}
                </option>
              ))}
            </select>
          )}
          <button
            type="button"
            className="clickable-icon smtcmp-quick-ask__close-btn"
            aria-label="Close Quick Ask"
            onClick={actions.onClose}
          >
            <X size={14} />
          </button>
        </div>
      </div>

      {hasTurns && (
        <div className="smtcmp-quick-ask__output" ref={outputRef}>
          {snapshot.turns.map((turn, index) => {
            const isLast = index === snapshot.turns.length - 1
            if (turn.role === 'user') {
              return (
                <div
                  key={`user-${index}`}
                  className="smtcmp-quick-ask__turn smtcmp-quick-ask__turn--user"
                >
                  {turn.content}
                </div>
              )
            }
            return (
              <div
                key={`assistant-${index}`}
                className="smtcmp-quick-ask__turn smtcmp-quick-ask__turn--assistant"
              >
                <div className="smtcmp-quick-ask__response-text">
                  {turn.content}
                  {isLast && isStreaming && (
                    <span
                      className="smtcmp-quick-ask__cursor"
                      aria-hidden="true"
                    />
                  )}
                </div>
              </div>
            )
          })}
        </div>
      )}

      {snapshot.error && (
        <div className="smtcmp-quick-ask__error" role="alert">
          <div className="smtcmp-quick-ask__error-header">
            <AlertCircle size={14} className="smtcmp-quick-ask__error-icon" />
            <span className="smtcmp-quick-ask__error-title">
              {snapshot.error.title}
            </span>
          </div>
          <div className="smtcmp-quick-ask__error-message">
            {snapshot.error.message}
          </div>
          <div className="smtcmp-quick-ask__error-actions">
            {snapshot.lastFailedPrompt && (
              <button
                type="button"
                className="smtcmp-quick-ask__btn smtcmp-quick-ask__btn--primary"
                onClick={actions.onRetry}
              >
                <RotateCcw size={12} />
                <span>Retry</span>
              </button>
            )}
            {snapshot.error.openSettingsRecommended && (
              <button
                type="button"
                className="smtcmp-quick-ask__btn"
                onClick={actions.onOpenSettings}
              >
                <Settings size={12} />
                <span>Open settings</span>
              </button>
            )}
            <button
              type="button"
              className="smtcmp-quick-ask__btn"
              onClick={actions.onClose}
            >
              <span>Cancel</span>
            </button>
          </div>
        </div>
      )}

      <div className="smtcmp-quick-ask__input-row">
        <textarea
          ref={textareaRef}
          className="smtcmp-quick-ask__input"
          rows={1}
          value={prompt}
          disabled={isStreaming}
          placeholder={
            hasTurns
              ? 'Ask a follow-up...'
              : snapshot.anchor.hasSelection
                ? 'Ask or edit selection...'
                : 'Ask a question or draft text...'
          }
          onChange={(event) => setPrompt(event.target.value)}
          onKeyDown={handleKeyDown}
        />
        {isStreaming ? (
          <button
            type="button"
            className="smtcmp-quick-ask__btn smtcmp-quick-ask__btn--danger"
            onClick={actions.onCancelStream}
          >
            <Square size={12} />
            <span>Stop</span>
          </button>
        ) : (
          <button
            type="button"
            className="smtcmp-quick-ask__btn smtcmp-quick-ask__btn--primary"
            disabled={prompt.trim().length === 0}
            onClick={handleSubmit}
          >
            <CornerDownLeft size={12} />
            <span>Ask</span>
          </button>
        )}
      </div>

      {(hasOutput || !isStreaming) && (
        <div className="smtcmp-quick-ask__actions">
          <div className="smtcmp-quick-ask__actions-left">
            {hasOutput && !isStreaming && snapshot.anchor.hasSelection && (
              <button
                type="button"
                className="smtcmp-quick-ask__btn smtcmp-quick-ask__btn--primary"
                title="Review replacement in Apply View"
                onClick={actions.onReplaceSelection}
              >
                <Replace size={12} />
                <span>Review replace</span>
              </button>
            )}
            {hasOutput && !isStreaming && (
              <button
                type="button"
                className="smtcmp-quick-ask__btn"
                title="Review insertion in Apply View"
                onClick={actions.onInsertAtCursor}
              >
                <ArrowDownToLine size={12} />
                <span>Review insert</span>
              </button>
            )}
            {hasOutput && !isStreaming && (
              <button
                type="button"
                className="smtcmp-quick-ask__btn"
                onClick={() => void handleCopy()}
              >
                {copied ? <Check size={12} /> : <Copy size={12} />}
                <span>{copied ? 'Copied' : 'Copy'}</span>
              </button>
            )}
          </div>
          <div className="smtcmp-quick-ask__actions-right">
            <button
              type="button"
              className="smtcmp-quick-ask__btn"
              onClick={() => actions.onSendToChat(prompt)}
            >
              <MessageSquareShare size={12} />
              <span>Send to chat</span>
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
