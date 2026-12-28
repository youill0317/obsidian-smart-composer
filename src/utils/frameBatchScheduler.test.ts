import { FrameBatchScheduler } from './frameBatchScheduler'

describe('FrameBatchScheduler', () => {
  const originalRaf = globalThis.requestAnimationFrame
  const originalCancelRaf = globalThis.cancelAnimationFrame

  afterEach(() => {
    jest.useRealTimers()
    jest.restoreAllMocks()
    globalThis.requestAnimationFrame = originalRaf
    globalThis.cancelAnimationFrame = originalCancelRaf
  })

  function installRafMock() {
    const callbacks = new Map<number, FrameRequestCallback>()
    let nextId = 1
    const raf = jest.fn((cb: FrameRequestCallback) => {
      const id = nextId++
      callbacks.set(id, cb)
      return id
    })
    const cancelRaf = jest.fn((id: number) => {
      callbacks.delete(id)
    })
    globalThis.requestAnimationFrame = raf
    globalThis.cancelAnimationFrame = cancelRaf

    const runPendingFrames = () => {
      for (const [id, cb] of Array.from(callbacks.entries())) {
        callbacks.delete(id)
        cb(16)
      }
    }

    return { callbacks, raf, cancelRaf, runPendingFrames }
  }

  it('coalesces multiple schedule calls within a single animation frame into one flush', () => {
    const { raf, runPendingFrames } = installRafMock()
    const onFlush = jest.fn()
    const scheduler = new FrameBatchScheduler(onFlush)

    scheduler.schedule()
    scheduler.schedule()
    scheduler.schedule()

    expect(raf).toHaveBeenCalledTimes(1)
    expect(onFlush).not.toHaveBeenCalled()

    runPendingFrames()

    expect(onFlush).toHaveBeenCalledTimes(1)

    // Subsequent schedule calls book a fresh frame.
    scheduler.schedule()
    scheduler.schedule()
    expect(raf).toHaveBeenCalledTimes(2)
    expect(onFlush).toHaveBeenCalledTimes(1)

    runPendingFrames()
    expect(onFlush).toHaveBeenCalledTimes(2)
  })

  it('falls back to a 16ms setTimeout when requestAnimationFrame is unavailable', () => {
    jest.useFakeTimers()
    ;(
      globalThis as unknown as { requestAnimationFrame?: unknown }
    ).requestAnimationFrame = undefined
    ;(
      globalThis as unknown as { cancelAnimationFrame?: unknown }
    ).cancelAnimationFrame = undefined

    const onFlush = jest.fn()
    const scheduler = new FrameBatchScheduler(onFlush)

    scheduler.schedule()
    scheduler.schedule()

    expect(jest.getTimerCount()).toBe(1)
    expect(onFlush).not.toHaveBeenCalled()

    jest.advanceTimersByTime(15)
    expect(onFlush).not.toHaveBeenCalled()

    jest.advanceTimersByTime(1)
    expect(onFlush).toHaveBeenCalledTimes(1)
    expect(jest.getTimerCount()).toBe(0)
  })

  it('handles synchronous requestAnimationFrame execution without leaving a stale handle', () => {
    const cancelRaf = jest.fn()
    let nextId = 1
    globalThis.requestAnimationFrame = jest.fn((cb: FrameRequestCallback) => {
      const id = nextId++
      cb(16)
      return id
    })
    globalThis.cancelAnimationFrame = cancelRaf

    const onFlush = jest.fn()
    const scheduler = new FrameBatchScheduler(onFlush)

    scheduler.schedule()

    expect(onFlush).toHaveBeenCalledTimes(1)

    // Since the frame already executed inline, cancel() must not cancel a stale ID.
    scheduler.cancel()
    expect(cancelRaf).not.toHaveBeenCalled()

    // A subsequent flush() must also be a no-op because nothing is pending.
    scheduler.flush()
    expect(onFlush).toHaveBeenCalledTimes(1)
  })

  it('delivers pending notifications immediately on flush() and cancels the scheduled frame', () => {
    const { callbacks, cancelRaf, runPendingFrames } = installRafMock()
    const onFlush = jest.fn()
    const scheduler = new FrameBatchScheduler(onFlush)

    // Calling flush() when nothing is pending is a no-op.
    scheduler.flush()
    expect(onFlush).not.toHaveBeenCalled()

    scheduler.schedule()
    expect(callbacks.size).toBe(1)

    scheduler.flush()

    expect(cancelRaf).toHaveBeenCalledWith(1)
    expect(callbacks.size).toBe(0)
    expect(onFlush).toHaveBeenCalledTimes(1)

    // Running any remaining frames or flushing again does not re-notify.
    runPendingFrames()
    scheduler.flush()
    expect(onFlush).toHaveBeenCalledTimes(1)
  })

  it('clears pending rAF and timeout handles on cancel() and suppresses subsequent flushes', () => {
    const { callbacks, cancelRaf } = installRafMock()
    const onFlush = jest.fn()
    const scheduler = new FrameBatchScheduler(onFlush)

    scheduler.schedule()
    expect(callbacks.size).toBe(1)

    scheduler.cancel()
    expect(cancelRaf).toHaveBeenCalledWith(1)
    expect(callbacks.size).toBe(0)

    scheduler.flush()
    expect(onFlush).not.toHaveBeenCalled()

    // Also verify timeout fallback cleanup on cancel().
    jest.useFakeTimers()
    ;(
      globalThis as unknown as { requestAnimationFrame?: unknown }
    ).requestAnimationFrame = undefined

    scheduler.schedule()
    expect(jest.getTimerCount()).toBe(1)

    scheduler.cancel()
    expect(jest.getTimerCount()).toBe(0)

    jest.advanceTimersByTime(100)
    scheduler.flush()
    expect(onFlush).not.toHaveBeenCalled()
  })

  it('suppresses frame scheduling when canSchedule returns false while preserving flush() delivery', () => {
    const { raf, callbacks } = installRafMock()
    let hasSubscribers = false
    const onFlush = jest.fn()
    const scheduler = new FrameBatchScheduler(onFlush, () => hasSubscribers)

    scheduler.schedule()

    expect(raf).not.toHaveBeenCalled()
    expect(callbacks.size).toBe(0)
    expect(onFlush).not.toHaveBeenCalled()

    // A subscriber arrives before completion and flush() delivers the pending notification.
    hasSubscribers = true
    scheduler.flush()

    expect(onFlush).toHaveBeenCalledTimes(1)

    // Subsequent flush() with nothing pending is a no-op.
    scheduler.flush()
    expect(onFlush).toHaveBeenCalledTimes(1)
  })
})
