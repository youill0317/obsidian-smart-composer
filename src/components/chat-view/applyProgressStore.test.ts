import { ApplyProgressStore } from './applyProgressStore'

describe('ApplyProgressStore', () => {
  const originalRaf = globalThis.requestAnimationFrame
  const originalCancelRaf = globalThis.cancelAnimationFrame

  afterEach(() => {
    jest.useRealTimers()
    jest.restoreAllMocks()
    globalThis.requestAnimationFrame = originalRaf
    globalThis.cancelAnimationFrame = originalCancelRaf
  })

  it('coalesces multiple writes within a single animation frame into one notification with the latest value', () => {
    const callbacks = new Map<number, FrameRequestCallback>()
    let nextId = 1
    globalThis.requestAnimationFrame = jest.fn((cb: FrameRequestCallback) => {
      const id = nextId++
      callbacks.set(id, cb)
      return id
    })
    globalThis.cancelAnimationFrame = jest.fn((id: number) => {
      callbacks.delete(id)
    })

    const store = new ApplyProgressStore()
    const listener = jest.fn()
    store.subscribe(listener)

    for (let i = 1; i <= 100; i++) {
      store.setCharsReceived(i * 10)
    }

    expect(store.getSnapshot()).toBe(1000)
    expect(listener).not.toHaveBeenCalled()
    expect(globalThis.requestAnimationFrame).toHaveBeenCalledTimes(1)

    for (const [id, cb] of Array.from(callbacks.entries())) {
      callbacks.delete(id)
      cb(16)
    }

    expect(listener).toHaveBeenCalledTimes(1)
    expect(store.getSnapshot()).toBe(1000)

    // Subsequent frame schedules a new rAF and notifies once more.
    store.setCharsReceived(1200)
    store.setCharsReceived(1500)
    expect(globalThis.requestAnimationFrame).toHaveBeenCalledTimes(2)
    expect(listener).toHaveBeenCalledTimes(1)

    for (const [id, cb] of Array.from(callbacks.entries())) {
      callbacks.delete(id)
      cb(32)
    }

    expect(listener).toHaveBeenCalledTimes(2)
    expect(store.getSnapshot()).toBe(1500)
  })

  it('falls back to a 16ms setTimeout when requestAnimationFrame is unavailable', () => {
    jest.useFakeTimers()
    ;(
      globalThis as unknown as { requestAnimationFrame?: unknown }
    ).requestAnimationFrame = undefined
    ;(
      globalThis as unknown as { cancelAnimationFrame?: unknown }
    ).cancelAnimationFrame = undefined

    const store = new ApplyProgressStore()
    const listener = jest.fn()
    store.subscribe(listener)

    store.setCharsReceived(25)
    store.setCharsReceived(50)
    store.setCharsReceived(75)

    expect(listener).not.toHaveBeenCalled()
    expect(jest.getTimerCount()).toBe(1)

    jest.advanceTimersByTime(15)
    expect(listener).not.toHaveBeenCalled()

    jest.advanceTimersByTime(1)
    expect(listener).toHaveBeenCalledTimes(1)
    expect(store.getSnapshot()).toBe(75)
  })

  it('cancels pending frames and resets to zero on reset() without late notifications', () => {
    const callbacks = new Map<number, FrameRequestCallback>()
    let nextId = 1
    globalThis.requestAnimationFrame = jest.fn((cb: FrameRequestCallback) => {
      const id = nextId++
      callbacks.set(id, cb)
      return id
    })
    globalThis.cancelAnimationFrame = jest.fn((id: number) => {
      callbacks.delete(id)
    })

    const store = new ApplyProgressStore()
    const listener = jest.fn()
    store.subscribe(listener)

    store.setCharsReceived(400)
    expect(callbacks.size).toBe(1)

    store.reset()

    expect(globalThis.cancelAnimationFrame).toHaveBeenCalledWith(1)
    expect(callbacks.size).toBe(0)
    expect(store.getSnapshot()).toBe(0)
    expect(listener).toHaveBeenCalledTimes(1)

    // Calling reset again when already 0 does not re-notify.
    store.reset()
    expect(listener).toHaveBeenCalledTimes(1)
  })

  it('cancels pending timers and clears subscribers on dispose() with zero notifications', () => {
    jest.useFakeTimers()
    ;(
      globalThis as unknown as { requestAnimationFrame?: unknown }
    ).requestAnimationFrame = undefined

    const store = new ApplyProgressStore()
    const listener = jest.fn()
    store.subscribe(listener)

    store.setCharsReceived(500)
    expect(jest.getTimerCount()).toBe(1)

    store.dispose()

    expect(jest.getTimerCount()).toBe(0)
    expect(store.getSnapshot()).toBe(0)
    expect(listener).not.toHaveBeenCalled()

    jest.advanceTimersByTime(100)
    expect(listener).not.toHaveBeenCalled()
  })

  it('cancels pending frames when the last subscriber unsubscribes while preserving snapshot', () => {
    const callbacks = new Map<number, FrameRequestCallback>()
    let nextId = 1
    globalThis.requestAnimationFrame = jest.fn((cb: FrameRequestCallback) => {
      const id = nextId++
      callbacks.set(id, cb)
      return id
    })
    globalThis.cancelAnimationFrame = jest.fn((id: number) => {
      callbacks.delete(id)
    })

    const store = new ApplyProgressStore()
    const listener = jest.fn()
    const unsubscribe = store.subscribe(listener)

    store.setCharsReceived(321)
    expect(callbacks.size).toBe(1)

    unsubscribe()

    expect(globalThis.cancelAnimationFrame).toHaveBeenCalledWith(1)
    expect(callbacks.size).toBe(0)
    expect(store.getSnapshot()).toBe(321)
    expect(listener).not.toHaveBeenCalled()
  })
})
