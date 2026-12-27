import { App, Notice, TFile, WorkspaceLeaf } from 'obsidian'

import { ErrorModal } from '../../components/modals/ErrorModal'
import { isAbortError } from '../../utils/chat/apply'
import { openMarkdownFile } from '../../utils/obsidian'

import { OcrConvertFileOptions, OcrConvertFileResult } from './ocrConverter'
import { OcrConfigurationError } from './ocrErrors'

export const MAX_OCR_SUMMARY_LINKS = 3

type OcrConverterLike = {
  convertFile: (
    pdf: TFile,
    options?: OcrConvertFileOptions,
  ) => Promise<OcrConvertFileResult | TFile | null>
  validateConfiguration?: () => void
}

type PendingOcrReview = {
  targetPath: string
  leaf?: WorkspaceLeaf
}

function isOcrConvertFileResult(
  result: OcrConvertFileResult | TFile | null,
): result is OcrConvertFileResult {
  return (
    result !== null &&
    typeof result === 'object' &&
    'status' in result &&
    (result.status === 'saved' ||
      result.status === 'pending-review' ||
      result.status === 'skipped')
  )
}

function normalizeConvertResult(
  result: OcrConvertFileResult | TFile | null,
): OcrConvertFileResult {
  if (isOcrConvertFileResult(result)) {
    return result
  }
  if (result) {
    return { status: 'saved', file: result }
  }
  return { status: 'skipped', reason: 'already-in-flight' }
}

type ActiveOcrBatch = {
  total: number
  currentIndex: number
  currentStatus: string
  cancelled: boolean
  abortController: AbortController
  notice?: Notice
  render: () => void
}

function getNoticeDocument(notice?: Notice | null): Document | null {
  return (
    notice?.messageEl?.ownerDocument ??
    (typeof document !== 'undefined' ? document : null)
  )
}

/**
 * Coordinates single and multi-PDF OCR conversions with a non-blocking
 * interactive progress Notice, in-flight and queued-file cancellation, and
 * clickable result links.
 */
export class OcrBatchController {
  private activeBatches = new Set<ActiveOcrBatch>()

  constructor(
    private readonly app: App,
    private readonly converter: OcrConverterLike,
  ) {}

  hasActiveBatchToCancel(): boolean {
    for (const batch of this.activeBatches) {
      if (!batch.cancelled) {
        return true
      }
    }
    return false
  }

  cancelRemaining(): boolean {
    let cancelledAny = false
    for (const batch of this.activeBatches) {
      if (!batch.cancelled) {
        batch.cancelled = true
        batch.abortController.abort()
        batch.render()
        cancelledAny = true
      }
    }
    return cancelledAny
  }

  async convertPdfs(pdfs: TFile[]): Promise<void> {
    if (pdfs.length === 0) return

    // Preserve lightweight single-PDF behavior while tracking abortable runs.
    if (pdfs.length === 1) {
      const pdf = pdfs[0]
      const abortController = new AbortController()
      const batch: ActiveOcrBatch = {
        total: 1,
        currentIndex: 1,
        currentStatus: `Preparing ${pdf.name}...`,
        cancelled: false,
        abortController,
        render: () => {},
      }
      this.activeBatches.add(batch)
      try {
        const result = normalizeConvertResult(
          await this.converter.convertFile(pdf, {
            signal: abortController.signal,
          }),
        )
        if (result.status === 'saved') {
          try {
            await this.app.workspace.getLeaf('tab').openFile(result.file)
          } catch (error) {
            console.error(`Failed to open ${result.file.path}`, error)
          }
        }
      } catch (error) {
        if (!isAbortError(error)) {
          // The converter already showed a Notice.
          console.error(`OCR conversion failed for ${pdf.path}`, error)
        }
      } finally {
        this.activeBatches.delete(batch)
      }
      return
    }

    try {
      this.converter.validateConfiguration?.()
    } catch (error) {
      if (error instanceof OcrConfigurationError) {
        this.openConfigurationErrorModal(error)
        console.error('OCR batch preflight validation failed', error)
        return
      }
      throw error
    }

    const notice = new Notice('', 0)
    const abortController = new AbortController()
    const batch: ActiveOcrBatch = {
      total: pdfs.length,
      currentIndex: 1,
      currentStatus: `Preparing ${pdfs[0].name}...`,
      cancelled: false,
      abortController,
      notice,
      render: () => this.renderProgressNotice(batch),
    }

    this.activeBatches.add(batch)
    const convertedFiles: TFile[] = []
    const pendingReviews: PendingOcrReview[] = []
    let batchFinished = false
    let processedCount = 0
    let configurationError: OcrConfigurationError | null = null

    try {
      for (let i = 0; i < pdfs.length; i++) {
        if (batch.cancelled) break

        const pdf = pdfs[i]
        batch.currentIndex = i + 1
        batch.currentStatus = `Preparing ${pdf.name}...`
        batch.render()

        let pendingEntry: PendingOcrReview | null = null
        let committedDuringRun = false

        try {
          const result = normalizeConvertResult(
            await this.converter.convertFile(pdf, {
              onStatus: (message) => {
                batch.currentStatus = message
                batch.render()
              },
              suppressCompletionNotice: true,
              suppressConfigurationErrorModal: true,
              signal: abortController.signal,
              onReviewCommitted: (savedFile) => {
                if (batchFinished) return
                committedDuringRun = true
                if (pendingEntry) {
                  const index = pendingReviews.indexOf(pendingEntry)
                  if (index !== -1) {
                    pendingReviews.splice(index, 1)
                  }
                  pendingEntry = null
                }
                if (!convertedFiles.includes(savedFile)) {
                  convertedFiles.push(savedFile)
                }
              },
            }),
          )
          if (result.status === 'saved') {
            if (!convertedFiles.includes(result.file)) {
              convertedFiles.push(result.file)
            }
          } else if (
            result.status === 'pending-review' &&
            !committedDuringRun
          ) {
            pendingEntry = {
              targetPath: result.targetPath,
              leaf: result.leaf,
            }
            pendingReviews.push(pendingEntry)
          }
        } catch (error) {
          if (isAbortError(error)) {
            break
          }
          console.error(`OCR conversion failed for ${pdf.path}`, error)
          if (error instanceof OcrConfigurationError) {
            configurationError = error
            break
          }
        }
        processedCount++
      }
    } finally {
      batchFinished = true
      this.activeBatches.delete(batch)
      notice.hide()
    }

    if (configurationError) {
      this.openConfigurationErrorModal(configurationError)
      return
    }

    const skippedCount = batch.cancelled ? pdfs.length - processedCount : 0
    this.showSummaryNotice(
      convertedFiles,
      pendingReviews,
      pdfs.length,
      skippedCount,
    )
  }

  private openConfigurationErrorModal(error: OcrConfigurationError): void {
    new ErrorModal(this.app, 'Error', error.message, error.rawError?.message, {
      showSettingsButton: true,
    }).open()
  }

  private renderProgressNotice(batch: ActiveOcrBatch): void {
    if (!batch.notice) return
    const progressText = `OCR ${batch.currentIndex} of ${batch.total}: ${batch.currentStatus}`
    const doc = getNoticeDocument(batch.notice)
    if (!doc) {
      batch.notice.setMessage(
        batch.cancelled
          ? `${progressText} (cancelling remaining files after current PDF finishes)`
          : progressText,
      )
      return
    }

    const fragment = doc.createDocumentFragment()
    const container = doc.createElement('div')
    container.className = 'smtcmp-ocr-notice'

    const textEl = doc.createElement('div')
    textEl.className = 'smtcmp-ocr-notice__text'
    textEl.textContent = progressText
    container.appendChild(textEl)

    if (batch.cancelled) {
      const noteEl = doc.createElement('div')
      noteEl.className = 'smtcmp-ocr-notice__subtext'
      noteEl.textContent =
        'Cancelling remaining files after current PDF finishes...'
      container.appendChild(noteEl)
    } else {
      const actionsEl = doc.createElement('div')
      actionsEl.className = 'smtcmp-ocr-notice__actions'

      const cancelBtn = doc.createElement('button')
      cancelBtn.type = 'button'
      cancelBtn.className = 'smtcmp-ocr-notice__btn'
      cancelBtn.textContent = 'Cancel remaining'
      cancelBtn.addEventListener('click', (event) => {
        event.preventDefault()
        event.stopPropagation()
        if (!batch.cancelled) {
          batch.cancelled = true
          batch.abortController.abort()
          batch.render()
        }
      })
      actionsEl.appendChild(cancelBtn)
      container.appendChild(actionsEl)
    }

    fragment.appendChild(container)
    batch.notice.setMessage(fragment)
  }

  private focusReviewLeaf(leaf: WorkspaceLeaf): void {
    const workspace = this.app.workspace as typeof this.app.workspace & {
      revealLeaf?: (targetLeaf: WorkspaceLeaf) => void
      setActiveLeaf?: (
        targetLeaf: WorkspaceLeaf,
        params?: { focus?: boolean },
      ) => void
    }
    if (typeof workspace.revealLeaf === 'function') {
      workspace.revealLeaf(leaf)
    } else {
      workspace.setActiveLeaf?.(leaf, { focus: true })
    }
  }

  private buildSummaryText(
    convertedCount: number,
    pendingCount: number,
    total: number,
    skippedCount: number,
  ): string {
    if (pendingCount === 0) {
      return skippedCount > 0
        ? `OCR cancelled: ${convertedCount} of ${total} PDFs converted (${skippedCount} skipped).`
        : `OCR finished: ${convertedCount} of ${total} PDFs converted.`
    }
    if (convertedCount === 0) {
      return skippedCount > 0
        ? `OCR cancelled: ${pendingCount} of ${total} PDFs ready for review (${skippedCount} skipped; not saved yet).`
        : `OCR ready for review: ${pendingCount} of ${total} PDFs awaiting approval (not saved yet).`
    }
    return skippedCount > 0
      ? `OCR cancelled: ${convertedCount} converted, ${pendingCount} awaiting review of ${total} PDFs (${skippedCount} skipped).`
      : `OCR finished: ${convertedCount} converted, ${pendingCount} awaiting review of ${total} PDFs.`
  }

  private showSummaryNotice(
    convertedFiles: TFile[],
    pendingReviews: PendingOcrReview[],
    total: number,
    skippedCount: number,
  ): void {
    const summaryText = this.buildSummaryText(
      convertedFiles.length,
      pendingReviews.length,
      total,
      skippedCount,
    )

    const doc = getNoticeDocument()
    if (!doc || (convertedFiles.length === 0 && pendingReviews.length === 0)) {
      new Notice(summaryText, 6000)
      return
    }

    const fragment = doc.createDocumentFragment()
    const container = doc.createElement('div')
    container.className = 'smtcmp-ocr-notice'

    const textEl = doc.createElement('div')
    textEl.className = 'smtcmp-ocr-notice__text'
    textEl.textContent = summaryText
    container.appendChild(textEl)

    if (convertedFiles.length > 0) {
      const linksEl = doc.createElement('div')
      linksEl.className = 'smtcmp-ocr-notice__links'

      const visibleFiles = convertedFiles.slice(0, MAX_OCR_SUMMARY_LINKS)
      visibleFiles.forEach((file, index) => {
        if (index > 0) {
          linksEl.appendChild(doc.createTextNode(', '))
        }
        const link = doc.createElement('a')
        link.textContent = file.path
        link.href = '#'
        link.addEventListener('click', (event) => {
          event.preventDefault()
          openMarkdownFile(this.app, file.path)
        })
        linksEl.appendChild(link)
      })

      const remainingCount = convertedFiles.length - visibleFiles.length
      if (remainingCount > 0) {
        linksEl.appendChild(doc.createTextNode(` and ${remainingCount} more`))
      }

      container.appendChild(linksEl)
    }

    if (pendingReviews.length > 0) {
      const pendingEl = doc.createElement('div')
      pendingEl.className = 'smtcmp-ocr-notice__links'
      if (convertedFiles.length > 0) {
        pendingEl.appendChild(doc.createTextNode('Pending review: '))
      }

      const visiblePending = pendingReviews.slice(0, MAX_OCR_SUMMARY_LINKS)
      visiblePending.forEach((review, index) => {
        if (index > 0) {
          pendingEl.appendChild(doc.createTextNode(', '))
        }
        if (review.leaf) {
          const link = doc.createElement('a')
          link.textContent = review.targetPath
          link.href = '#'
          link.addEventListener('click', (event) => {
            event.preventDefault()
            if (review.leaf) {
              this.focusReviewLeaf(review.leaf)
            }
          })
          pendingEl.appendChild(link)
        } else {
          pendingEl.appendChild(doc.createTextNode(review.targetPath))
        }
      })

      const remainingPending = pendingReviews.length - visiblePending.length
      if (remainingPending > 0) {
        pendingEl.appendChild(
          doc.createTextNode(` and ${remainingPending} more`),
        )
      }

      container.appendChild(pendingEl)
    }

    fragment.appendChild(container)
    new Notice(fragment, 10000)
  }
}
