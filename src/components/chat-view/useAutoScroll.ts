import { useCallback, useEffect, useRef } from 'react'

const PROGRAMMATIC_SCROLL_DEBOUNCE_MS = 50
const SCROLL_AWAY_FROM_BOTTOM_THRESHOLD = 20

type UseAutoScrollProps = {
  scrollContainerRef: React.RefObject<HTMLElement>
}

export function useAutoScroll({ scrollContainerRef }: UseAutoScrollProps) {
  const preventAutoScrollRef = useRef(false)
  const lastProgrammaticScrollRef = useRef<number>(0)
  const pendingScrollFrameRef = useRef<number | null>(null)
  const isScrollScheduledRef = useRef(false)

  const cancelPendingScroll = useCallback(() => {
    if (
      pendingScrollFrameRef.current !== null &&
      typeof cancelAnimationFrame === 'function'
    ) {
      cancelAnimationFrame(pendingScrollFrameRef.current)
    }
    pendingScrollFrameRef.current = null
    isScrollScheduledRef.current = false
  }, [])

  useEffect(() => cancelPendingScroll, [cancelPendingScroll])

  useEffect(() => {
    const scrollContainer = scrollContainerRef.current
    if (!scrollContainer) return

    const handleScroll = () => {
      // If the scroll event happened very close to our programmatic scroll, ignore it
      if (
        Date.now() - lastProgrammaticScrollRef.current <
        PROGRAMMATIC_SCROLL_DEBOUNCE_MS
      ) {
        return
      }

      preventAutoScrollRef.current =
        scrollContainer.scrollHeight -
          scrollContainer.scrollTop -
          scrollContainer.clientHeight >
        SCROLL_AWAY_FROM_BOTTOM_THRESHOLD
    }

    scrollContainer.addEventListener('scroll', handleScroll)
    return () => scrollContainer.removeEventListener('scroll', handleScroll)
  }, [scrollContainerRef])

  const scrollToBottom = useCallback(() => {
    if (scrollContainerRef.current) {
      const scrollContainer = scrollContainerRef.current
      const scrollHeight = scrollContainer.scrollHeight
      if (scrollContainer.scrollTop !== scrollHeight) {
        lastProgrammaticScrollRef.current = Date.now()
        scrollContainer.scrollTop = scrollHeight
      }
    }
  }, [scrollContainerRef])

  // Auto-scrolls to bottom only if the scroll position is near the bottom
  const autoScrollToBottom = useCallback(() => {
    if (preventAutoScrollRef.current || isScrollScheduledRef.current) return
    if (typeof requestAnimationFrame !== 'function') {
      scrollToBottom()
      return
    }
    isScrollScheduledRef.current = true
    const frameId = requestAnimationFrame(() => {
      pendingScrollFrameRef.current = null
      isScrollScheduledRef.current = false
      if (!preventAutoScrollRef.current) {
        scrollToBottom()
      }
    })
    if (isScrollScheduledRef.current) {
      pendingScrollFrameRef.current = frameId
    }
  }, [scrollToBottom])

  // Forces scroll to bottom regardless of current position
  const forceScrollToBottom = useCallback(() => {
    preventAutoScrollRef.current = false
    cancelPendingScroll()
    scrollToBottom()
  }, [cancelPendingScroll, scrollToBottom])

  return {
    autoScrollToBottom,
    forceScrollToBottom,
  }
}
