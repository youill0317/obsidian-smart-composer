import { useCallback, useEffect, useRef, useState } from 'react'

export const SCROLL_AWAY_FROM_BOTTOM_THRESHOLD = 20

const UPWARD_SCROLL_KEYS = new Set(['ArrowUp', 'PageUp', 'Home'])

function getMaxScrollTop(scrollContainer: HTMLElement): number {
  return Math.max(
    0,
    scrollContainer.scrollHeight - scrollContainer.clientHeight,
  )
}

function getDistanceFromBottom(scrollContainer: HTMLElement): number {
  return Math.max(
    0,
    scrollContainer.scrollHeight -
      scrollContainer.scrollTop -
      scrollContainer.clientHeight,
  )
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!target || typeof target !== 'object') return false
  const element = target as {
    tagName?: string
    isContentEditable?: boolean
  }
  const tagName = element.tagName?.toUpperCase()
  return (
    tagName === 'INPUT' ||
    tagName === 'TEXTAREA' ||
    tagName === 'SELECT' ||
    Boolean(element.isContentEditable)
  )
}

type UseAutoScrollProps = {
  scrollContainerRef: React.RefObject<HTMLElement>
}

export function useAutoScroll({ scrollContainerRef }: UseAutoScrollProps) {
  const preventAutoScrollRef = useRef(false)
  const lastScrollTopRef = useRef(0)
  const programmaticScrollTargetRef = useRef<number | null>(null)
  const rafIdRef = useRef<number | null>(null)
  const touchStartYRef = useRef<number | null>(null)
  const isScrolledAwayRef = useRef(false)
  const [isScrolledAway, setIsScrolledAway] = useState(false)

  const updateIsScrolledAway = useCallback((nextValue: boolean) => {
    if (isScrolledAwayRef.current !== nextValue) {
      isScrolledAwayRef.current = nextValue
      setIsScrolledAway(nextValue)
    }
  }, [])

  const cancelScheduledScroll = useCallback(() => {
    if (rafIdRef.current !== null) {
      if (typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(rafIdRef.current)
      }
      rafIdRef.current = null
    }
  }, [])

  useEffect(() => cancelScheduledScroll, [cancelScheduledScroll])

  useEffect(() => {
    const scrollContainer = scrollContainerRef.current
    if (!scrollContainer) return

    lastScrollTopRef.current = scrollContainer.scrollTop

    const pauseAutoScrollForUserIntent = () => {
      if (getMaxScrollTop(scrollContainer) <= 0) return
      cancelScheduledScroll()
      programmaticScrollTargetRef.current = null
      preventAutoScrollRef.current = true
    }

    const handleWheel = (event: WheelEvent) => {
      if (event.deltaY < 0) {
        pauseAutoScrollForUserIntent()
      }
    }

    const handleTouchStart = (event: TouchEvent) => {
      touchStartYRef.current = event.touches?.[0]?.clientY ?? null
    }

    const handleTouchMove = (event: TouchEvent) => {
      const currentY = event.touches?.[0]?.clientY
      if (currentY === undefined) return
      if (
        touchStartYRef.current !== null &&
        currentY > touchStartYRef.current
      ) {
        pauseAutoScrollForUserIntent()
      }
      touchStartYRef.current = currentY
    }

    const handleTouchEnd = () => {
      touchStartYRef.current = null
    }

    const handleKeyDown = (event: KeyboardEvent) => {
      if (isEditableTarget(event.target)) return
      if (
        UPWARD_SCROLL_KEYS.has(event.key) ||
        (event.key === ' ' && event.shiftKey)
      ) {
        pauseAutoScrollForUserIntent()
      }
    }

    const handleScroll = () => {
      const currentScrollTop = scrollContainer.scrollTop
      const prevScrollTop = lastScrollTopRef.current
      lastScrollTopRef.current = currentScrollTop

      const scrolledUp = currentScrollTop < prevScrollTop
      const isExpectedProgrammaticScroll =
        programmaticScrollTargetRef.current !== null &&
        !scrolledUp &&
        Math.abs(currentScrollTop - programmaticScrollTargetRef.current) <= 1

      if (isExpectedProgrammaticScroll) {
        programmaticScrollTargetRef.current = null
        return
      }

      programmaticScrollTargetRef.current = null

      const isAway =
        getDistanceFromBottom(scrollContainer) >
        SCROLL_AWAY_FROM_BOTTOM_THRESHOLD

      if (scrolledUp) {
        cancelScheduledScroll()
        preventAutoScrollRef.current = true
        updateIsScrolledAway(isAway)
        return
      }

      preventAutoScrollRef.current = isAway
      updateIsScrolledAway(isAway)
    }

    scrollContainer.addEventListener('scroll', handleScroll, { passive: true })
    scrollContainer.addEventListener('wheel', handleWheel, { passive: true })
    scrollContainer.addEventListener('touchstart', handleTouchStart, {
      passive: true,
    })
    scrollContainer.addEventListener('touchmove', handleTouchMove, {
      passive: true,
    })
    scrollContainer.addEventListener('touchend', handleTouchEnd, {
      passive: true,
    })
    scrollContainer.addEventListener('touchcancel', handleTouchEnd, {
      passive: true,
    })
    scrollContainer.addEventListener('keydown', handleKeyDown)

    return () => {
      cancelScheduledScroll()
      scrollContainer.removeEventListener('scroll', handleScroll)
      scrollContainer.removeEventListener('wheel', handleWheel)
      scrollContainer.removeEventListener('touchstart', handleTouchStart)
      scrollContainer.removeEventListener('touchmove', handleTouchMove)
      scrollContainer.removeEventListener('touchend', handleTouchEnd)
      scrollContainer.removeEventListener('touchcancel', handleTouchEnd)
      scrollContainer.removeEventListener('keydown', handleKeyDown)
    }
  }, [cancelScheduledScroll, scrollContainerRef, updateIsScrolledAway])

  const scrollToBottom = useCallback(() => {
    const scrollContainer = scrollContainerRef.current
    if (!scrollContainer) return

    const targetScrollTop = getMaxScrollTop(scrollContainer)
    if (scrollContainer.scrollTop !== targetScrollTop) {
      programmaticScrollTargetRef.current = targetScrollTop
      scrollContainer.scrollTop = targetScrollTop
      lastScrollTopRef.current = scrollContainer.scrollTop
    }
  }, [scrollContainerRef])

  // Auto-scrolls to bottom only if the user has not scrolled away, coalesced per animation frame
  const autoScrollToBottom = useCallback(() => {
    if (preventAutoScrollRef.current) {
      const scrollContainer = scrollContainerRef.current
      if (scrollContainer) {
        updateIsScrolledAway(
          getDistanceFromBottom(scrollContainer) >
            SCROLL_AWAY_FROM_BOTTOM_THRESHOLD,
        )
      }
      return
    }

    if (rafIdRef.current !== null) {
      return
    }

    if (typeof requestAnimationFrame !== 'function') {
      scrollToBottom()
      return
    }

    let didRun = false
    const rafId = requestAnimationFrame(() => {
      didRun = true
      rafIdRef.current = null
      if (!preventAutoScrollRef.current) {
        scrollToBottom()
      }
    })
    if (!didRun) {
      rafIdRef.current = rafId
    }
  }, [scrollContainerRef, scrollToBottom, updateIsScrolledAway])

  // Forces scroll to bottom regardless of current position
  const forceScrollToBottom = useCallback(() => {
    cancelScheduledScroll()
    preventAutoScrollRef.current = false
    updateIsScrolledAway(false)
    scrollToBottom()
  }, [cancelScheduledScroll, scrollToBottom, updateIsScrolledAway])

  // Resets scroll state when clearing or starting a new conversation
  const resetAutoScroll = useCallback(() => {
    cancelScheduledScroll()
    preventAutoScrollRef.current = false
    programmaticScrollTargetRef.current = null
    lastScrollTopRef.current = 0
    updateIsScrolledAway(false)
  }, [cancelScheduledScroll, updateIsScrolledAway])

  // Adjusts scrollTop after older messages are prepended above the viewport
  // so the visible message stays anchored without hijacking scroll to the bottom.
  const preserveScrollPositionOnPrepend = useCallback(
    (prevScrollTop: number, heightDelta: number) => {
      const scrollContainer = scrollContainerRef.current
      if (!scrollContainer || heightDelta <= 0) return

      cancelScheduledScroll()
      const nextScrollTop = Math.min(
        getMaxScrollTop(scrollContainer),
        prevScrollTop + heightDelta,
      )
      if (scrollContainer.scrollTop !== nextScrollTop) {
        programmaticScrollTargetRef.current = nextScrollTop
        scrollContainer.scrollTop = nextScrollTop
        lastScrollTopRef.current = scrollContainer.scrollTop
      }
      const isAway =
        getDistanceFromBottom(scrollContainer) >
        SCROLL_AWAY_FROM_BOTTOM_THRESHOLD
      if (isAway) {
        preventAutoScrollRef.current = true
      }
      updateIsScrolledAway(isAway)
    },
    [cancelScheduledScroll, scrollContainerRef, updateIsScrolledAway],
  )

  return {
    autoScrollToBottom,
    forceScrollToBottom,
    resetAutoScroll,
    preserveScrollPositionOnPrepend,
    isScrolledAway,
  }
}
