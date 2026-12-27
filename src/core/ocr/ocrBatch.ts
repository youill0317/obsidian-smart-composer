import { App, Notice, TFile, TFolder } from 'obsidian'

import { ErrorModal } from '../../components/modals/ErrorModal'
import { promptOcrBatchConflictPolicy } from '../../components/modals/OcrBatchConflictModal'
import { openMarkdownFile } from '../../utils/obsidian'
import { RequestCancelledError } from '../../utils/request-url'

import { OcrConvertFileOptions, OcrOverwritePolicy } from './ocrConverter'
import { OcrCancelledError, OcrConfigurationError } from './ocrErrors'
import { getOcrOutputPaths } from './ocrPaths'

export const MAX_OCR_SUMMARY_LINKS = 3
const MAX_ERROR_REASON_LENGTH = 160

type OcrConverterLike = {
  convertFile: (
    pdf: TFile,
    options?: OcrConvertFileOptions,
  ) => Promise<TFile | null>
  validateConfiguration?: () => void
}

export type OcrFailedItem = {
  fileName: string
  path: string
  reason: string
}

export type OcrBatchSummary = {
  total: number
  converted: TFile[]
  failed: OcrFailedItem[]
  skippedExisting: TFile[]
  cancelled: TFile[]
  stoppedByAuthError?: boolean
}

type ActiveOcrBatch = {
  total: number
  currentIndex: number
  currentStatus: string
  cancelled: boolean
  savingCurrentFile: boolean
  abortController: AbortController
  notice: Notice
  render: () => void
}

function isNoticeDetached(notice: Notice): boolean {
  const containerEl = notice.containerEl as
    | { isConnected?: boolean }
    | undefined
  const messageEl = notice.messageEl as { isConnected?: boolean } | undefined
  return containerEl?.isConnected === false || messageEl?.isConnected === false
}

function getNoticeDocument(notice?: Notice | null): Document | null {
  return (
    notice?.messageEl?.ownerDocument ??
    (typeof document !== 'undefined' ? document : null)
  )
}

function isExistingVaultFile(file: unknown): boolean {
  if (!file || typeof file !== 'object') return false
  if (typeof TFile === 'function' && file instanceof TFile) return true
  if (typeof TFolder === 'function' && file instanceof TFolder) return false
  return !('children' in file)
}

function formatConciseErrorReason(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error)
  const normalized = raw.replace(/\s+/g, ' ').trim()
  if (!normalized) return 'Unknown error'
  if (normalized.length <= MAX_ERROR_REASON_LENGTH) return normalized
  return `${normalized.slice(0, MAX_ERROR_REASON_LENGTH - 3)}...`
}

function isCancellationError(error: unknown): boolean {
  return (
    error instanceof OcrCancelledError || error instanceof RequestCancelledError
  )
}

async function raceWithAbort<T>(
  promise: Promise<T>,
  signal: AbortSignal,
  canAbort?: () => boolean,
): Promise<T> {
  // Suppress late rejections if cancellation settles first.
  void promise.catch(() => undefined)
  if (signal.aborted && (canAbort?.() ?? true)) {
    throw new OcrCancelledError()
  }

  let onAbort: (() => void) | undefined
  const abortPromise = new Promise<never>((_, reject) => {
    onAbort = () => {
      if (canAbort?.() ?? true) {
        reject(new OcrCancelledError())
      }
    }
    signal.addEventListener('abort', onAbort, { once: true })
  })

  try {
    return await Promise.race([promise, abortPromise])
  } finally {
    if (onAbort) {
      signal.removeEventListener('abort', onAbort)
    }
  }
}

/**
 * Coordinates single and multi-PDF OCR conversions with click-safe,
 * detachment-guarded progress Notices, cooperative cancellation, upfront
 * multi-PDF overwrite conflict resolution, and structured result summaries.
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
        this.cancelBatch(batch)
        cancelledAny = true
      }
    }
    return cancelledAny
  }

  private cancelBatch(batch: ActiveOcrBatch): void {
    if (batch.cancelled) return
    batch.cancelled = true
    batch.abortController.abort()
    if (batch.savingCurrentFile) {
      batch.render()
    }
  }

  private findConflictingMarkdownPaths(pdfs: TFile[]): string[] {
    const getAbstractFileByPath = this.app.vault?.getAbstractFileByPath?.bind(
      this.app.vault,
    )
    if (!getAbstractFileByPath) return []

    const seen = new Set<string>()
    const conflicts: string[] = []
    for (const pdf of pdfs) {
      const { markdownPath } = getOcrOutputPaths(pdf.path)
      if (seen.has(markdownPath)) continue
      const existing = getAbstractFileByPath(markdownPath)
      if (isExistingVaultFile(existing)) {
        seen.add(markdownPath)
        conflicts.push(markdownPath)
      }
    }
    return conflicts
  }

  async convertPdfs(pdfs: TFile[]): Promise<void> {
    if (pdfs.length === 0) return

    try {
      this.converter.validateConfiguration?.()
    } catch (error) {
      if (error instanceof OcrConfigurationError) {
        this.openConfigurationErrorModal(error)
        console.error('OCR preflight validation failed', error)
        return
      }
      throw error
    }

    const isSinglePdf = pdfs.length === 1
    let overwritePolicy: OcrOverwritePolicy = 'ask'

    if (!isSinglePdf) {
      const conflictingPaths = this.findConflictingMarkdownPaths(pdfs)
      if (conflictingPaths.length > 0) {
        const choice = await promptOcrBatchConflictPolicy(
          this.app,
          conflictingPaths,
        )
        if (choice === 'cancel') {
          return
        }
        overwritePolicy = choice
      }
    }

    const batch: ActiveOcrBatch = {
      total: pdfs.length,
      currentIndex: 1,
      currentStatus: `Preparing ${pdfs[0].name}...`,
      cancelled: false,
      savingCurrentFile: false,
      abortController: new AbortController(),
      notice: new Notice('', 0),
      render: () => this.renderProgressNotice(batch),
    }

    this.activeBatches.add(batch)
    const converted: TFile[] = []
    const failed: OcrFailedItem[] = []
    const skippedExisting: TFile[] = []
    const cancelled: TFile[] = []
    let configurationError: OcrConfigurationError | null = null

    try {
      for (let i = 0; i < pdfs.length; i++) {
        if (batch.cancelled) {
          cancelled.push(...pdfs.slice(i))
          break
        }

        const pdf = pdfs[i]
        batch.currentIndex = i + 1
        batch.currentStatus = `Preparing ${pdf.name}...`
        batch.savingCurrentFile = false
        batch.render()

        try {
          const md = await raceWithAbort(
            this.converter.convertFile(pdf, {
              onStatus: (message) => {
                if (batch.cancelled) return
                batch.currentStatus = message
                batch.render()
              },
              onSaveStart: () => {
                batch.savingCurrentFile = true
              },
              suppressCompletionNotice: !isSinglePdf,
              suppressConfigurationErrorModal: true,
              suppressErrorNotice: true,
              overwritePolicy,
              signal: batch.abortController.signal,
            }),
            batch.abortController.signal,
            () => !batch.savingCurrentFile,
          )
          batch.savingCurrentFile = false
          if (md) {
            converted.push(md)
          } else {
            skippedExisting.push(pdf)
          }
          if (batch.cancelled) {
            cancelled.push(...pdfs.slice(i + 1))
            break
          }
        } catch (error) {
          const wasSaving = batch.savingCurrentFile
          batch.savingCurrentFile = false
          if (isCancellationError(error) || (!wasSaving && batch.cancelled)) {
            cancelled.push(...pdfs.slice(i))
            break
          }
          console.error(`OCR conversion failed for ${pdf.path}`, error)
          if (error instanceof OcrConfigurationError) {
            configurationError = error
            break
          }
          failed.push({
            fileName: pdf.name,
            path: pdf.path,
            reason: formatConciseErrorReason(error),
          })
          if (batch.cancelled) {
            cancelled.push(...pdfs.slice(i + 1))
            break
          }
        }
      }
    } finally {
      this.activeBatches.delete(batch)
      batch.notice.hide()
    }

    const summary: OcrBatchSummary = {
      total: pdfs.length,
      converted,
      failed,
      skippedExisting,
      cancelled,
      stoppedByAuthError: configurationError !== null,
    }

    if (configurationError) {
      this.openConfigurationErrorModal(configurationError)
      if (converted.length > 0 || failed.length > 0) {
        this.showSummaryNotice(summary)
      }
      return
    }

    if (isSinglePdf) {
      if (converted.length === 1) {
        try {
          await this.app.workspace.getLeaf('tab').openFile(converted[0])
        } catch (error) {
          console.error(`Failed to open ${converted[0].path}`, error)
        }
        return
      }
      if (failed.length > 0) {
        this.showSummaryNotice(summary)
      }
      return
    }

    this.showSummaryNotice(summary)
  }

  private openConfigurationErrorModal(error: OcrConfigurationError): void {
    new ErrorModal(this.app, 'Error', error.message, error.rawError?.message, {
      showSettingsButton: true,
    }).open()
  }

  private renderProgressNotice(batch: ActiveOcrBatch): void {
    if (isNoticeDetached(batch.notice)) {
      batch.notice.hide()
      batch.notice = new Notice('', 0)
    }

    const progressText =
      batch.total === 1
        ? `OCR: ${batch.currentStatus}`
        : `OCR ${batch.currentIndex} of ${batch.total}: ${batch.currentStatus}`
    const doc = getNoticeDocument(batch.notice)
    if (!doc) {
      batch.notice.setMessage(
        batch.cancelled
          ? `${progressText} (${batch.savingCurrentFile ? 'finishing current file save before cancelling...' : 'cancelling...'})`
          : progressText,
      )
      return
    }

    const fragment = doc.createDocumentFragment()
    const container = doc.createElement('div')
    container.className = 'smtcmp-ocr-notice'
    // Prevent clicks on non-button notice content from bubbling to Obsidian
    // and dismissing the active OCR progress notice.
    container.addEventListener('click', (event) => event.stopPropagation())

    const textEl = doc.createElement('div')
    textEl.className = 'smtcmp-ocr-notice__text'
    textEl.textContent = progressText
    container.appendChild(textEl)

    if (batch.cancelled) {
      const noteEl = doc.createElement('div')
      noteEl.className = 'smtcmp-ocr-notice__subtext'
      noteEl.textContent = batch.savingCurrentFile
        ? 'Finishing current file save before cancelling...'
        : 'Cancelling...'
      container.appendChild(noteEl)
    } else {
      const actionsEl = doc.createElement('div')
      actionsEl.className = 'smtcmp-ocr-notice__actions'

      const cancelBtn = doc.createElement('button')
      cancelBtn.type = 'button'
      cancelBtn.className = 'smtcmp-ocr-notice__btn'
      cancelBtn.textContent = 'Cancel'
      cancelBtn.addEventListener('click', (event) => {
        event.preventDefault()
        event.stopPropagation()
        this.cancelBatch(batch)
      })
      actionsEl.appendChild(cancelBtn)
      container.appendChild(actionsEl)
    }

    fragment.appendChild(container)
    batch.notice.setMessage(fragment)
  }

  private formatSummaryHeadline(summary: OcrBatchSummary): string {
    const unit = summary.total === 1 ? 'PDF' : 'PDFs'
    const base = `${summary.converted.length} of ${summary.total} ${unit} converted`
    const details: string[] = []
    if (summary.failed.length > 0) {
      details.push(`${summary.failed.length} failed`)
    }
    if (summary.skippedExisting.length > 0) {
      details.push(`${summary.skippedExisting.length} skipped existing`)
    }
    if (summary.cancelled.length > 0) {
      details.push(`${summary.cancelled.length} cancelled`)
    }

    let prefix = 'OCR finished'
    if (summary.stoppedByAuthError) {
      prefix = 'OCR stopped (authentication error)'
    } else if (summary.cancelled.length > 0) {
      prefix = 'OCR cancelled'
    } else if (summary.converted.length === 0 && summary.failed.length > 0) {
      prefix = 'OCR failed'
    }

    return details.length > 0
      ? `${prefix}: ${base} (${details.join(', ')}).`
      : `${prefix}: ${base}.`
  }

  private showSummaryNotice(summary: OcrBatchSummary): void {
    const summaryText = this.formatSummaryHeadline(summary)
    const hasFailures = summary.failed.length > 0
    const hasConverted = summary.converted.length > 0

    const doc = getNoticeDocument()
    if (!doc || (!hasConverted && !hasFailures)) {
      new Notice(summaryText, hasFailures ? 0 : 6000)
      return
    }

    const notice = new Notice('', hasFailures ? 0 : 10000)
    const fragment = doc.createDocumentFragment()
    const container = doc.createElement('div')
    container.className = 'smtcmp-ocr-notice'
    if (hasFailures) {
      container.addEventListener('click', (event) => event.stopPropagation())
    }

    const textEl = doc.createElement('div')
    textEl.className = 'smtcmp-ocr-notice__text'
    textEl.textContent = summaryText
    container.appendChild(textEl)

    if (hasConverted) {
      const linksEl = doc.createElement('div')
      linksEl.className = 'smtcmp-ocr-notice__links'

      const visibleFiles = summary.converted.slice(0, MAX_OCR_SUMMARY_LINKS)
      visibleFiles.forEach((file, index) => {
        if (index > 0) {
          linksEl.appendChild(doc.createTextNode(', '))
        }
        const link = doc.createElement('a')
        link.textContent = file.path
        link.href = '#'
        link.addEventListener('click', (event) => {
          event.preventDefault()
          event.stopPropagation()
          openMarkdownFile(this.app, file.path)
        })
        linksEl.appendChild(link)
      })

      const remainingCount = summary.converted.length - visibleFiles.length
      if (remainingCount > 0) {
        linksEl.appendChild(doc.createTextNode(` and ${remainingCount} more`))
      }

      container.appendChild(linksEl)
    }

    if (hasFailures) {
      const failuresEl = doc.createElement('div')
      failuresEl.className = 'smtcmp-ocr-notice__failures'
      for (const item of summary.failed) {
        const itemEl = doc.createElement('div')
        itemEl.className = 'smtcmp-ocr-notice__failure-item'
        itemEl.textContent = `${item.fileName}: ${item.reason}`
        failuresEl.appendChild(itemEl)
      }
      container.appendChild(failuresEl)

      const actionsEl = doc.createElement('div')
      actionsEl.className = 'smtcmp-ocr-notice__actions'

      const dismissBtn = doc.createElement('button')
      dismissBtn.type = 'button'
      dismissBtn.className = 'smtcmp-ocr-notice__btn'
      dismissBtn.textContent = 'Dismiss'
      dismissBtn.addEventListener('click', (event) => {
        event.preventDefault()
        event.stopPropagation()
        notice.hide()
      })
      actionsEl.appendChild(dismissBtn)
      container.appendChild(actionsEl)
    }

    fragment.appendChild(container)
    notice.setMessage(fragment)
  }
}
