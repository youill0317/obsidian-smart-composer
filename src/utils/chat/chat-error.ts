import { App } from 'obsidian'

import {
  LLMAPIKeyInvalidException,
  LLMAPIKeyNotSetException,
  LLMBaseUrlNotSetException,
  LLMModelNotFoundException,
  LLMRateLimitExceededException,
} from '../../core/llm/exception'

export type ChatErrorContext = 'compile' | 'stream' | 'live-voice'

export type NormalizedChatError = {
  title: string
  message: string
  details?: string
  showSettingsButton: boolean
}

type NormalizeChatErrorOptions = {
  context?: ChatErrorContext
  useVaultSearch?: boolean
}

function getRawErrorText(error: unknown): string | undefined {
  if (error instanceof Error) {
    const rawError = (error as { rawError?: unknown }).rawError
    if (rawError instanceof Error && rawError.message) {
      return rawError.message !== error.message
        ? `${error.message}\n${rawError.message}`
        : rawError.message
    }
    return error.message || error.name
  }
  if (typeof error === 'string') {
    return error.trim() || undefined
  }
  if (error != null) {
    try {
      return JSON.stringify(error)
    } catch {
      return String(error)
    }
  }
  return undefined
}

export function normalizeChatError(
  error: unknown,
  options: NormalizeChatErrorOptions = {},
): NormalizedChatError {
  const { context = 'stream', useVaultSearch = false } = options
  const rawDetails = getRawErrorText(error)
  const lowerMessage = (rawDetails ?? '').toLowerCase()

  if (error instanceof LLMAPIKeyNotSetException) {
    return {
      title: 'API key is not configured',
      message:
        'Add an API key for the selected provider in settings, then retry.',
      details: rawDetails,
      showSettingsButton: true,
    }
  }

  if (error instanceof LLMAPIKeyInvalidException) {
    return {
      title: 'Invalid API key',
      message:
        'The configured API key was rejected by the provider. Update it in settings and retry.',
      details: rawDetails,
      showSettingsButton: true,
    }
  }

  if (error instanceof LLMBaseUrlNotSetException) {
    return {
      title: 'Base URL is not configured',
      message:
        'Set a valid base URL for this provider in settings, then retry.',
      details: rawDetails,
      showSettingsButton: true,
    }
  }

  if (error instanceof LLMModelNotFoundException) {
    return {
      title: 'Model not found',
      message:
        'The selected model is unavailable. Choose another model in settings, or retry.',
      details: rawDetails,
      showSettingsButton: true,
    }
  }

  if (
    lowerMessage.includes('embedding model is not set') ||
    lowerMessage.includes('no embedding model') ||
    (lowerMessage.includes('embedding model') &&
      lowerMessage.includes('not found'))
  ) {
    return {
      title: 'Vault search could not run',
      message:
        'No embedding model is configured for Vault Chat. Choose an embedding model in settings, or retry.',
      details: rawDetails,
      showSettingsButton: true,
    }
  }

  if (
    error instanceof LLMRateLimitExceededException ||
    lowerMessage.includes('rate limit') ||
    lowerMessage.includes('too many requests') ||
    /\b429\b/.test(lowerMessage)
  ) {
    return {
      title: 'Rate limit reached',
      message:
        'The provider temporarily rate-limited this request. Wait a moment and retry.',
      details: rawDetails,
      showSettingsButton: false,
    }
  }

  if (lowerMessage.includes('refusing to fetch non-public url')) {
    return {
      title: 'Link could not be fetched',
      message:
        'Private or local network URLs cannot be fetched. Remove the link or use a public URL.',
      details: rawDetails,
      showSettingsButton: false,
    }
  }

  if (
    lowerMessage.includes('request timed out') ||
    lowerMessage.includes('timed out') ||
    lowerMessage.includes('etimedout') ||
    lowerMessage.includes('timeout')
  ) {
    return {
      title:
        context === 'compile' ? 'Link fetch timed out' : 'Request timed out',
      message:
        'The request took too long to respond. Check your connection and retry.',
      details: rawDetails,
      showSettingsButton: false,
    }
  }

  if (
    context === 'live-voice' &&
    (lowerMessage.includes('notallowederror') ||
      lowerMessage.includes('permission denied') ||
      lowerMessage.includes('microphone'))
  ) {
    return {
      title: 'Microphone access denied',
      message:
        'Allow microphone access in your system settings, then reconnect.',
      details: rawDetails,
      showSettingsButton: false,
    }
  }

  if (
    lowerMessage.includes('context length') ||
    lowerMessage.includes('maximum context') ||
    lowerMessage.includes('too many tokens') ||
    lowerMessage.includes('token limit')
  ) {
    return {
      title: 'Message exceeds model context limit',
      message:
        'This conversation or attached context is too large for the model. Remove some attachments or start a new chat.',
      details: rawDetails,
      showSettingsButton: false,
    }
  }

  if (
    lowerMessage.includes('failed to fetch') ||
    lowerMessage.includes('networkerror') ||
    lowerMessage.includes('econnrefused') ||
    lowerMessage.includes('enotfound') ||
    lowerMessage.includes('econnreset') ||
    lowerMessage.includes('err_internet_disconnected') ||
    lowerMessage.includes('connection closed') ||
    lowerMessage.includes('websocket')
  ) {
    return {
      title:
        context === 'live-voice'
          ? 'Live voice connection failed'
          : 'Connection failed',
      message:
        'Could not reach the server. Check your network connection and retry.',
      details: rawDetails,
      showSettingsButton: false,
    }
  }

  if (context === 'compile') {
    return {
      title: useVaultSearch
        ? 'Vault search could not run'
        : 'Could not prepare message',
      message: useVaultSearch
        ? 'Vault search failed while preparing your prompt. Retry or check details.'
        : 'Failed to load referenced notes or links. Retry or check details.',
      details: rawDetails,
      showSettingsButton: false,
    }
  }

  if (context === 'live-voice') {
    return {
      title: 'Live voice disconnected',
      message:
        'The live voice session encountered an error. Reconnect or check details.',
      details: rawDetails,
      showSettingsButton: false,
    }
  }

  return {
    title: 'Response failed',
    message:
      'The model could not complete this response. Retry or check details.',
    details: rawDetails,
    showSettingsButton: false,
  }
}

export function openSmartComposerSettings(app: App): void {
  // @ts-expect-error: setting property exists in Obsidian's App but is not typed
  app.setting?.open?.()
  // @ts-expect-error: setting property exists in Obsidian's App but is not typed
  app.setting?.openTabById?.('smart-composer')
}
