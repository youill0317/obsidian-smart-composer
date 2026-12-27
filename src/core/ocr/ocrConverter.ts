import {
  App,
  Notice,
  TAbstractFile,
  TFile,
  TFolder,
  WorkspaceLeaf,
  base64ToArrayBuffer,
} from 'obsidian'

import { ApplyViewState } from '../../ApplyView'
import { ErrorModal } from '../../components/modals/ErrorModal'
import { APPLY_VIEW_TYPE } from '../../constants'
import { SmartComposerSettings } from '../../settings/schema/setting.types'
import { isAbortError } from '../../utils/chat/apply'
import { readTFileContent } from '../../utils/obsidian'
import { createAbortError } from '../../utils/request-url'

import { MistralOcrClient, OcrProgressStage } from './mistralOcrClient'
import { OcrConfigurationError } from './ocrErrors'
import {
  OcrOutputPaths,
  getOcrOutputPaths,
  getParentPath,
  joinVaultPath,
} from './ocrPaths'
import { combineOcrPages } from './ocrResult'

export function isPdf(file: TAbstractFile | null | undefined): file is TFile {
  return file instanceof TFile && file.extension.toLowerCase() === 'pdf'
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function throwIfAborted(signal?: AbortSignal) {
  if (signal?.aborted) {
    throw createAbortError('OCR was cancelled.')
  }
}

export type OcrConvertFileResult =
  | {
      status: 'saved'
      file: TFile
    }
  | {
      status: 'pending-review'
      targetPath: string
      leaf?: WorkspaceLeaf
    }
  | {
      status: 'skipped'
      reason: 'already-in-flight'
    }

export type OcrConvertFileOptions = {
  /** Called with stage status messages instead of creating a standalone progress Notice. */
  onStatus?: (message: string) => void
  /** Suppresses the per-file completion Notice (used during multi-PDF batches). */
  suppressCompletionNotice?: boolean
  /** Suppresses opening ErrorModal for OcrConfigurationError (handled by batch caller). */
  suppressConfigurationErrorModal?: boolean
  /** Optional signal to cancel an in-flight OCR conversion before any file write or move. */
  signal?: AbortSignal
  /** Called after a staged ApplyView review is accepted and saved. */
  onReviewCommitted?: (savedFile: TFile) => void
}

/**
 * Converts PDFs in the vault to markdown with Mistral OCR. Used by the file
 * menu and the command palette; it has no React dependencies.
 */
export class OcrConverter {
  // PDFs currently being converted, so the same PDF never runs twice at once.
  private inFlight = new Map<string, Promise<OcrConvertFileResult>>()

  constructor(
    private readonly app: App,
    private readonly getSettings: () => SmartComposerSettings,
  ) {}

  /**
   * Validates that the configured Mistral OCR provider exists and has a
   * non-empty API key. Throws OcrConfigurationError if invalid.
   */
  validateConfiguration(): { apiKey: string; baseUrl?: string } {
    const { ocr, providers } = this.getSettings()
    const provider = providers.find((p) => p.id === ocr.providerId)
    if (!provider || provider.type !== 'mistral') {
      throw new OcrConfigurationError(
        `OCR provider "${ocr.providerId}" was not found. Add a Mistral provider in Settings > Providers.`,
        { reason: 'missing-provider' },
      )
    }
    if (!provider.apiKey?.trim()) {
      throw new OcrConfigurationError(
        `No API key is set for the "${provider.id}" provider. Add it in Settings > Providers.`,
        { reason: 'missing-api-key' },
      )
    }
    return {
      apiKey: provider.apiKey,
      baseUrl: provider.baseUrl,
    }
  }

  /**
   * Converts a PDF and opens native ApplyView for review before writing any
   * Markdown, extracted images, or moving the original PDF. Returns a
   * `pending-review` result when staged in ApplyView, or `skipped` when the
   * PDF is already being converted.
   * Non-abort errors are shown as a Notice or ErrorModal and rethrown.
   */
  convertFile(
    pdf: TFile,
    options?: OcrConvertFileOptions,
  ): Promise<OcrConvertFileResult> {
    const key = pdf.path
    if (this.inFlight.has(key)) {
      new Notice(`${pdf.name} is already being converted.`)
      return Promise.resolve({
        status: 'skipped',
        reason: 'already-in-flight',
      })
    }
    const promise = this.convert(pdf, options).finally(() => {
      this.inFlight.delete(key)
    })
    this.inFlight.set(key, promise)
    return promise
  }

  private async convert(
    pdf: TFile,
    options?: OcrConvertFileOptions,
  ): Promise<OcrConvertFileResult> {
    let progress: Notice | null = null
    const reportStatus = (message: string) => {
      if (options?.onStatus) {
        options.onStatus(message)
      } else if (progress) {
        progress.setMessage(message)
      } else {
        progress = new Notice(message, 0)
      }
    }
    const hideProgress = () => {
      progress?.hide()
      progress = null
    }

    try {
      throwIfAborted(options?.signal)
      const { ocr } = this.getSettings()
      const provider = this.validateConfiguration()

      const paths = getOcrOutputPaths(pdf.path)
      this.checkOutputPaths(paths, ocr.moveOriginalPdf)
      const preTarget = this.app.vault.getAbstractFileByPath(paths.markdownPath)
      if (preTarget && !(preTarget instanceof TFile)) {
        throw new Error(`${paths.markdownPath} already exists as a folder.`)
      }

      reportStatus(`Reading ${pdf.name}...`)
      const data = await this.app.vault.readBinary(pdf)
      throwIfAborted(options?.signal)

      const client = new MistralOcrClient({
        apiKey: provider.apiKey,
        baseUrl: provider.baseUrl,
      })
      const response = await client.process(
        data,
        pdf.name,
        (stage: OcrProgressStage) => {
          reportStatus(
            stage === 'uploading'
              ? `Uploading ${pdf.name} to Mistral...`
              : `Running OCR on ${pdf.name}...`,
          )
        },
        options?.signal,
      )
      throwIfAborted(options?.signal)

      reportStatus(`Preparing OCR review for ${pdf.name}...`)
      const result = combineOcrPages(response.pages, pdf.basename)
      // A leading rule would otherwise be parsed as a frontmatter fence.
      const proposedMarkdown = result.markdown.startsWith('---')
        ? `\n${result.markdown}`
        : result.markdown
      const needsAssetDir = result.images.length > 0 || ocr.moveOriginalPdf

      // Re-check destination path validity and disk state after OCR finishes.
      this.checkOutputPaths(paths, needsAssetDir)
      const currentTarget = this.app.vault.getAbstractFileByPath(
        paths.markdownPath,
      )
      if (currentTarget && !(currentTarget instanceof TFile)) {
        throw new Error(`${paths.markdownPath} already exists as a folder.`)
      }

      const originalContent = currentTarget
        ? await readTFileContent(currentTarget, this.app)
        : ''
      throwIfAborted(options?.signal)

      const onCommit = async (savedFile: TFile) => {
        if (needsAssetDir) {
          await this.ensureFolder(paths.assetDir)
        }

        let failedImages = 0
        for (const image of result.images) {
          try {
            await this.writeBinary(
              joinVaultPath(paths.assetDir, image.fileName),
              base64ToArrayBuffer(image.base64),
            )
          } catch (error) {
            failedImages++
            console.error(`Failed to save OCR image ${image.fileName}`, error)
          }
        }

        if (ocr.moveOriginalPdf) {
          await this.moveOriginal(pdf, paths.movedPdfPath)
        }

        options?.onReviewCommitted?.(savedFile)

        if (!options?.suppressCompletionNotice) {
          new Notice(
            `Converted ${pdf.name} to ${savedFile.path} (${result.pageCount} page${result.pageCount === 1 ? '' : 's'}${
              failedImages > 0
                ? `, ${failedImages} image(s) could not be saved`
                : ''
            })${!result.hasContent ? '. No text was recognized.' : ''}`,
            !result.hasContent ? 10000 : 5000,
          )
        }
      }

      const applyState: ApplyViewState = currentTarget
        ? {
            file: currentTarget,
            originalContent,
            originalMtime: currentTarget.stat?.mtime,
            newContent: proposedMarkdown,
            onCommit,
          }
        : {
            targetPath: paths.markdownPath,
            originalContent: '',
            newContent: proposedMarkdown,
            onCommit,
          }

      const leaf = this.app.workspace.getLeaf(true)
      await leaf.setViewState({
        type: APPLY_VIEW_TYPE,
        active: true,
        state: applyState,
      })

      hideProgress()
      return {
        status: 'pending-review',
        targetPath: paths.markdownPath,
        leaf,
      }
    } catch (error) {
      if (isAbortError(error)) {
        throw error
      }
      if (error instanceof OcrConfigurationError) {
        if (!options?.suppressConfigurationErrorModal) {
          new ErrorModal(
            this.app,
            'Error',
            error.message,
            error.rawError?.message,
            { showSettingsButton: true },
          ).open()
        }
      } else {
        new Notice(`OCR failed for ${pdf.name}: ${errorMessage(error)}`, 10000)
      }
      throw error
    } finally {
      hideProgress()
    }
  }

  /**
   * Fails before the paid API call when an output path cannot be written: a
   * file where a folder is needed, or a name that differs only in letter case
   * from an existing one (case-insensitive file systems reject it).
   */
  private checkOutputPaths(paths: OcrOutputPaths, checkAssetDir: boolean) {
    const folders = checkAssetDir
      ? [paths.outputDir, paths.assetDir]
      : [paths.outputDir]
    for (const folder of folders) {
      let current = ''
      for (const segment of folder.split('/').filter(Boolean)) {
        current = joinVaultPath(current, segment)
        const existing = this.app.vault.getAbstractFileByPath(current)
        if (existing instanceof TFolder) continue
        if (existing) throw new Error(`${current} already exists as a file.`)
        this.assertNoCaseConflict(current)
      }
    }
    if (!this.app.vault.getAbstractFileByPath(paths.markdownPath)) {
      this.assertNoCaseConflict(paths.markdownPath)
    }
  }

  // Call only for a path that does not exist exactly.
  private assertNoCaseConflict(path: string) {
    const parentPath = getParentPath(path)
    const parent = parentPath
      ? this.app.vault.getAbstractFileByPath(parentPath)
      : this.app.vault.getRoot()
    if (!(parent instanceof TFolder)) return
    const lowerPath = path.toLowerCase()
    const conflict = parent.children.find(
      (child) => child.path.toLowerCase() === lowerPath,
    )
    if (conflict) {
      throw new Error(
        `${conflict.path} already exists with different letter case. Rename it or the PDF and try again.`,
      )
    }
  }

  private async moveOriginal(pdf: TFile, movedPdfPath: string) {
    if (pdf.path === movedPdfPath) return
    try {
      if (this.app.vault.getAbstractFileByPath(movedPdfPath)) {
        new Notice(`Did not move ${pdf.name}: ${movedPdfPath} already exists.`)
        return
      }
      await this.app.fileManager.renameFile(pdf, movedPdfPath)
    } catch (error) {
      console.error('Failed to move the original PDF', error)
      new Notice(
        `Converted, but the original PDF could not be moved: ${errorMessage(error)}`,
      )
    }
  }

  private async ensureFolder(path: string) {
    let current = ''
    for (const segment of path.split('/').filter(Boolean)) {
      current = joinVaultPath(current, segment)
      const existing = this.app.vault.getAbstractFileByPath(current)
      if (existing instanceof TFolder) continue
      if (existing) throw new Error(`${current} already exists as a file.`)
      try {
        await this.app.vault.createFolder(current)
      } catch (error) {
        // Another conversion may have created it in the meantime.
        if (
          !(this.app.vault.getAbstractFileByPath(current) instanceof TFolder)
        ) {
          throw error
        }
      }
    }
  }

  private async writeBinary(path: string, data: ArrayBuffer) {
    const existing = this.app.vault.getAbstractFileByPath(path)
    if (existing instanceof TFile) {
      await this.app.vault.modifyBinary(existing, data)
    } else if (existing) {
      throw new Error(`${path} already exists as a folder.`)
    } else {
      await this.app.vault.createBinary(path, data)
    }
  }
}
