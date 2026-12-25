import {
  LLMAPIKeyInvalidException,
  LLMAPIKeyNotSetException,
  LLMBaseUrlNotSetException,
  LLMModelNotFoundException,
  LLMRateLimitExceededException,
} from '../../core/llm/exception'

import { classifyError, isAuthConfigException } from './error-classifier'

describe('classifyError', () => {
  it('classifies auth and config LLM exceptions', () => {
    for (const err of [
      new LLMAPIKeyNotSetException('API key missing'),
      new LLMAPIKeyInvalidException('Invalid API key'),
      new LLMBaseUrlNotSetException('Base URL not set'),
    ]) {
      expect(isAuthConfigException(err)).toBe(true)
      const classified = classifyError(err)
      expect(classified.category).toBe('auth')
      expect(classified.openSettingsRecommended).toBe(true)
    }
  })

  it('classifies HTTP 401 and 403 errors as auth', () => {
    const err = Object.assign(new Error('Request failed'), { status: 401 })
    const classified = classifyError(err)
    expect(classified.category).toBe('auth')
    expect(classified.openSettingsRecommended).toBe(true)
    expect(isAuthConfigException(err)).toBe(false)
  })

  it('classifies rate limit exceptions and 429 status as rate_limit', () => {
    const byException = classifyError(
      new LLMRateLimitExceededException('Too many requests'),
    )
    expect(byException.category).toBe('rate_limit')
    expect(byException.retryable).toBe(true)
    expect(byException.openSettingsRecommended).toBe(false)

    const byStatus = classifyError(
      Object.assign(new Error('Slow down'), { status: 429 }),
    )
    expect(byStatus.category).toBe('rate_limit')
    expect(byStatus.retryable).toBe(true)
  })

  it('classifies CORS errors with actionable guidance and settings link', () => {
    const err = new Error(
      'Access to fetch at https://custom.example.com/v1/chat/completions has been blocked by CORS policy: No Access-Control-Allow-Origin header',
    )
    const classified = classifyError(err)
    expect(classified.category).toBe('cors')
    expect(classified.openSettingsRecommended).toBe(true)
    expect(classified.retryable).toBe(true)
    expect(classified.guidance).toMatch(/base URL/i)
    expect(classified.guidance).toMatch(/header/i)
  })

  it('classifies 5xx and network errors as network_or_server', () => {
    const serverErr = Object.assign(new Error('Internal Server Error'), {
      status: 500,
    })
    expect(classifyError(serverErr).category).toBe('network_or_server')
    expect(classifyError(serverErr).retryable).toBe(true)
    expect(classifyError(serverErr).openSettingsRecommended).toBe(false)

    const netErr = Object.assign(new Error('connect ECONNREFUSED'), {
      code: 'ECONNREFUSED',
    })
    expect(classifyError(netErr).category).toBe('network_or_server')
  })

  it('classifies model errors as model with settings recommended', () => {
    const byException = classifyError(
      new LLMModelNotFoundException('Model gpt-99 not found'),
    )
    expect(byException.category).toBe('model')
    expect(byException.openSettingsRecommended).toBe(true)

    const byStatus = classifyError(
      Object.assign(new Error('The model foo does not exist'), { status: 404 }),
    )
    expect(byStatus.category).toBe('model')
  })

  it('falls back to unknown for unrecognized errors', () => {
    const classified = classifyError(
      new Error('No file is currently open to apply changes.'),
    )
    expect(classified.category).toBe('unknown')
    expect(classified.retryable).toBe(true)
    expect(classified.openSettingsRecommended).toBe(false)
  })
})
