import {
  LLMAPIKeyInvalidException,
  LLMAPIKeyNotSetException,
  LLMBaseUrlNotSetException,
  LLMRateLimitExceededException,
} from '../llm/exception'

export type RAGErrorCode =
  | 'provider-not-configured'
  | 'invalid-api-key'
  | 'rate-limit'
  | 'save-failed'
  | 'indexing-failed'
  | 'unknown'

export type RAGFailedFile = {
  path: string
  error: string
}

export type RAGErrorSummary = {
  code: RAGErrorCode
  title: string
  message: string
  providerId?: string
  providerLabel?: string
  modelId?: string
  httpStatus?: number
  reason?: string
  failedFileCount?: number
  failedFiles?: RAGFailedFile[]
  canOpenSettings: boolean
  canRetry: boolean
}

export type RAGErrorContext = {
  providerId?: string
  providerLabel?: string
  modelId?: string
  failedFiles?: RAGFailedFile[]
}

export class RAGException extends Error {
  readonly summary: RAGErrorSummary
  readonly cause?: unknown

  constructor(summary: RAGErrorSummary, cause?: unknown) {
    super(summary.message)
    this.name = 'RAGException'
    this.summary = summary
    this.cause = cause
  }
}

export class RAGSetupException extends RAGException {
  constructor(summary: RAGErrorSummary, cause?: unknown) {
    super(summary, cause)
    this.name = 'RAGSetupException'
  }
}

export function extractHttpStatus(error: unknown): number | undefined {
  if (!error || typeof error !== 'object') return undefined
  const status = (error as { status?: unknown }).status
  if (typeof status === 'number' && Number.isFinite(status)) {
    return status
  }
  const message = error instanceof Error ? error.message : String(error)
  const match = message.match(/\bstatus\s+(\d{3})\b/i)
  if (match) {
    return Number(match[1])
  }
  return undefined
}

export function isRateLimitError(error: unknown): boolean {
  if (error instanceof LLMRateLimitExceededException) {
    return true
  }
  const status = extractHttpStatus(error)
  if (status === 429) {
    return true
  }
  if (error instanceof Error) {
    return /rate limit|too many requests|\b429\b/i.test(error.message)
  }
  return false
}

export function deduplicateFailedFiles(
  failedFiles: RAGFailedFile[],
): RAGFailedFile[] {
  const byPath = new Map<string, string>()
  for (const item of failedFiles) {
    if (!byPath.has(item.path)) {
      byPath.set(item.path, item.error)
    }
  }
  return Array.from(byPath.entries()).map(([path, error]) => ({ path, error }))
}

export function formatProviderDisplayName(context?: {
  providerId?: string
  providerLabel?: string
}): string | undefined {
  if (context?.providerLabel && context?.providerId) {
    if (
      context.providerLabel.toLowerCase() === context.providerId.toLowerCase()
    ) {
      return context.providerLabel
    }
    return `${context.providerLabel} (${context.providerId})`
  }
  return context?.providerLabel ?? context?.providerId
}

function sanitizeNoticeMessage(rawMessage: string): string {
  const firstStackLine = rawMessage.search(/\r?\n\s+at\s+/)
  const withoutStack =
    firstStackLine >= 0 ? rawMessage.slice(0, firstStackLine) : rawMessage
  const trimmed = withoutStack.trim()
  return trimmed.length > 0 ? trimmed : 'Unknown error'
}

export function formatRAGErrorLog(
  summary: RAGErrorSummary,
): string | undefined {
  const lines: string[] = []
  if (summary.failedFiles && summary.failedFiles.length > 0) {
    for (const file of summary.failedFiles) {
      lines.push(`${file.path}: ${file.error}`)
    }
  } else if (summary.reason && summary.reason !== summary.message) {
    lines.push(summary.reason)
  }
  return lines.length > 0 ? lines.join('\n') : undefined
}

export function classifyRAGError(
  error: unknown,
  context?: RAGErrorContext,
): RAGErrorSummary {
  if (error instanceof RAGException) {
    return {
      ...error.summary,
      providerId: error.summary.providerId ?? context?.providerId,
      providerLabel: error.summary.providerLabel ?? context?.providerLabel,
      modelId: error.summary.modelId ?? context?.modelId,
    }
  }

  const providerName = formatProviderDisplayName(context)
  const uniqueFailedFiles = context?.failedFiles
    ? deduplicateFailedFiles(context.failedFiles)
    : undefined
  const failedFileCount =
    uniqueFailedFiles && uniqueFailedFiles.length > 0
      ? uniqueFailedFiles.length
      : undefined
  const rawMessage = sanitizeNoticeMessage(
    error instanceof Error ? error.message : String(error ?? 'Unknown error'),
  )
  const httpStatus = extractHttpStatus(error)

  if (error instanceof LLMAPIKeyNotSetException) {
    return {
      code: 'provider-not-configured',
      title: 'Embedding provider API key not set',
      message: providerName
        ? `${providerName} API key is missing. Configure it or switch embedding providers in RAG settings.`
        : rawMessage,
      providerId: context?.providerId,
      providerLabel: context?.providerLabel,
      modelId: context?.modelId,
      reason: rawMessage,
      canOpenSettings: true,
      canRetry: true,
    }
  }

  if (error instanceof LLMAPIKeyInvalidException) {
    return {
      code: 'invalid-api-key',
      title: 'Invalid embedding provider API key',
      message: providerName
        ? `${providerName} rejected the API key. Update it in settings.`
        : rawMessage,
      providerId: context?.providerId,
      providerLabel: context?.providerLabel,
      modelId: context?.modelId,
      httpStatus: httpStatus ?? 401,
      reason: rawMessage,
      canOpenSettings: true,
      canRetry: true,
    }
  }

  if (error instanceof LLMBaseUrlNotSetException) {
    return {
      code: 'provider-not-configured',
      title: 'Embedding provider base URL not set',
      message: providerName
        ? `${providerName} base URL is missing. Set it in provider settings.`
        : rawMessage,
      providerId: context?.providerId,
      providerLabel: context?.providerLabel,
      modelId: context?.modelId,
      reason: rawMessage,
      canOpenSettings: true,
      canRetry: true,
    }
  }

  if (isRateLimitError(error)) {
    const fileSuffix = failedFileCount
      ? ` (${failedFileCount} ${failedFileCount === 1 ? 'file' : 'files'} affected)`
      : ''
    return {
      code: 'rate-limit',
      title: 'Embedding rate limit exceeded',
      message: providerName
        ? `${providerName} rate limit exceeded (HTTP ${httpStatus ?? 429})${fileSuffix}. Retry after a short wait.`
        : `Embedding provider rate limit exceeded (HTTP ${httpStatus ?? 429})${fileSuffix}.`,
      providerId: context?.providerId,
      providerLabel: context?.providerLabel,
      modelId: context?.modelId,
      httpStatus: httpStatus ?? 429,
      reason: rawMessage,
      failedFileCount,
      failedFiles: uniqueFailedFiles,
      canOpenSettings: false,
      canRetry: true,
    }
  }

  if (failedFileCount) {
    const statusPart = httpStatus ? ` (HTTP ${httpStatus})` : ''
    return {
      code: 'indexing-failed',
      title: 'Vault indexing failed',
      message: `${providerName ? `${providerName} ` : ''}failed to index ${failedFileCount} ${failedFileCount === 1 ? 'file' : 'files'}${statusPart}: ${rawMessage}`,
      providerId: context?.providerId,
      providerLabel: context?.providerLabel,
      modelId: context?.modelId,
      httpStatus,
      reason: rawMessage,
      failedFileCount,
      failedFiles: uniqueFailedFiles,
      canOpenSettings: true,
      canRetry: true,
    }
  }

  return {
    code: 'unknown',
    title: 'Vault search failed',
    message: providerName
      ? `${providerName}${httpStatus ? ` (HTTP ${httpStatus})` : ''}: ${rawMessage}`
      : rawMessage,
    providerId: context?.providerId,
    providerLabel: context?.providerLabel,
    modelId: context?.modelId,
    httpStatus,
    reason: rawMessage,
    canOpenSettings: true,
    canRetry: true,
  }
}
