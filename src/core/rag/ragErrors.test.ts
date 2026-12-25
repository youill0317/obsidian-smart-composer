import {
  LLMAPIKeyInvalidException,
  LLMAPIKeyNotSetException,
  LLMBaseUrlNotSetException,
  LLMRateLimitExceededException,
} from '../llm/exception'

import { classifyRAGError, formatRAGErrorLog } from './ragErrors'

describe('classifyRAGError and formatRAGErrorLog', () => {
  it('sets canOpenSettings for API key and base URL errors', () => {
    const missingKey = classifyRAGError(
      new LLMAPIKeyNotSetException('API key missing'),
      { providerId: 'openai', providerLabel: 'OpenAI' },
    )
    expect(missingKey.canOpenSettings).toBe(true)
    expect(missingKey.message).toContain('OpenAI')

    const invalidKey = classifyRAGError(
      new LLMAPIKeyInvalidException('Invalid API key'),
      { providerId: 'openai', providerLabel: 'OpenAI' },
    )
    expect(invalidKey.canOpenSettings).toBe(true)

    const missingBaseUrl = classifyRAGError(
      new LLMBaseUrlNotSetException('Base URL missing'),
      { providerId: 'ollama', providerLabel: 'Ollama' },
    )
    expect(missingBaseUrl.canOpenSettings).toBe(true)

    const rateLimit = classifyRAGError(
      new LLMRateLimitExceededException('Rate limit exceeded'),
      { providerId: 'openai', providerLabel: 'OpenAI' },
    )
    expect(rateLimit.canOpenSettings).toBe(false)
  })

  it('strips raw stack traces from user-facing messages', () => {
    const summary = classifyRAGError(
      new Error(
        'Connection refused\n    at TCPConnectWrap.afterConnect (node:net:1555:16)\n    at Object.<anonymous> (index.js:1:1)',
      ),
    )
    expect(summary.message).toBe('Connection refused')
    expect(summary.message).not.toContain('at TCPConnectWrap')
  })

  it('formats failed file details for ErrorModal logs', () => {
    const summary = classifyRAGError(new Error('Invalid chunk input'), {
      providerId: 'openai',
      providerLabel: 'OpenAI',
      failedFiles: [
        { path: 'notes/a.md', error: 'Invalid chunk input' },
        { path: 'notes/b.md', error: 'Upstream 500' },
      ],
    })

    expect(formatRAGErrorLog(summary)).toBe(
      'notes/a.md: Invalid chunk input\nnotes/b.md: Upstream 500',
    )
  })

  it('returns undefined log when message already matches reason and no failed files exist', () => {
    const summary = classifyRAGError(new Error('Disk full'))
    expect(formatRAGErrorLog(summary)).toBeUndefined()
  })
})
