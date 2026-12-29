import { useCallback, useMemo, useRef } from 'react'

export type CancellableRequestHandle = {
  signal: AbortSignal
  isCurrent: () => boolean
  /**
   * Clears the active slot if this handle still owns it.
   * Returns true when this handle was the active request and cleared the slot.
   */
  finish: () => boolean
}

export type CancellableRequest = {
  start: () => CancellableRequestHandle
  cancel: () => void
  isActive: () => boolean
}

export function useCancellableRequest(): CancellableRequest {
  const activeRef = useRef<{
    id: number
    controller: AbortController
  } | null>(null)
  const nextIdRef = useRef(0)

  const cancel = useCallback(() => {
    if (activeRef.current) {
      activeRef.current.controller.abort()
      activeRef.current = null
    }
  }, [])

  const start = useCallback((): CancellableRequestHandle => {
    if (activeRef.current) {
      activeRef.current.controller.abort()
    }
    const controller = new AbortController()
    const id = ++nextIdRef.current
    activeRef.current = { id, controller }

    return {
      signal: controller.signal,
      isCurrent: () =>
        activeRef.current?.id === id && !controller.signal.aborted,
      finish: () => {
        if (activeRef.current?.id !== id) {
          return false
        }
        activeRef.current = null
        return true
      },
    }
  }, [])

  const isActive = useCallback(
    () =>
      activeRef.current !== null &&
      !activeRef.current.controller.signal.aborted,
    [],
  )

  return useMemo(
    () => ({
      start,
      cancel,
      isActive,
    }),
    [start, cancel, isActive],
  )
}
