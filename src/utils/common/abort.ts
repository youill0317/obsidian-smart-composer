export function createAbortError(message = 'Operation aborted'): Error {
  const error = new Error(message)
  error.name = 'AbortError'
  return error
}

export function isAbortError(error: unknown, signal?: AbortSignal): boolean {
  if (signal?.aborted) {
    return true
  }
  if (!error || typeof error !== 'object') {
    return false
  }
  const name = (error as { name?: unknown }).name
  return name === 'AbortError' || name === 'APIUserAbortError'
}

export function waitForAbortableDelay(
  delayMs: number,
  signal?: AbortSignal,
): Promise<void> {
  if (signal?.aborted) {
    return Promise.reject(createAbortError())
  }
  if (delayMs <= 0) {
    return Promise.resolve()
  }

  return new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timerId)
      reject(createAbortError())
    }

    const timerId = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, delayMs)

    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

export function combineAbortSignals(signals: (AbortSignal | undefined)[]): {
  signal?: AbortSignal
  cleanup: () => void
} {
  const activeSignals = signals.filter(
    (signal): signal is AbortSignal => signal !== undefined,
  )
  if (activeSignals.length === 0) {
    return { signal: undefined, cleanup: () => {} }
  }
  if (activeSignals.length === 1) {
    return { signal: activeSignals[0], cleanup: () => {} }
  }

  if (typeof AbortSignal.any === 'function') {
    return {
      signal: AbortSignal.any(activeSignals),
      cleanup: () => {},
    }
  }

  const controller = new AbortController()
  const listeners: (() => void)[] = []

  const cleanup = () => {
    for (const remove of listeners) {
      remove()
    }
    listeners.length = 0
  }

  for (const signal of activeSignals) {
    if (signal.aborted) {
      controller.abort(signal.reason)
      cleanup()
      return { signal: controller.signal, cleanup }
    }
    const onAbort = () => {
      controller.abort(signal.reason)
      cleanup()
    }
    signal.addEventListener('abort', onAbort, { once: true })
    listeners.push(() => signal.removeEventListener('abort', onAbort))
  }

  return { signal: controller.signal, cleanup }
}
