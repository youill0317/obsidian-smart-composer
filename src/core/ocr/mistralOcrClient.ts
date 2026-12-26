import { Notice, RequestUrlParam, arrayBufferToBase64 } from 'obsidian'
import { v4 as uuidv4 } from 'uuid'

import {
  RequestUrlError,
  buildMultipartBody,
  createRequestError,
  isOkResponse,
  requestJsonWithTimeout,
  requestUrlWithTimeout,
} from '../../utils/request-url'

import { OcrConfigurationError } from './ocrErrors'
import {
  MAX_INLINE_PDF_BYTES,
  buildOcrRequestBody,
  resolveMistralBaseUrl,
} from './ocrRequest'
import { MistralOcrResponse } from './ocrTypes'

export type OcrProgressStage = 'uploading' | 'processing'

// Uploads and OCR of long documents can take minutes.
const LONG_REQUEST_TIMEOUT_MS = 10 * 60 * 1000
const SHORT_REQUEST_TIMEOUT_MS = 60 * 1000

function leftoverUploadMessage(fileId: string) {
  return `Failed to delete the uploaded PDF (${fileId}) from Mistral.`
}

async function requestMistralJson<T>(
  action: string,
  params: Omit<RequestUrlParam, 'throw'>,
  timeoutMs: number,
): Promise<T> {
  try {
    return await requestJsonWithTimeout<T>(action, params, timeoutMs)
  } catch (error) {
    if (
      error instanceof RequestUrlError &&
      (error.status === 401 || error.status === 403)
    ) {
      throw new OcrConfigurationError(
        'Mistral rejected your API key for OCR. Check your Mistral provider credentials in Settings > Providers.',
        {
          reason: 'authentication-failed',
          status: error.status,
          rawError: error,
        },
      )
    }
    throw error
  }
}

/**
 * Minimal Mistral OCR client over Obsidian's requestUrl (no CORS issues, works
 * on mobile).
 */
export class MistralOcrClient {
  private readonly apiKey: string
  private readonly baseUrl: string

  constructor({ apiKey, baseUrl }: { apiKey: string; baseUrl?: string }) {
    this.apiKey = apiKey
    this.baseUrl = resolveMistralBaseUrl(baseUrl)
  }

  async process(
    pdf: ArrayBuffer,
    fileName: string,
    onProgress?: (stage: OcrProgressStage) => void,
  ): Promise<MistralOcrResponse> {
    if (pdf.byteLength <= MAX_INLINE_PDF_BYTES) {
      onProgress?.('processing')
      return this.runOcr(
        `data:application/pdf;base64,${arrayBufferToBase64(pdf)}`,
      )
    }

    onProgress?.('uploading')
    const fileId = await this.uploadFile(pdf, fileName)
    let result: MistralOcrResponse
    try {
      const url = await this.getSignedUrl(fileId)
      onProgress?.('processing')
      result = await this.runOcr(url)
    } catch (error) {
      if (!(await this.deleteFile(fileId)) && error instanceof Error) {
        // One message for both failures instead of two stacked Notices.
        error.message += ` ${leftoverUploadMessage(fileId)}`
      }
      throw error
    }
    if (!(await this.deleteFile(fileId))) {
      new Notice(leftoverUploadMessage(fileId))
    }
    return result
  }

  private headers(extra: Record<string, string> = {}) {
    return {
      Authorization: `Bearer ${this.apiKey}`,
      Accept: 'application/json',
      ...extra,
    }
  }

  private async runOcr(documentUrl: string): Promise<MistralOcrResponse> {
    const result = await requestMistralJson<MistralOcrResponse | null>(
      'Mistral OCR request',
      {
        url: `${this.baseUrl}/ocr`,
        method: 'POST',
        contentType: 'application/json',
        headers: this.headers(),
        body: JSON.stringify(buildOcrRequestBody(documentUrl)),
      },
      LONG_REQUEST_TIMEOUT_MS,
    )
    if (!result || !Array.isArray(result.pages) || result.pages.length === 0) {
      throw new Error('Mistral OCR response did not contain any pages')
    }
    return result
  }

  private async uploadFile(pdf: ArrayBuffer, fileName: string) {
    const boundary = `----smtcmp-ocr-${uuidv4().replace(/-/g, '')}`
    const result = await requestMistralJson<{ id?: unknown } | null>(
      'Mistral file upload',
      {
        url: `${this.baseUrl}/files`,
        method: 'POST',
        contentType: `multipart/form-data; boundary=${boundary}`,
        headers: this.headers(),
        body: buildMultipartBody(
          boundary,
          [{ name: 'purpose', value: 'ocr' }],
          {
            name: 'file',
            fileName,
            contentType: 'application/pdf',
            data: pdf,
          },
        ),
      },
      LONG_REQUEST_TIMEOUT_MS,
    )
    const id = result?.id
    if (typeof id !== 'string' || !id) {
      throw new Error('Mistral file upload did not return a file id.')
    }
    return id
  }

  private async getSignedUrl(fileId: string) {
    const result = await requestMistralJson<{ url?: unknown } | null>(
      'Mistral signed URL request',
      {
        url: `${this.baseUrl}/files/${encodeURIComponent(fileId)}/url?expiry=1`,
        method: 'GET',
        headers: this.headers(),
      },
      SHORT_REQUEST_TIMEOUT_MS,
    )
    const url = result?.url
    if (typeof url !== 'string' || !url) {
      throw new Error('Mistral did not return a signed URL for the upload')
    }
    return url
  }

  /** Returns false when the uploaded file could not be deleted. */
  private async deleteFile(fileId: string): Promise<boolean> {
    try {
      const response = await requestUrlWithTimeout(
        'Mistral file deletion',
        {
          url: `${this.baseUrl}/files/${encodeURIComponent(fileId)}`,
          method: 'DELETE',
          headers: this.headers(),
        },
        SHORT_REQUEST_TIMEOUT_MS,
      )
      if (isOkResponse(response)) return true
      console.warn(
        createRequestError('Mistral file deletion', response).message,
      )
    } catch (error) {
      // Cleanup must not hide the OCR result or the original error.
      console.warn('Failed to delete uploaded file from Mistral', error)
    }
    return false
  }
}
