import {
  AlertTriangle,
  CheckIcon,
  ChevronDown,
  ChevronUp,
  CopyIcon,
  RefreshCw,
  Undo2,
  X,
} from 'lucide-react'
import { Notice, TAbstractFile, TFile, getIcon } from 'obsidian'
import {
  forwardRef,
  memo,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from 'react'

import { ApplyViewState } from '../../ApplyView'
import { useApp } from '../../contexts/app-context'
import { DiffBlock, DiffSegment, createDiffBlocks } from '../../utils/chat/diff'
import { readTFileContent } from '../../utils/obsidian'
import { confirmAsync } from '../modals/ConfirmModal'

import {
  ExternalFileStatus,
  assembleDiffContent,
  checkExternalFileStatus,
  executeGuardedApplyWrite,
} from './apply-guards'

export type ApplyViewActions = {
  prevDiff: () => void
  nextDiff: () => void
  acceptIncoming: () => void
  rejectIncoming: () => void
  undo: () => void
  acceptAll: () => void
  cancel: () => void
}

type DiffUndoSnapshot = {
  diff: DiffBlock[]
  currentDiffIndex: number
}

type ApplyViewRootProps = {
  state: ApplyViewState
  close: () => void
  onFileRenamed?: (file: TFile) => void
}

export const DEFERRED_DIFF_LINE_THRESHOLD = 250
export const DEFERRED_DIFF_CHAR_THRESHOLD = 16_000

function countLines(text: string): number {
  if (text.length === 0) return 0
  let lines = 1
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) === 10) {
      lines += 1
    }
  }
  return lines
}

export function shouldDeferDiff(
  originalContent: string,
  incomingContent: string,
): boolean {
  if (
    originalContent.length + incomingContent.length >=
    DEFERRED_DIFF_CHAR_THRESHOLD
  ) {
    return true
  }
  return (
    countLines(originalContent) >= DEFERRED_DIFF_LINE_THRESHOLD ||
    countLines(incomingContent) >= DEFERRED_DIFF_LINE_THRESHOLD
  )
}

function getModifiedBlockIndices(blocks: DiffBlock[]): number[] {
  return blocks.reduce<number[]>((acc, block, index) => {
    if (block.type !== 'unchanged') {
      acc.push(index)
    }
    return acc
  }, [])
}

const ApplyViewRoot = forwardRef<ApplyViewActions, ApplyViewRootProps>(
  function ApplyViewRoot({ state, close, onFileRenamed }, ref) {
    const hasAcceptIcon = useMemo(() => Boolean(getIcon('check')), [])
    const hasRejectIcon = useMemo(() => Boolean(getIcon('x')), [])
    const [currentDiffIndex, setCurrentDiffIndex] = useState(0)
    const currentDiffIndexRef = useRef(0)
    const diffBlockRefs = useRef<(HTMLDivElement | null)[]>([])
    const scrollerRef = useRef<HTMLDivElement>(null)
    const pendingScrollIndexRef = useRef<number | null>(null)

    const app = useApp()

    const [trackedFile, setTrackedFile] = useState<TFile>(state.file)
    const [trackedPath, setTrackedPath] = useState<string>(state.file.path)
    const trackedFileRef = useRef<TFile>(state.file)
    const trackedPathRef = useRef<string>(state.file.path)

    const baseOriginalContentRef = useRef<string>(state.originalContent)

    const [externalStatus, setExternalStatus] =
      useState<ExternalFileStatus>('clean')
    const externalStatusRef = useRef<ExternalFileStatus>('clean')
    const [isSaving, setIsSaving] = useState(false)
    const isSavingRef = useRef(false)

    const initialShouldDeferRef = useRef<boolean | null>(null)
    if (initialShouldDeferRef.current === null) {
      initialShouldDeferRef.current = shouldDeferDiff(
        state.originalContent,
        state.newContent,
      )
    }
    const initialShouldDefer = initialShouldDeferRef.current

    const [isComputingDiff, setIsComputingDiff] = useState(initialShouldDefer)
    const isComputingDiffRef = useRef(initialShouldDefer)
    const [hasCommittedDiff, setHasCommittedDiff] =
      useState(!initialShouldDefer)
    const hasCommittedDiffRef = useRef(!initialShouldDefer)
    const isMountedRef = useRef(true)
    const diffRequestIdRef = useRef(0)
    const pendingDiffFrameIdRef = useRef<number | null>(null)

    const [diff, setDiff] = useState<DiffBlock[]>(() =>
      initialShouldDefer
        ? []
        : createDiffBlocks(state.originalContent, state.newContent),
    )
    const diffRef = useRef<DiffBlock[]>(diff)
    const [undoStack, setUndoStack] = useState<DiffUndoSnapshot[]>([])
    const undoStackRef = useRef<DiffUndoSnapshot[]>([])

    const modifiedBlockIndices = useMemo(
      () => getModifiedBlockIndices(diff),
      [diff],
    )
    const modifiedBlockIndicesRef = useRef<number[]>(modifiedBlockIndices)

    diffRef.current = diff
    currentDiffIndexRef.current = currentDiffIndex
    modifiedBlockIndicesRef.current = modifiedBlockIndices
    undoStackRef.current = undoStack
    externalStatusRef.current = externalStatus
    isComputingDiffRef.current = isComputingDiff

    const cancelPendingDiffFrame = useCallback(() => {
      if (pendingDiffFrameIdRef.current !== null) {
        if (typeof cancelAnimationFrame === 'function') {
          cancelAnimationFrame(pendingDiffFrameIdRef.current)
        }
        pendingDiffFrameIdRef.current = null
      }
    }, [])

    const scheduleDeferredDiff = useCallback(
      (
        requestId: number,
        originalContent: string,
        incomingContent: string,
        onCommit: (computedDiff: DiffBlock[]) => void,
        onError?: (error: unknown) => void,
      ) => {
        cancelPendingDiffFrame()
        isComputingDiffRef.current = true
        setIsComputingDiff(true)

        const execute = () => {
          pendingDiffFrameIdRef.current = null
          if (!isMountedRef.current || diffRequestIdRef.current !== requestId) {
            return
          }
          try {
            const computedDiff = createDiffBlocks(
              originalContent,
              incomingContent,
            )
            if (
              !isMountedRef.current ||
              diffRequestIdRef.current !== requestId
            ) {
              return
            }
            onCommit(computedDiff)
          } catch (error) {
            if (
              !isMountedRef.current ||
              diffRequestIdRef.current !== requestId
            ) {
              return
            }
            isComputingDiffRef.current = false
            setIsComputingDiff(false)
            onError?.(error)
          }
        }

        if (typeof requestAnimationFrame === 'function') {
          let executedSync = false
          const frameId = requestAnimationFrame(() => {
            executedSync = true
            execute()
          })
          if (!executedSync) {
            pendingDiffFrameIdRef.current = frameId
          }
        } else {
          execute()
        }
      },
      [cancelPendingDiffFrame],
    )

    useEffect(() => {
      isMountedRef.current = true

      if (initialShouldDefer) {
        const requestId = ++diffRequestIdRef.current
        scheduleDeferredDiff(
          requestId,
          state.originalContent,
          state.newContent,
          (computedDiff) => {
            const nextModifiedIndices = getModifiedBlockIndices(computedDiff)
            hasCommittedDiffRef.current = true
            diffRef.current = computedDiff
            modifiedBlockIndicesRef.current = nextModifiedIndices
            currentDiffIndexRef.current = 0
            isComputingDiffRef.current = false
            if (nextModifiedIndices.length > 0) {
              pendingScrollIndexRef.current = 0
            }
            setHasCommittedDiff(true)
            setDiff(computedDiff)
            setCurrentDiffIndex(0)
            setIsComputingDiff(false)
          },
          (error) => {
            console.error('Failed to compute diff', error)
            new Notice('Failed to compute diff.')
          },
        )
      }

      return () => {
        isMountedRef.current = false
        diffRequestIdRef.current += 1
        cancelPendingDiffFrame()
      }
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [])

    const scrollToDiffBlock = useCallback((index: number) => {
      const indices = modifiedBlockIndicesRef.current
      if (index >= 0 && index < indices.length) {
        const element = diffBlockRefs.current[indices[index]]
        if (element) {
          element.scrollIntoView({ block: 'start' })
          currentDiffIndexRef.current = index
          setCurrentDiffIndex(index)
        }
      }
    }, [])

    const handlePrevDiff = useCallback(() => {
      if (isComputingDiffRef.current) return
      scrollToDiffBlock(currentDiffIndexRef.current - 1)
    }, [scrollToDiffBlock])

    const handleNextDiff = useCallback(() => {
      if (isComputingDiffRef.current) return
      scrollToDiffBlock(currentDiffIndexRef.current + 1)
    }, [scrollToDiffBlock])

    // Check if the target note changed or was deleted while the LLM call ran.
    useEffect(() => {
      let cancelled = false
      const checkInitialStatus = async () => {
        try {
          const status = await checkExternalFileStatus({
            app,
            file: trackedFileRef.current,
            originalContent: baseOriginalContentRef.current,
          })
          if (!cancelled) {
            setExternalStatus(status)
          }
        } catch (error) {
          console.error('Failed to check target file status', error)
        }
      }
      void checkInitialStatus()
      return () => {
        cancelled = true
      }
    }, [app])

    // Track external vault edits, deletions, and renames while ApplyView is open.
    useEffect(() => {
      const handleModify = (file: TAbstractFile) => {
        if (isSavingRef.current) return
        if (!(file instanceof TFile)) return
        if (
          file !== trackedFileRef.current &&
          file.path !== trackedPathRef.current
        ) {
          return
        }
        void (async () => {
          try {
            const currentContent = await readTFileContent(file, app)
            setExternalStatus(
              currentContent !== baseOriginalContentRef.current
                ? 'modified'
                : 'clean',
            )
          } catch (error) {
            console.error('Failed to inspect modified file', error)
          }
        })()
      }

      const handleDelete = (file: TAbstractFile) => {
        if (
          file === trackedFileRef.current ||
          file.path === trackedPathRef.current
        ) {
          setExternalStatus('deleted')
        }
      }

      const handleRename = (file: TAbstractFile, oldPath: string) => {
        if (!(file instanceof TFile)) return
        if (
          file === trackedFileRef.current ||
          oldPath === trackedPathRef.current
        ) {
          trackedFileRef.current = file
          trackedPathRef.current = file.path
          setTrackedFile(file)
          setTrackedPath(file.path)
          onFileRenamed?.(file)
        }
      }

      const modifyRef = app.vault.on('modify', handleModify)
      const deleteRef = app.vault.on('delete', handleDelete)
      const renameRef = app.vault.on('rename', handleRename)

      return () => {
        app.vault.offref(modifyRef)
        app.vault.offref(deleteRef)
        app.vault.offref(renameRef)
      }
    }, [app, onFileRenamed])

    const performWrite = useCallback(
      async (forceOverwrite: boolean) => {
        const newContent = assembleDiffContent(diffRef.current)
        setIsSaving(true)
        const result = await executeGuardedApplyWrite({
          app,
          file: trackedFileRef.current,
          originalContent: baseOriginalContentRef.current,
          newContent,
          forceOverwrite,
          lockRef: isSavingRef,
        })
        setIsSaving(false)

        if (result.status === 'locked') {
          return
        }
        if (result.status === 'saved') {
          close()
          return
        }
        if (result.status === 'deleted') {
          externalStatusRef.current = 'deleted'
          setExternalStatus('deleted')
          new Notice(
            `Cannot apply changes: "${trackedPathRef.current}" no longer exists in the vault.`,
          )
          return
        }
        if (result.status === 'conflict') {
          externalStatusRef.current = 'modified'
          setExternalStatus('modified')
          new Notice(
            `The file "${trackedPathRef.current}" changed on disk. Reload the diff, copy the proposed content, or choose Overwrite anyway.`,
          )
          return
        }
        const message =
          result.error instanceof Error ? result.error.message : 'Unknown error'
        console.error('Failed to apply changes to file', result.error)
        new Notice(
          `Failed to save changes to "${trackedPathRef.current}": ${message}`,
        )
      },
      [app, close],
    )

    const handleAccept = useCallback(async () => {
      if (
        isComputingDiffRef.current ||
        !hasCommittedDiffRef.current ||
        isSavingRef.current ||
        externalStatusRef.current === 'deleted'
      ) {
        return
      }
      await performWrite(false)
    }, [performWrite])

    const handleOverwriteAnyway = async () => {
      if (
        isComputingDiffRef.current ||
        !hasCommittedDiffRef.current ||
        isSavingRef.current
      ) {
        return
      }
      const confirmed = await confirmAsync(app, {
        title: 'Overwrite external changes?',
        message: `"${trackedPathRef.current}" was modified externally. Overwriting will replace the current file content on disk.`,
        ctaText: 'Overwrite',
      })
      if (!confirmed) return
      await performWrite(true)
    }

    const handleReloadDiff = async () => {
      if (isSavingRef.current) {
        return
      }
      const existing = app.vault.getAbstractFileByPath(trackedPathRef.current)
      if (!(existing instanceof TFile)) {
        externalStatusRef.current = 'deleted'
        setExternalStatus('deleted')
        new Notice(
          `Cannot reload diff: "${trackedPathRef.current}" no longer exists.`,
        )
        return
      }

      const requestId = ++diffRequestIdRef.current
      cancelPendingDiffFrame()

      const handleReloadError = (error: unknown) => {
        if (isMountedRef.current && diffRequestIdRef.current === requestId) {
          isComputingDiffRef.current = false
          setIsComputingDiff(false)
        }
        console.error('Failed to reload diff', error)
        new Notice('Failed to reload the latest file content.')
      }

      try {
        const latestDiskContent = await readTFileContent(existing, app)
        if (!isMountedRef.current || diffRequestIdRef.current !== requestId) {
          return
        }
        const proposedContent = hasCommittedDiffRef.current
          ? assembleDiffContent(diffRef.current)
          : state.newContent

        const commitReloadedDiff = (reloadedDiff: DiffBlock[]) => {
          const nextModifiedIndices = getModifiedBlockIndices(reloadedDiff)
          hasCommittedDiffRef.current = true
          trackedFileRef.current = existing
          setTrackedFile(existing)
          baseOriginalContentRef.current = latestDiskContent
          diffRef.current = reloadedDiff
          modifiedBlockIndicesRef.current = nextModifiedIndices
          undoStackRef.current = []
          currentDiffIndexRef.current = 0
          externalStatusRef.current = 'clean'
          isComputingDiffRef.current = false
          if (nextModifiedIndices.length > 0) {
            pendingScrollIndexRef.current = 0
          }
          setHasCommittedDiff(true)
          setDiff(reloadedDiff)
          setUndoStack([])
          setExternalStatus('clean')
          setCurrentDiffIndex(0)
          setIsComputingDiff(false)
        }

        if (shouldDeferDiff(latestDiskContent, proposedContent)) {
          scheduleDeferredDiff(
            requestId,
            latestDiskContent,
            proposedContent,
            commitReloadedDiff,
            handleReloadError,
          )
        } else {
          const reloadedDiff = createDiffBlocks(
            latestDiskContent,
            proposedContent,
          )
          commitReloadedDiff(reloadedDiff)
        }
      } catch (error) {
        handleReloadError(error)
      }
    }

    const handleCopyProposed = async () => {
      try {
        const contentToCopy = hasCommittedDiffRef.current
          ? assembleDiffContent(diffRef.current)
          : state.newContent
        await navigator.clipboard.writeText(contentToCopy)
        new Notice('Copied proposed content to clipboard.')
      } catch (error) {
        console.error('Failed to copy proposed content', error)
        new Notice('Failed to copy proposed content.')
      }
    }

    const handleReject = useCallback(() => {
      close()
    }, [close])

    const registerBlockRef = useCallback(
      (index: number, el: HTMLDivElement | null) => {
        diffBlockRefs.current[index] = el
      },
      [],
    )

    useEffect(() => {
      if (diffBlockRefs.current.length > diff.length) {
        diffBlockRefs.current.length = diff.length
      }
    }, [diff.length])

    useEffect(() => {
      const targetIndex = pendingScrollIndexRef.current
      if (targetIndex === null) return
      pendingScrollIndexRef.current = null
      if (targetIndex >= 0 && targetIndex < modifiedBlockIndices.length) {
        const element = diffBlockRefs.current[modifiedBlockIndices[targetIndex]]
        element?.scrollIntoView({ block: 'start' })
      }
    }, [diff, modifiedBlockIndices])

    const applyBlockResolution = useCallback(
      (
        index: number,
        resolver: (
          part: Extract<DiffBlock, { type: 'modified' }>,
        ) => DiffBlock | null,
        shouldScroll = false,
      ) => {
        if (
          isComputingDiffRef.current ||
          isSavingRef.current ||
          externalStatusRef.current === 'deleted'
        ) {
          return
        }

        const prevDiff = diffRef.current
        const currentPart = prevDiff[index]
        if (!currentPart || currentPart.type === 'unchanged') {
          return
        }

        const prevDiffIndex = currentDiffIndexRef.current
        const resolvedPart = resolver(currentPart)
        const nextDiff =
          resolvedPart === null
            ? [...prevDiff.slice(0, index), ...prevDiff.slice(index + 1)]
            : [
                ...prevDiff.slice(0, index),
                resolvedPart,
                ...prevDiff.slice(index + 1),
              ]

        const nextModifiedIndices = getModifiedBlockIndices(nextDiff)
        const nextDiffIndex =
          nextModifiedIndices.length === 0
            ? 0
            : Math.max(
                0,
                Math.min(prevDiffIndex, nextModifiedIndices.length - 1),
              )

        const nextUndoStack: DiffUndoSnapshot[] = [
          ...undoStackRef.current,
          { diff: prevDiff, currentDiffIndex: prevDiffIndex },
        ]

        if (shouldScroll && nextModifiedIndices.length > 0) {
          pendingScrollIndexRef.current = nextDiffIndex
        }

        diffRef.current = nextDiff
        modifiedBlockIndicesRef.current = nextModifiedIndices
        currentDiffIndexRef.current = nextDiffIndex
        undoStackRef.current = nextUndoStack

        setUndoStack(nextUndoStack)
        setDiff(nextDiff)
        setCurrentDiffIndex(nextDiffIndex)
      },
      [],
    )

    const acceptCurrentBlock = useCallback(
      (index: number) => {
        applyBlockResolution(index, (currentPart) => {
          if (!currentPart.originalValue) {
            return null
          }
          return {
            type: 'unchanged',
            value: currentPart.originalValue,
          }
        })
      },
      [applyBlockResolution],
    )

    const acceptIncomingBlock = useCallback(
      (index: number) => {
        applyBlockResolution(index, (currentPart) => {
          if (!currentPart.modifiedValue) {
            return null
          }
          return {
            type: 'unchanged',
            value: currentPart.modifiedValue,
          }
        })
      },
      [applyBlockResolution],
    )

    const acceptBothBlocks = useCallback(
      (index: number) => {
        applyBlockResolution(index, (currentPart) => ({
          type: 'unchanged',
          value: [currentPart.originalValue, currentPart.modifiedValue]
            .filter(Boolean)
            .join('\n'),
        }))
      },
      [applyBlockResolution],
    )

    const handleUndo = useCallback(() => {
      if (
        isComputingDiffRef.current ||
        isSavingRef.current ||
        externalStatusRef.current === 'deleted'
      ) {
        return
      }
      const stack = undoStackRef.current
      if (stack.length === 0) {
        return
      }

      const lastSnapshot = stack[stack.length - 1]
      const nextUndoStack = stack.slice(0, -1)
      const restoredModifiedIndices = getModifiedBlockIndices(lastSnapshot.diff)
      const restoredIndex =
        restoredModifiedIndices.length === 0
          ? 0
          : Math.max(
              0,
              Math.min(
                lastSnapshot.currentDiffIndex,
                restoredModifiedIndices.length - 1,
              ),
            )

      if (restoredModifiedIndices.length > 0) {
        pendingScrollIndexRef.current = restoredIndex
      }

      undoStackRef.current = nextUndoStack
      diffRef.current = lastSnapshot.diff
      modifiedBlockIndicesRef.current = restoredModifiedIndices
      currentDiffIndexRef.current = restoredIndex

      setUndoStack(nextUndoStack)
      setDiff(lastSnapshot.diff)
      setCurrentDiffIndex(restoredIndex)
    }, [])

    const acceptIncomingActiveBlock = useCallback(() => {
      const activeIndex =
        modifiedBlockIndicesRef.current[currentDiffIndexRef.current]
      if (activeIndex === undefined) {
        return
      }
      applyBlockResolution(
        activeIndex,
        (currentPart) => {
          if (!currentPart.modifiedValue) {
            return null
          }
          return {
            type: 'unchanged',
            value: currentPart.modifiedValue,
          }
        },
        true,
      )
    }, [applyBlockResolution])

    const rejectIncomingActiveBlock = useCallback(() => {
      const activeIndex =
        modifiedBlockIndicesRef.current[currentDiffIndexRef.current]
      if (activeIndex === undefined) {
        return
      }
      applyBlockResolution(
        activeIndex,
        (currentPart) => {
          if (!currentPart.originalValue) {
            return null
          }
          return {
            type: 'unchanged',
            value: currentPart.originalValue,
          }
        },
        true,
      )
    }, [applyBlockResolution])

    useImperativeHandle(
      ref,
      () => ({
        prevDiff: handlePrevDiff,
        nextDiff: handleNextDiff,
        acceptIncoming: acceptIncomingActiveBlock,
        rejectIncoming: rejectIncomingActiveBlock,
        undo: handleUndo,
        acceptAll: () => {
          void handleAccept()
        },
        cancel: handleReject,
      }),
      [
        handlePrevDiff,
        handleNextDiff,
        acceptIncomingActiveBlock,
        rejectIncomingActiveBlock,
        handleUndo,
        handleAccept,
        handleReject,
      ],
    )

    const updateCurrentDiffFromScroll = useCallback(() => {
      const scroller = scrollerRef.current
      if (!scroller || modifiedBlockIndices.length === 0) return

      const scrollerRect = scroller.getBoundingClientRect()
      const scrollerTop = scrollerRect.top
      const visibleThreshold = 10 // pixels from top to consider element "visible"

      // Binary search for the first visible diff block
      let low = 0
      let high = modifiedBlockIndices.length - 1
      let firstVisibleIndex = -1

      while (low <= high) {
        const mid = (low + high) >>> 1
        let probe = mid
        let element = diffBlockRefs.current[modifiedBlockIndices[probe]]

        if (!element) {
          // Fall back to scanning nearby mounted refs within [low, high]
          let left = mid - 1
          let right = mid + 1
          while (left >= low || right <= high) {
            if (left >= low) {
              const leftElement =
                diffBlockRefs.current[modifiedBlockIndices[left]]
              if (leftElement) {
                probe = left
                element = leftElement
                break
              }
              left -= 1
            }
            if (right <= high) {
              const rightElement =
                diffBlockRefs.current[modifiedBlockIndices[right]]
              if (rightElement) {
                probe = right
                element = rightElement
                break
              }
              right += 1
            }
          }
          if (!element) {
            break
          }
        }

        const rect = element.getBoundingClientRect()
        const relativeTop = rect.top - scrollerTop

        // If element is visible (slightly below the top of the viewport)
        if (relativeTop >= -visibleThreshold) {
          firstVisibleIndex = probe
          high = probe - 1
        } else {
          low = probe + 1
        }
      }

      if (firstVisibleIndex !== -1) {
        setCurrentDiffIndex((prev) =>
          prev === firstVisibleIndex ? prev : firstVisibleIndex,
        )
      }
    }, [modifiedBlockIndices])

    useEffect(() => {
      const scroller = scrollerRef.current
      if (!scroller) return

      let frameId: number | null = null
      let isScheduled = false

      const handleScroll = () => {
        if (isScheduled) return
        isScheduled = true
        const id = requestAnimationFrame(() => {
          isScheduled = false
          frameId = null
          updateCurrentDiffFromScroll()
        })
        if (isScheduled) {
          frameId = id
        }
      }

      scroller.addEventListener('scroll', handleScroll, { passive: true })
      return () => {
        scroller.removeEventListener('scroll', handleScroll)
        if (frameId !== null && typeof cancelAnimationFrame === 'function') {
          cancelAnimationFrame(frameId)
        }
        isScheduled = false
        frameId = null
      }
    }, [updateCurrentDiffFromScroll])

    useEffect(() => {
      if (modifiedBlockIndices.length > 0) {
        scrollToDiffBlock(0)
      }
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [])

    const hasBanners =
      state.truncationWarning !== undefined || externalStatus !== 'clean'
    const activeModifiedBlockIndex =
      modifiedBlockIndices[currentDiffIndex] ?? -1

    return (
      <div id="smtcmp-apply-view">
        <div className="view-header">
          <div className="view-header-title-container mod-at-start">
            <div className="view-header-title">
              Applying: {trackedFile?.name ?? ''}
            </div>
            <div className="view-actions">
              <div className="smtcmp-diff-navigation">
                <button
                  className="clickable-icon"
                  onClick={handlePrevDiff}
                  disabled={isComputingDiff || currentDiffIndex <= 0}
                  aria-label="Previous diff"
                >
                  <ChevronUp size={14} />
                </button>
                <span>
                  {!isComputingDiff && modifiedBlockIndices.length > 0
                    ? `${currentDiffIndex + 1} of ${modifiedBlockIndices.length}`
                    : '0 of 0'}
                </span>
                <button
                  className="clickable-icon"
                  onClick={handleNextDiff}
                  disabled={
                    isComputingDiff ||
                    currentDiffIndex >= modifiedBlockIndices.length - 1
                  }
                  aria-label="Next diff"
                >
                  <ChevronDown size={14} />
                </button>
              </div>
              <button
                className="clickable-icon view-action"
                aria-label="Undo last hunk decision"
                onClick={handleUndo}
                disabled={
                  isComputingDiff ||
                  undoStack.length === 0 ||
                  isSaving ||
                  externalStatus === 'deleted'
                }
              >
                <Undo2 size={14} />
                Undo
              </button>
              <button
                className="clickable-icon view-action"
                aria-label="Accept changes"
                onClick={handleAccept}
                disabled={
                  isComputingDiff ||
                  !hasCommittedDiff ||
                  isSaving ||
                  externalStatus === 'deleted'
                }
              >
                {hasAcceptIcon && <CheckIcon size={14} />}
                {isSaving ? 'Saving...' : 'Accept'}
              </button>
              <button
                className="clickable-icon view-action"
                aria-label="Cancel apply"
                onClick={handleReject}
              >
                {hasRejectIcon && <X size={14} />}
                Cancel
              </button>
            </div>
          </div>
        </div>

        {hasBanners && (
          <div className="smtcmp-apply-banners">
            {state.truncationWarning && (
              <div className="smtcmp-apply-banner is-warning" role="alert">
                <div className="smtcmp-apply-banner-message">
                  <AlertTriangle size={16} />
                  <span>{state.truncationWarning.message}</span>
                </div>
              </div>
            )}

            {externalStatus === 'modified' && (
              <div className="smtcmp-apply-banner is-warning" role="alert">
                <div className="smtcmp-apply-banner-message">
                  <AlertTriangle size={16} />
                  <span>
                    &ldquo;{trackedPath}&rdquo; was modified externally since
                    this diff was generated.
                  </span>
                </div>
                <div className="smtcmp-apply-banner-actions">
                  <button
                    onClick={handleReloadDiff}
                    disabled={isSaving || isComputingDiff}
                    aria-label="Reload diff"
                  >
                    <RefreshCw size={12} />
                    Reload diff
                  </button>
                  <button
                    onClick={handleCopyProposed}
                    aria-label="Copy proposed content"
                  >
                    <CopyIcon size={12} />
                    Copy proposed
                  </button>
                  <button
                    className="mod-warning"
                    onClick={handleOverwriteAnyway}
                    disabled={isSaving || isComputingDiff || !hasCommittedDiff}
                    aria-label="Overwrite anyway"
                  >
                    Overwrite anyway
                  </button>
                </div>
              </div>
            )}

            {externalStatus === 'deleted' && (
              <div className="smtcmp-apply-banner is-error" role="alert">
                <div className="smtcmp-apply-banner-message">
                  <AlertTriangle size={16} />
                  <span>
                    &ldquo;{trackedPath}&rdquo; was deleted from the vault.
                  </span>
                </div>
                <div className="smtcmp-apply-banner-actions">
                  <button
                    onClick={handleCopyProposed}
                    aria-label="Copy proposed content"
                  >
                    <CopyIcon size={12} />
                    Copy proposed
                  </button>
                  <button onClick={handleReject} aria-label="Close apply view">
                    Close
                  </button>
                </div>
              </div>
            )}
          </div>
        )}

        <div className="view-content">
          <div className="markdown-source-view cm-s-obsidian mod-cm6 node-insert-event is-readable-line-width is-live-preview is-folding show-properties">
            <div className="cm-editor">
              <div className="cm-scroller" ref={scrollerRef}>
                <div className="cm-sizer">
                  <div className="smtcmp-inline-title">
                    {trackedFile?.name
                      ? trackedFile.name.replace(/\.[^/.]+$/, '')
                      : ''}
                  </div>

                  {isComputingDiff ? (
                    <div
                      className="smtcmp-diff-block"
                      role="status"
                      aria-live="polite"
                    >
                      Computing diff...
                    </div>
                  ) : (
                    diff.map((block, index) => (
                      <DiffBlockView
                        key={index}
                        index={index}
                        block={block}
                        isActive={
                          block.type === 'modified' &&
                          index === activeModifiedBlockIndex
                        }
                        onAcceptIncoming={acceptIncomingBlock}
                        onAcceptCurrent={acceptCurrentBlock}
                        onAcceptBoth={acceptBothBlocks}
                        onRegisterRef={registerBlockRef}
                      />
                    ))
                  )}
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    )
  },
)

ApplyViewRoot.displayName = 'ApplyViewRoot'

export default ApplyViewRoot

function renderDiffContent(
  value: string,
  segments: DiffSegment[] | undefined,
  highlightClassName: string,
) {
  if (!segments || segments.length === 0) {
    return value
  }
  return segments.map((segment, index) =>
    segment.changed ? (
      <span key={index} className={highlightClassName}>
        {segment.value}
      </span>
    ) : (
      <span key={index}>{segment.value}</span>
    ),
  )
}

type DiffBlockViewProps = {
  index: number
  block: DiffBlock
  isActive: boolean
  onAcceptIncoming: (index: number) => void
  onAcceptCurrent: (index: number) => void
  onAcceptBoth: (index: number) => void
  onRegisterRef: (index: number, el: HTMLDivElement | null) => void
}

const DiffBlockView = memo(function DiffBlockView({
  index,
  block: part,
  isActive,
  onAcceptIncoming,
  onAcceptCurrent,
  onAcceptBoth,
  onRegisterRef,
}: DiffBlockViewProps) {
  const handleRef = useCallback(
    (el: HTMLDivElement | null) => {
      onRegisterRef(index, el)
    },
    [index, onRegisterRef],
  )

  const handleAcceptIncoming = useCallback(() => {
    onAcceptIncoming(index)
  }, [index, onAcceptIncoming])

  const handleAcceptCurrent = useCallback(() => {
    onAcceptCurrent(index)
  }, [index, onAcceptCurrent])

  const handleAcceptBoth = useCallback(() => {
    onAcceptBoth(index)
  }, [index, onAcceptBoth])

  if (part.type === 'unchanged') {
    return (
      <div className="smtcmp-diff-block">
        <div style={{ width: '100%' }}>{part.value}</div>
      </div>
    )
  } else if (part.type === 'modified') {
    return (
      <div
        className={`smtcmp-diff-block-container${isActive ? ' is-active' : ''}`}
        ref={handleRef}
      >
        {part.originalValue && part.originalValue.length > 0 && (
          <div className="smtcmp-diff-block removed">
            <div style={{ width: '100%' }}>
              {renderDiffContent(
                part.originalValue,
                part.originalSegments,
                'smtcmp-diff-inline-removed',
              )}
            </div>
          </div>
        )}
        {part.modifiedValue && part.modifiedValue.length > 0 && (
          <div className="smtcmp-diff-block added">
            <div style={{ width: '100%' }}>
              {renderDiffContent(
                part.modifiedValue,
                part.modifiedSegments,
                'smtcmp-diff-inline-added',
              )}
            </div>
          </div>
        )}
        <div className="smtcmp-diff-block-actions">
          <button onClick={handleAcceptIncoming} className="smtcmp-accept">
            Accept Incoming
          </button>
          <button onClick={handleAcceptCurrent} className="smtcmp-exclude">
            Accept Current
          </button>
          <button onClick={handleAcceptBoth}>Accept Both</button>
        </div>
      </div>
    )
  }
  return null
})

DiffBlockView.displayName = 'DiffBlockView'
