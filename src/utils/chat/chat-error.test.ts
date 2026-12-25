import {
  LLMAPIKeyInvalidException,
  LLMAPIKeyNotSetException,
  LLMBaseUrlNotSetException,
  LLMModelNotFoundException,
  LLMRateLimitExceededException,
} from '../../core/llm/exception'

import { normalizeChatError } from './chat-error'

describe('normalizeChatError', () => {
  it('maps configuration exceptions with showSettingsButton enabled', () => {
    const missingKey = normalizeChatError(
      new LLMAPIKeyNotSetException('OpenAI API key is missing'),
    )
    expect(missingKey.title).toBe('API key is not configured')
    expect(missingKey.showSettingsButton).toBe(true)
    expect(missingKey.details).toContain('OpenAI API key is missing')

    const invalidKey = normalizeChatError(
      new LLMAPIKeyInvalidException('Invalid API key', new Error('401')),
    )
    expect(invalidKey.title).toBe('Invalid API key')
    expect(invalidKey.showSettingsButton).toBe(true)
    expect(invalidKey.details).toContain('401')

    const missingBaseUrl = normalizeChatError(
      new LLMBaseUrlNotSetException('Base URL is missing'),
    )
    expect(missingBaseUrl.title).toBe('Base URL is not configured')
    expect(missingBaseUrl.showSettingsButton).toBe(true)

    const missingModel = normalizeChatError(
      new LLMModelNotFoundException('Model foo not found'),
    )
    expect(missingModel.title).toBe('Model not found')
    expect(missingModel.showSettingsButton).toBe(true)
  })

  it('maps missing embedding model errors to Vault search configuration guidance', () => {
    const result = normalizeChatError(new Error('Embedding model is not set'), {
      context: 'compile',
      useVaultSearch: true,
    })
    expect(result.title).toBe('Vault search could not run')
    expect(result.showSettingsButton).toBe(true)
    expect(result.details).toBe('Embedding model is not set')
  })

  it('maps URL timeouts and non-public URL rejections', () => {
    const timeout = normalizeChatError(
      new Error('Request timed out: https://example.com'),
      { context: 'compile' },
    )
    expect(timeout.title).toBe('Link fetch timed out')
    expect(timeout.showSettingsButton).toBe(false)

    const nonPublic = normalizeChatError(
      new Error('Refusing to fetch non-public URL: http://127.0.0.1:8080'),
      { context: 'compile' },
    )
    expect(nonPublic.title).toBe('Link could not be fetched')
    expect(nonPublic.showSettingsButton).toBe(false)
  })

  it('maps rate limits and network errors without blocking settings prompts', () => {
    const rateLimit = normalizeChatError(
      new LLMRateLimitExceededException('429 Too Many Requests'),
    )
    expect(rateLimit.title).toBe('Rate limit reached')
    expect(rateLimit.showSettingsButton).toBe(false)

    const network = normalizeChatError(new Error('Failed to fetch'), {
      context: 'stream',
    })
    expect(network.title).toBe('Connection failed')
    expect(network.showSettingsButton).toBe(false)
  })

  it('maps live voice connection and fallback errors cleanly', () => {
    const socketClosed = normalizeChatError(
      new Error('Gemini Live connection closed (code 1006)'),
      { context: 'live-voice' },
    )
    expect(socketClosed.title).toBe('Live voice connection failed')
    expect(socketClosed.showSettingsButton).toBe(false)

    const unknown = normalizeChatError(new Error('Unexpected SDK payload'), {
      context: 'stream',
    })
    expect(unknown.title).toBe('Response failed')
    expect(unknown.details).toBe('Unexpected SDK payload')
    expect(unknown.showSettingsButton).toBe(false)
  })
})
