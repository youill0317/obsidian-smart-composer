import {
  App,
  Notice,
  TAbstractFile,
  TFile,
  TFolder,
  base64ToArrayBuffer,
} from 'obsidian'

import { confirmAsync } from '../../components/modals/ConfirmModal'
import { ErrorModal } from '../../components/modals/ErrorModal'
import { SmartComposerSettings } from '../../settings/schema/setting.types'
import { RequestCancelledError } from '../../utils/request-url'

import { MistralOcrClient, OcrProgressStage } from './mistralOcrClient'
import { OcrCancelledError, OcrConfigurationError } from './ocrErrors'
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

function isNoticeDetached(notice: Notice): boolean {
  const containerEl = notice.containerEl as
    | { isConnected?: boolean }
    | undefined
  const messageEl = notice.messageEl as { isConnected?: boolean } | undefined
  return containerEl?.isConnected === false || messageEl?.isConnected === false
}

export type OcrOverwritePolicy = 'ask' | 'overwrite' | 'skip'

export type OcrConvertFileOptions = {
  /** Called with stage status messages instead of creating a standalone progress Notice. */
  onStatus?: (message: string) => void
  /** Suppresses the per-file completion Notice (used during multi-PDF batches). */
  suppressCompletionNotice?: boolean
  /** Suppresses opening ErrorModal for OcrConfigurationError (handled by batch caller). */
  suppressConfigurationErrorModal?: boolean
  /** Suppresses the per-file failure Notice (handled by batch summary notice). */
  suppressErrorNotice?: boolean
  /** Policy for handling an existing markdown output file. Defaults to 'ask'. */
  overwritePolicy?: OcrOverwritePolicy
  /** Cooperative cancellation signal for in-flight conversion. */
  signal?: AbortSignal
  /** Called immediately before vault writes begin for this file (point of no return for cancellation). */
  onSaveStart?: () => void
}

/**
 * Converts PDFs in the vault to markdown with Mistral OCR. Used by the file
 * menu and the command palette; it has no React dependencies.
 */
export class OcrConverter {
  // PDFs currently being converted, so the same PDF never runs twice at once.
  private inFlight = new Map<string, Promise<TFile | null>>()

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
   * Converts a PDF and returns the markdown file. Asks before overwriting an
   * existing file and returns null when the user declines or the PDF is
   * already being converted. Moves the original PDF into the assets folder
   * when ocr.moveOriginalPdf is enabled.
   * Errors are shown as a Notice and rethrown.
   */
  convertFile(
    pdf: TFile,
    options?: OcrConvertFileOptions,
  ): Promise<TFile | null> {
    const key = pdf.path
    if (this.inFlight.has(key)) {
      new Notice(`${pdf.name} is already being converted.`)
      return Promise.resolve(null)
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
  ): Promise<TFile | null> {
    const signal = options?.signal
    let saveStarted = false
    const throwIfCancelled = () => {
      if (signal?.aborted) {
        throw new OcrCancelledError(`OCR cancelled for ${pdf.name}.`)
      }
    }

    let progress: Notice | null = null
    const reportStatus = (message: string) => {
      if (signal?.aborted) return
      if (options?.onStatus) {
        options.onStatus(message)
      } else {
        if (progress && isNoticeDetached(progress)) {
          progress.hide()
          progress = null
        }
        if (progress) {
          progress.setMessage(message)
        } else {
          progress = new Notice(message, 0)
        }
      }
    }
    const hideProgress = () => {
      progress?.hide()
      progress = null
    }

    try {
      throwIfCancelled()
      const { ocr } = this.getSettings()
      const provider = this.validateConfiguration()

      const paths = getOcrOutputPaths(pdf.path)
      this.checkOutputPaths(paths, ocr.moveOriginalPdf)
      const target = this.app.vault.getAbstractFileByPath(paths.markdownPath)
      if (target && !(target instanceof TFile)) {
        throw new Error(`${paths.markdownPath} already exists as a folder.`)
      }
      if (target) {
        const overwritePolicy = options?.overwritePolicy ?? 'ask'
        if (overwritePolicy === 'skip') {
          return null
        }
        if (overwritePolicy === 'ask') {
          const overwrite = await confirmAsync(this.app, {
            title: 'Overwrite existing file?',
            message: `${target.path} already exists. Replace it with the OCR result of ${pdf.name}?`,
            ctaText: 'Overwrite',
          })
          throwIfCancelled()
          if (!overwrite) return null
        }
      }

      throwIfCancelled()
      reportStatus(`Reading ${pdf.name}...`)
      const data = await this.app.vault.readBinary(pdf)
      throwIfCancelled()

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
        signal,
      )
      throwIfCancelled()

      reportStatus(`Saving OCR result for ${pdf.name}...`)
      const result = combineOcrPages(response.pages, pdf.basename)

      throwIfCancelled()
      // Once vault writes begin for this file, finish saving markdown, images,
      // and optional PDF move as a complete unit so cancellation never leaves
      // a written/overwritten note with missing images.
      saveStarted = true
      options?.onSaveStart?.()

      await this.ensureFolder(paths.outputDir)
      if (result.images.length > 0 || ocr.moveOriginalPdf) {
        await this.ensureFolder(paths.assetDir)
      }
      // A leading rule would otherwise be parsed as a frontmatter fence.
      const md = await this.writeText(
        paths.markdownPath,
        result.markdown.startsWith('---')
          ? `\n${result.markdown}`
          : result.markdown,
      )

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

      hideProgress()
      if (!options?.suppressCompletionNotice) {
        new Notice(
          `Converted ${pdf.name} to ${md.path} (${result.pageCount} page${result.pageCount === 1 ? '' : 's'}${
            failedImages > 0
              ? `, ${failedImages} image(s) could not be saved`
              : ''
          })${!result.hasContent ? '. No text was recognized.' : ''}`,
          !result.hasContent ? 10000 : 5000,
        )
      }
      return md
    } catch (error) {
      if (
        error instanceof OcrCancelledError ||
        error instanceof RequestCancelledError ||
        (!saveStarted && signal?.aborted)
      ) {
        throw error instanceof OcrCancelledError
          ? error
          : new OcrCancelledError(`OCR cancelled for ${pdf.name}.`)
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
      } else if (!options?.suppressErrorNotice) {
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

  private async writeText(path: string, content: string): Promise<TFile> {
    const existing = this.app.vault.getFileByPath(path)
    if (existing) {
      await this.app.vault.modify(existing, content)
      return existing
    }
    return this.app.vault.create(path, content)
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
