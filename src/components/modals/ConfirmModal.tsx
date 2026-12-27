import { App, Notice } from 'obsidian'
import { useEffect, useRef, useState } from 'react'

import { ReactModal } from '../common/ReactModal'

export type ConfirmModalOptions = {
  title: string
  message: string
  ctaText?: string
  busyText?: string
  successNotice?: string
  errorMessage?: string
  onConfirm: () => void | Promise<void>
  onCancel?: () => void
}

export type ConfirmModalComponentProps = {
  message: string
  ctaText?: string
  busyText?: string
  successNotice?: string
  errorMessage?: string
  onConfirm: () => void | Promise<void>
  onCancel?: () => void
  onClose: () => void
  onPendingChange?: (pending: boolean) => void
}

function isPromiseLike(value: unknown): value is PromiseLike<unknown> {
  return (
    typeof value === 'object' &&
    value !== null &&
    'then' in value &&
    typeof (value as { then?: unknown }).then === 'function'
  )
}

function ensureSentencePunctuation(text: string): string {
  return /[.!?]$/.test(text) ? text : `${text}.`
}

export function formatConfirmError(
  error: unknown,
  fallbackMessage?: string,
): string {
  const detail =
    error instanceof Error && error.message.trim()
      ? error.message.trim()
      : typeof error === 'string' && error.trim()
        ? error.trim()
        : null

  const base = fallbackMessage?.trim()
  let message: string
  if (base && detail && detail !== base) {
    const normalizedBase = base.replace(/[.!?]+$/, '')
    message = `${normalizedBase}: ${ensureSentencePunctuation(detail)}`
  } else if (base) {
    message = ensureSentencePunctuation(base)
  } else if (detail) {
    message = ensureSentencePunctuation(detail)
  } else {
    message = 'Something went wrong.'
  }

  if (/try again/i.test(message)) {
    return message
  }
  return `${message} Please try again.`
}

export class ConfirmModal extends ReactModal<ConfirmModalComponentProps> {
  private readonly pendingRef: { current: boolean }

  constructor(app: App, options: ConfirmModalOptions) {
    const pendingRef = { current: false }
    super({
      app: app,
      Component: ConfirmModalComponent,
      props: {
        message: options.message,
        ctaText: options.ctaText,
        busyText: options.busyText,
        successNotice: options.successNotice,
        errorMessage: options.errorMessage,
        onConfirm: options.onConfirm,
        onCancel: options.onCancel,
        onPendingChange: (pending: boolean) => {
          pendingRef.current = pending
        },
      },
      options: {
        title: options.title,
      },
    })
    this.pendingRef = pendingRef
  }

  override close() {
    if (this.pendingRef.current) {
      return
    }
    super.close()
  }

  override onClose() {
    this.pendingRef.current = false
    super.onClose()
  }
}

/**
 * Opens a ConfirmModal and resolves to true when confirmed, false when
 * cancelled or dismissed (Esc, close button, clicking outside).
 */
export function confirmAsync(
  app: App,
  options: Omit<ConfirmModalOptions, 'onConfirm' | 'onCancel'>,
): Promise<boolean> {
  return new Promise((resolve) => {
    let settled = false
    const settle = (value: boolean) => {
      if (settled) return
      settled = true
      resolve(value)
    }
    const modal = new ConfirmModal(app, {
      ...options,
      onConfirm: () => settle(true),
      onCancel: () => settle(false),
    })
    const onClose = modal.onClose.bind(modal)
    modal.onClose = () => {
      onClose()
      setTimeout(() => settle(false), 0)
    }
    modal.open()
  })
}

export function ConfirmModalComponent({
  message,
  ctaText,
  busyText,
  successNotice,
  errorMessage,
  onConfirm,
  onCancel,
  onClose,
  onPendingChange,
}: ConfirmModalComponentProps) {
  const [isPending, setIsPending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const isPendingRef = useRef(false)
  const isMountedRef = useRef(true)

  useEffect(() => {
    isMountedRef.current = true
    return () => {
      isMountedRef.current = false
      isPendingRef.current = false
      onPendingChange?.(false)
    }
  }, [onPendingChange])

  const setPending = (pending: boolean) => {
    isPendingRef.current = pending
    onPendingChange?.(pending)
    if (isMountedRef.current) {
      setIsPending(pending)
    }
  }

  const handleConfirm = () => {
    if (isPendingRef.current) return
    setError(null)

    let result: void | Promise<void>
    try {
      result = onConfirm()
    } catch (err) {
      console.error('ConfirmModal action failed:', err)
      if (isMountedRef.current) {
        setError(formatConfirmError(err, errorMessage))
      }
      return
    }

    if (!isPromiseLike(result)) {
      onClose()
      if (successNotice) {
        new Notice(successNotice)
      }
      return
    }

    setPending(true)
    Promise.resolve(result)
      .then(() => {
        setPending(false)
        onClose()
        if (successNotice) {
          new Notice(successNotice)
        }
      })
      .catch((err: unknown) => {
        console.error('ConfirmModal action failed:', err)
        setPending(false)
        if (isMountedRef.current) {
          setError(formatConfirmError(err, errorMessage))
        }
      })
  }

  const handleCancel = () => {
    if (isPendingRef.current) return
    onClose()
    onCancel?.()
  }

  return (
    <div>
      <div style={{ whiteSpace: 'pre-wrap' }}>{message}</div>
      {error && (
        <div className="smtcmp-confirm-modal-error" role="alert">
          {error}
        </div>
      )}
      <div className="modal-button-container">
        <button
          className="mod-warning"
          disabled={isPending}
          aria-busy={isPending || undefined}
          onClick={handleConfirm}
        >
          {isPending ? (busyText ?? 'Working...') : (ctaText ?? 'Confirm')}
        </button>
        <button
          className="mod-cancel"
          disabled={isPending}
          onClick={handleCancel}
        >
          Cancel
        </button>
      </div>
    </div>
  )
}
