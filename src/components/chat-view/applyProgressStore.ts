import { createContext } from 'react'

import { FrameBatchScheduler } from '../../utils/frameBatchScheduler'

export class ApplyProgressStore {
  private charsReceived = 0
  private subscribers = new Set<() => void>()
  private readonly scheduler = new FrameBatchScheduler(() =>
    this.notifySubscribers(),
  )

  subscribe = (listener: () => void): (() => void) => {
    this.subscribers.add(listener)
    return () => {
      this.subscribers.delete(listener)
      if (this.subscribers.size === 0) {
        this.scheduler.cancel()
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
    if (this.subscribers.size > 0) {
      this.scheduler.schedule()
    }
  }

  reset(): void {
    this.scheduler.cancel()
    if (this.charsReceived === 0) {
      return
    }
    this.charsReceived = 0
    this.notifySubscribers()
  }

  dispose(): void {
    this.scheduler.cancel()
    this.charsReceived = 0
    this.subscribers.clear()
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
