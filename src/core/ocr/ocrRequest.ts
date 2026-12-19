// Above this size the PDF is uploaded through the files API instead of being
// inlined as a data URI in the JSON request.
export const MAX_INLINE_PDF_BYTES = 20 * 1024 * 1024

const DEFAULT_MISTRAL_BASE_URL = 'https://api.mistral.ai/v1'

export const MISTRAL_OCR_MODEL = 'mistral-ocr-latest'

export function resolveMistralBaseUrl(baseUrl?: string): string {
  const trimmed = baseUrl?.trim()
  return trimmed ? trimmed.replace(/\/+$/, '') : DEFAULT_MISTRAL_BASE_URL
}

/**
 * Builds the JSON body for `POST /ocr`. Without table_format, tables stay
 * inline in the page markdown.
 */
export function buildOcrRequestBody(
  documentUrl: string,
): Record<string, unknown> {
  return {
    model: MISTRAL_OCR_MODEL,
    document: { type: 'document_url', document_url: documentUrl },
    include_image_base64: true,
  }
}
