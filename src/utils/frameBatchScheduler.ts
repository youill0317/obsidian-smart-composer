type PendingNotificationHandle =
  | { kind: 'raf'; id: number }
  | { kind: 'timeout'; id: ReturnType<typeof setTimeout> }

export class FrameBatchScheduler {
  private isFrameScheduled = false
  private hasPendingNotification = false
  private pendingNotificationHandle: PendingNotificationHandle | null = null

  constructor(
    private readonly onFlush: () => void,
    private readonly canSchedule?: () => boolean,
  ) {}

  schedule(): void {
    this.hasPendingNotification = true
    if (this.canSchedule && !this.canSchedule()) {
      return
    }
    if (this.isFrameScheduled) return
    this.isFrameScheduled = true
    const runFlush = () => {
      this.isFrameScheduled = false
      this.pendingNotificationHandle = null
      if (!this.hasPendingNotification) return
      this.hasPendingNotification = false
      this.onFlush()
    }

    if (typeof globalThis.requestAnimationFrame === 'function') {
      const id = globalThis.requestAnimationFrame(runFlush)
      if (this.isFrameScheduled && this.pendingNotificationHandle === null) {
        this.pendingNotificationHandle = { kind: 'raf', id }
      }
    } else {
      const id = setTimeout(runFlush, 16)
      if (this.isFrameScheduled && this.pendingNotificationHandle === null) {
        this.pendingNotificationHandle = { kind: 'timeout', id }
      }
    }
  }

  flush(): void {
    this.cancelPendingHandle()
    if (!this.hasPendingNotification) return
    this.hasPendingNotification = false
    this.onFlush()
  }

  cancel(): void {
    this.cancelPendingHandle()
    this.hasPendingNotification = false
  }

  private cancelPendingHandle(): void {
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
}
