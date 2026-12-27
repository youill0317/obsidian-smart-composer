export type OcrConfigurationErrorReason =
  | 'missing-provider'
  | 'missing-api-key'
  | 'authentication-failed'

export class OcrCancelledError extends Error {
  constructor(message = 'OCR conversion was cancelled.') {
    super(message)
    this.name = 'OcrCancelledError'
  }
}

export class OcrConfigurationError extends Error {
  readonly reason: OcrConfigurationErrorReason
  readonly status?: number
  readonly rawError?: Error

  constructor(
    message: string,
    options: {
      reason: OcrConfigurationErrorReason
      status?: number
      rawError?: Error
    },
  ) {
    super(message)
    this.name = 'OcrConfigurationError'
    this.reason = options.reason
    this.status = options.status
    this.rawError = options.rawError
  }
}
