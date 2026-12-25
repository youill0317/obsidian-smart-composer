import {
  AlertTriangle,
  ChevronDown,
  ChevronUp,
  CopyIcon,
  Info,
  RefreshCw,
} from 'lucide-react'
import { Notice, TAbstractFile, TFile } from 'obsidian'
import {
  forwardRef,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react'

import { ApplyViewState } from '../../ApplyView'
import { useApp } from '../../contexts/app-context'
import {
  DiffBlock,
  DiffSegment,
  HunkDecision,
  createDiffBlocks,
  getHunkDecision,
  getResolvedHunkValue,
  setHunkDecision,
} from '../../utils/chat/diff'
import { readTFileContent } from '../../utils/obsidian'
import { confirmAsync } from '../modals/ConfirmModal'

import {
  ExternalFileStatus,
  assembleDiffContent,
  checkExternalFileStatus,
  executeGuardedApplyWrite,
} from './apply-guards'

export function getDecisionBadgeLabel(
  decision: Exclude<HunkDecision, 'pending'>,
): string {
  switch (decision) {
    case 'accepted':
      return 'Used AI Edit'
    case 'rejected':
      return 'Kept Original'
    case 'both':
      return 'Kept Both'
  }
}

export function getPrimaryActionLabel(
  pendingCount: number,
  isSaving: boolean,
): string {
  if (isSaving) {
    return 'Saving...'
  }
  return pendingCount > 0 ? 'Apply All Remaining' : 'Save Changes'
}

export default function ApplyViewRoot({
  state,
  close,
  onFileRenamed,
}: {
  state: ApplyViewState
  close: () => void
  onFileRenamed?: (file: TFile) => void
}) {
  const [currentDiffIndex, setCurrentDiffIndex] = useState(0)
  const diffBlockRefs = useRef<(HTMLDivElement | null)[]>([])
  const scrollerRef = useRef<HTMLDivElement>(null)

  const app = useApp()

  const [trackedFile, setTrackedFile] = useState<TFile>(state.file)
  const [trackedPath, setTrackedPath] = useState<string>(state.file.path)
  const trackedFileRef = useRef<TFile>(state.file)
  const trackedPathRef = useRef<string>(state.file.path)

  const baseOriginalContentRef = useRef<string>(state.originalContent)

  const [externalStatus, setExternalStatus] =
    useState<ExternalFileStatus>('clean')
  const [isSaving, setIsSaving] = useState(false)
  const isSavingRef = useRef(false)

  const [diff, setDiff] = useState<DiffBlock[]>(() =>
    createDiffBlocks(state.originalContent, state.newContent),
  )

  const modifiedBlockIndices = useMemo(
    () =>
      diff.reduce<number[]>((acc, block, index) => {
        if (block.type === 'modified') {
          acc.push(index)
        }
        return acc
      }, []),
    [diff],
  )

  const pendingBlockIndices = useMemo(
    () =>
      diff.reduce<number[]>((acc, block, index) => {
        if (block.type === 'modified' && getHunkDecision(block) === 'pending') {
          acc.push(index)
        }
        return acc
      }, []),
    [diff],
  )

  const resolvedCount = modifiedBlockIndices.length - pendingBlockIndices.length
  const hasNoChanges = modifiedBlockIndices.length === 0
  const effectiveDiffIndex =
    pendingBlockIndices.length > 0
      ? Math.min(currentDiffIndex, pendingBlockIndices.length - 1)
      : 0

  const scrollToDiffBlock = useCallback(
    (index: number) => {
      if (index >= 0 && index < pendingBlockIndices.length) {
        const element = diffBlockRefs.current[pendingBlockIndices[index]]
        if (element) {
          element.scrollIntoView({ block: 'start' })
          setCurrentDiffIndex(index)
        }
      }
    },
    [pendingBlockIndices],
  )

  const handlePrevDiff = useCallback(() => {
    scrollToDiffBlock(effectiveDiffIndex - 1)
  }, [effectiveDiffIndex, scrollToDiffBlock])

  const handleNextDiff = useCallback(() => {
    scrollToDiffBlock(effectiveDiffIndex + 1)
  }, [effectiveDiffIndex, scrollToDiffBlock])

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

  const performWrite = async (forceOverwrite: boolean) => {
    const newContent = assembleDiffContent(diff)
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
      setExternalStatus('deleted')
      new Notice(
        `Cannot apply changes: "${trackedPathRef.current}" no longer exists in the vault.`,
      )
      return
    }
    if (result.status === 'conflict') {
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
  }

  const handleAccept = async () => {
    await performWrite(false)
  }

  const handleOverwriteAnyway = async () => {
    const confirmed = await confirmAsync(app, {
      title: 'Overwrite external changes?',
      message: `"${trackedPathRef.current}" was modified externally. Overwriting will replace the current file content on disk.`,
      ctaText: 'Overwrite',
    })
    if (!confirmed) return
    await performWrite(true)
  }

  const handleReloadDiff = async () => {
    const existing = app.vault.getAbstractFileByPath(trackedPathRef.current)
    if (!(existing instanceof TFile)) {
      setExternalStatus('deleted')
      new Notice(
        `Cannot reload diff: "${trackedPathRef.current}" no longer exists.`,
      )
      return
    }
    try {
      const latestDiskContent = await readTFileContent(existing, app)
      const proposedContent = assembleDiffContent(diff)
      trackedFileRef.current = existing
      setTrackedFile(existing)
      baseOriginalContentRef.current = latestDiskContent
      setDiff(createDiffBlocks(latestDiskContent, proposedContent))
      setExternalStatus('clean')
      setCurrentDiffIndex(0)
    } catch (error) {
      console.error('Failed to reload diff', error)
      new Notice('Failed to reload the latest file content.')
    }
  }

  const handleCopyProposed = async () => {
    try {
      await navigator.clipboard.writeText(assembleDiffContent(diff))
      new Notice('Copied proposed content to clipboard.')
    } catch (error) {
      console.error('Failed to copy proposed content', error)
      new Notice('Failed to copy proposed content.')
    }
  }

  const handleDiscard = async () => {
    if (resolvedCount > 0) {
      const confirmed = await confirmAsync(app, {
        title: 'Discard review progress?',
        message: `You have reviewed ${resolvedCount} ${resolvedCount === 1 ? 'change' : 'changes'}. Discarding will close this view without saving.`,
        ctaText: 'Discard',
      })
      if (!confirmed) return
    }
    close()
  }

  const updateBlockDecision = useCallback(
    (index: number, decision: HunkDecision) => {
      setDiff((prevDiff) => setHunkDecision(prevDiff, index, decision))
    },
    [],
  )

  const updateCurrentDiffFromScroll = useCallback(() => {
    const scroller = scrollerRef.current
    if (!scroller) return

    const scrollerRect = scroller.getBoundingClientRect()
    const scrollerTop = scrollerRect.top
    const visibleThreshold = 10 // pixels from top to consider element "visible"

    // Find the first visible pending diff block
    for (let i = 0; i < pendingBlockIndices.length; i++) {
      const element = diffBlockRefs.current[pendingBlockIndices[i]]
      if (!element) continue

      const rect = element.getBoundingClientRect()
      const relativeTop = rect.top - scrollerTop

      // If element is visible (slightly below the top of the viewport)
      if (relativeTop >= -visibleThreshold) {
        setCurrentDiffIndex(i)
        break
      }
    }
  }, [pendingBlockIndices])

  useEffect(() => {
    const scroller = scrollerRef.current
    if (!scroller) return

    const handleScroll = () => {
      updateCurrentDiffFromScroll()
    }

    scroller.addEventListener('scroll', handleScroll)
    return () => scroller.removeEventListener('scroll', handleScroll)
  }, [updateCurrentDiffFromScroll])

  useEffect(() => {
    if (pendingBlockIndices.length > 0) {
      scrollToDiffBlock(0)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const hasBanners =
    hasNoChanges ||
    state.truncationWarning !== undefined ||
    externalStatus !== 'clean'

  const primaryActionLabel = getPrimaryActionLabel(
    pendingBlockIndices.length,
    isSaving,
  )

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
                type="button"
                className="clickable-icon"
                onClick={handlePrevDiff}
                disabled={
                  pendingBlockIndices.length === 0 || effectiveDiffIndex <= 0
                }
                aria-label="Previous pending hunk"
              >
                <ChevronUp size={14} />
              </button>
              <span className="smtcmp-diff-pending-count">
                {`${pendingBlockIndices.length} of ${modifiedBlockIndices.length} pending`}
              </span>
              <button
                type="button"
                className="clickable-icon"
                onClick={handleNextDiff}
                disabled={
                  pendingBlockIndices.length === 0 ||
                  effectiveDiffIndex >= pendingBlockIndices.length - 1
                }
                aria-label="Next pending hunk"
              >
                <ChevronDown size={14} />
              </button>
            </div>
            <button
              type="button"
              className="smtcmp-apply-primary-btn"
              aria-label={primaryActionLabel}
              onClick={handleAccept}
              disabled={
                isSaving || externalStatus === 'deleted' || hasNoChanges
              }
            >
              {primaryActionLabel}
            </button>
            <button
              type="button"
              className="smtcmp-apply-secondary-btn"
              aria-label={hasNoChanges ? 'Close apply view' : 'Discard changes'}
              onClick={hasNoChanges ? close : handleDiscard}
            >
              {hasNoChanges ? 'Close' : 'Discard'}
            </button>
          </div>
        </div>
      </div>

      {hasBanners && (
        <div className="smtcmp-apply-banners">
          {hasNoChanges && (
            <div className="smtcmp-apply-banner is-info" role="status">
              <div className="smtcmp-apply-banner-message">
                <Info size={16} />
                <span>No changes to apply</span>
              </div>
              <div className="smtcmp-apply-banner-actions">
                <button
                  type="button"
                  onClick={close}
                  aria-label="Close apply view"
                >
                  Close
                </button>
              </div>
            </div>
          )}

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
                  &ldquo;{trackedPath}&rdquo; was modified externally since this
                  diff was generated.
                </span>
              </div>
              <div className="smtcmp-apply-banner-actions">
                <button
                  type="button"
                  onClick={handleReloadDiff}
                  disabled={isSaving}
                  aria-label="Reload diff"
                >
                  <RefreshCw size={12} />
                  Reload diff
                </button>
                <button
                  type="button"
                  onClick={handleCopyProposed}
                  aria-label="Copy proposed content"
                >
                  <CopyIcon size={12} />
                  Copy proposed
                </button>
                <button
                  type="button"
                  className="mod-warning"
                  onClick={handleOverwriteAnyway}
                  disabled={isSaving}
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
                  type="button"
                  onClick={handleCopyProposed}
                  aria-label="Copy proposed content"
                >
                  <CopyIcon size={12} />
                  Copy proposed
                </button>
                <button
                  type="button"
                  onClick={close}
                  aria-label="Close apply view"
                >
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

                {diff.map((block, index) => (
                  <DiffBlockView
                    key={index}
                    block={block}
                    onDecision={(decision) =>
                      updateBlockDecision(index, decision)
                    }
                    ref={(el) => {
                      diffBlockRefs.current[index] = el
                    }}
                  />
                ))}
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}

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

const DiffBlockView = forwardRef<
  HTMLDivElement,
  {
    block: DiffBlock
    onDecision: (decision: HunkDecision) => void
  }
>(({ block: part, onDecision }, ref) => {
  if (part.type === 'unchanged') {
    return (
      <div className="smtcmp-diff-block smtcmp-diff-block-unchanged">
        <div style={{ width: '100%' }}>{part.value}</div>
      </div>
    )
  }

  const decision = getHunkDecision(part)

  if (decision !== 'pending') {
    const resolvedValue = getResolvedHunkValue(part)
    return (
      <div className="smtcmp-diff-block-container is-resolved" ref={ref}>
        <div className="smtcmp-diff-block-resolved-header">
          <span className="smtcmp-diff-decision-badge">
            {getDecisionBadgeLabel(decision)}
          </span>
          <button
            type="button"
            onClick={() => onDecision('pending')}
            className="smtcmp-diff-action-btn smtcmp-undo"
          >
            Undo
          </button>
        </div>
        <div className="smtcmp-diff-block smtcmp-diff-block-resolved-content">
          {resolvedValue !== undefined ? (
            <div style={{ width: '100%' }}>{resolvedValue}</div>
          ) : (
            <div className="smtcmp-diff-block-removed-note">Lines removed</div>
          )}
        </div>
      </div>
    )
  }

  return (
    <div className="smtcmp-diff-block-container" ref={ref}>
      <div className="smtcmp-diff-block-actions">
        <button
          type="button"
          onClick={() => onDecision('accepted')}
          className="smtcmp-diff-action-btn smtcmp-accept"
        >
          Use AI Edit
        </button>
        <button
          type="button"
          onClick={() => onDecision('rejected')}
          className="smtcmp-diff-action-btn smtcmp-exclude"
        >
          Keep Original
        </button>
        <button
          type="button"
          onClick={() => onDecision('both')}
          className="smtcmp-diff-action-btn smtcmp-both"
        >
          Keep Both
        </button>
      </div>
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
    </div>
  )
})

DiffBlockView.displayName = 'DiffBlockView'
