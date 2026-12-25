import {
  LLMAPIKeyInvalidException,
  LLMAPIKeyNotSetException,
  LLMBaseUrlNotSetException,
  LLMModelNotFoundException,
  LLMRateLimitExceededException,
} from '../../core/llm/exception'

export type ErrorCategory =
  | 'auth'
  | 'rate_limit'
  | 'cors'
  | 'network_or_server'
  | 'model'
  | 'unknown'

export type ClassifiedError = {
  category: ErrorCategory
  title: string
  message: string
  guidance?: string
  retryable: boolean
  openSettingsRecommended: boolean
  rawMessage?: string
}

type ErrorLike = {
  name?: unknown
  message?: unknown
  status?: unknown
  statusCode?: unknown
  code?: unknown
  rawError?: unknown
  cause?: unknown
}

const CORS_GUIDANCE =
  'Check your custom provider base URL and headers (for example, enable "No Stainless headers" for OpenAI-compatible endpoints) in Settings.'

function extractStatus(error: unknown): number | undefined {
  if (!error || typeof error !== 'object') return undefined
  const record = error as ErrorLike
  if (typeof record.status === 'number') return record.status
  if (typeof record.statusCode === 'number') return record.statusCode
  if (record.rawError) {
    const rawStatus = extractStatus(record.rawError)
    if (rawStatus !== undefined) return rawStatus
  }
  if (record.cause) {
    const causeStatus = extractStatus(record.cause)
    if (causeStatus !== undefined) return causeStatus
  }
  return undefined
}

function extractCode(error: unknown): string | undefined {
  if (!error || typeof error !== 'object') return undefined
  const record = error as ErrorLike
  if (typeof record.code === 'string') return record.code
  if (record.rawError) {
    const rawCode = extractCode(record.rawError)
    if (rawCode !== undefined) return rawCode
  }
  if (record.cause) {
    const causeCode = extractCode(record.cause)
    if (causeCode !== undefined) return causeCode
  }
  return undefined
}

function extractMessages(error: unknown): {
  message: string
  rawMessage?: string
  combined: string
} {
  if (typeof error === 'string') {
    return { message: error, combined: error }
  }
  if (!error || typeof error !== 'object') {
    return { message: 'An unknown error occurred.', combined: '' }
  }
  const record = error as ErrorLike
  const message =
    typeof record.message === 'string' && record.message.trim().length > 0
      ? record.message.trim()
      : 'An unknown error occurred.'
  const rawMessage =
    record.rawError instanceof Error
      ? record.rawError.message
      : typeof record.rawError === 'string'
        ? record.rawError
        : record.cause instanceof Error
          ? record.cause.message
          : undefined
  const combined = [message, rawMessage].filter(Boolean).join(' ')
  return { message, rawMessage, combined }
}

export function isAuthConfigException(error: unknown): boolean {
  return (
    error instanceof LLMAPIKeyNotSetException ||
    error instanceof LLMAPIKeyInvalidException ||
    error instanceof LLMBaseUrlNotSetException
  )
}

export function classifyError(error: unknown): ClassifiedError {
  const { message, rawMessage, combined } = extractMessages(error)
  const status = extractStatus(error)
  const code = extractCode(error)?.toUpperCase()

  if (
    isAuthConfigException(error) ||
    status === 401 ||
    status === 403 ||
    /invalid api key|api key.*(not set|missing|invalid|required)|unauthorized|authentication failed|forbidden|base url.*(not set|required|missing)/i.test(
      combined,
    )
  ) {
    return {
      category: 'auth',
      title: 'Authentication or configuration error',
      message,
      retryable: true,
      openSettingsRecommended: true,
      rawMessage,
    }
  }

  if (
    error instanceof LLMRateLimitExceededException ||
    status === 429 ||
    /rate limit|too many requests|quota exceeded|resource_exhausted|\b429\b/i.test(
      combined,
    )
  ) {
    return {
      category: 'rate_limit',
      title: 'Rate limit exceeded',
      message,
      retryable: true,
      openSettingsRecommended: false,
      rawMessage,
    }
  }

  if (
    /\bcors\b|access-control-allow-origin|cross-origin|preflight/i.test(
      combined,
    )
  ) {
    return {
      category: 'cors',
      title: 'CORS error',
      message,
      guidance: CORS_GUIDANCE,
      retryable: true,
      openSettingsRecommended: true,
      rawMessage,
    }
  }

  if (
    error instanceof LLMModelNotFoundException ||
    (status === 404 && /model/i.test(combined)) ||
    /model.*(not found|does not exist|unsupported|not available|invalid)|invalid model|unknown model|does not have access to model/i.test(
      combined,
    )
  ) {
    return {
      category: 'model',
      title: 'Model error',
      message,
      retryable: true,
      openSettingsRecommended: true,
      rawMessage,
    }
  }

  if (
    (status !== undefined && (status >= 500 || status === 408)) ||
    (code !== undefined &&
      [
        'ECONNREFUSED',
        'ECONNRESET',
        'ENOTFOUND',
        'ETIMEDOUT',
        'EAI_AGAIN',
        'ERR_NETWORK',
      ].includes(code)) ||
    /failed to fetch|network\s?error|fetch failed|socket hang up|timed? ?out|timeout|bad gateway|service unavailable|internal server error|overloaded|\b50[0234]\b/i.test(
      combined,
    )
  ) {
    return {
      category: 'network_or_server',
      title: 'Network or server error',
      message,
      retryable: true,
      openSettingsRecommended: false,
      rawMessage,
    }
  }

  const mentionsBaseUrl = /base url|endpoint/i.test(combined)

  return {
    category: 'unknown',
    title: 'Request failed',
    message,
    retryable: true,
    openSettingsRecommended: mentionsBaseUrl,
    rawMessage,
  }
}
