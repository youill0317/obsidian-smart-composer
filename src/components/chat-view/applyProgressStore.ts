import { createContext } from 'react'

type PendingNotificationHandle =
  | { kind: 'raf'; id: number }
  | { kind: 'timeout'; id: ReturnType<typeof setTimeout> }

export class ApplyProgressStore {
  private charsReceived = 0
  private subscribers = new Set<() => void>()
  private isFrameScheduled = false
  private hasPendingNotification = false
  private pendingNotificationHandle: PendingNotificationHandle | null = null

  subscribe = (listener: () => void): (() => void) => {
    this.subscribers.add(listener)
    return () => {
      this.subscribers.delete(listener)
      if (this.subscribers.size === 0) {
        this.cancelScheduledNotification()
        this.hasPendingNotification = false
      }
    }
  }

  getSnapshot = (): number => {
    return this.charsReceived
  }

  setCharsReceived(chars: number): void {
    const normalized = Number.isFinite(chars) && chars > 0 ? chars : 0
    if (this.charsReceived === normalized) {
      return
    }
    this.charsReceived = normalized
    this.hasPendingNotification = true
    if (this.subscribers.size > 0) {
      this.scheduleNotification()
    }
  }

  reset(): void {
    this.cancelScheduledNotification()
    this.hasPendingNotification = false
    if (this.charsReceived === 0) {
      return
    }
    this.charsReceived = 0
    this.notifySubscribers()
  }

  dispose(): void {
    this.cancelScheduledNotification()
    this.hasPendingNotification = false
    this.charsReceived = 0
    this.subscribers.clear()
  }

  private scheduleNotification(): void {
    if (this.isFrameScheduled) return
    this.isFrameScheduled = true
    const flush = () => {
      this.isFrameScheduled = false
      this.pendingNotificationHandle = null
      if (!this.hasPendingNotification) return
      this.hasPendingNotification = false
      this.notifySubscribers()
    }

    if (typeof globalThis.requestAnimationFrame === 'function') {
      const id = globalThis.requestAnimationFrame(flush)
      if (this.isFrameScheduled) {
        this.pendingNotificationHandle = { kind: 'raf', id }
      }
    } else {
      const id = setTimeout(flush, 16)
      if (this.isFrameScheduled) {
        this.pendingNotificationHandle = { kind: 'timeout', id }
      }
    }
  }

  private cancelScheduledNotification(): void {
    const handle = this.pendingNotificationHandle
    this.pendingNotificationHandle = null
    this.isFrameScheduled = false
    if (!handle) return
    if (handle.kind === 'raf') {
      if (typeof globalThis.cancelAnimationFrame === 'function') {
        globalThis.cancelAnimationFrame(handle.id)
      }
    } else {
      clearTimeout(handle.id)
    }
  }

  private notifySubscribers(): void {
    for (const listener of Array.from(this.subscribers)) {
      listener()
    }
  }
}

export const ApplyProgressContext = createContext<ApplyProgressStore | null>(
  null,
)
