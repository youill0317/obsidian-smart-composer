import { APIUserAbortError as AnthropicAPIUserAbortError } from '@anthropic-ai/sdk'
import { APIUserAbortError as OpenAIAPIUserAbortError } from 'openai'

import { createAbortError, isAbortError } from './abort'

describe('createAbortError', () => {
  it('returns an Error with name AbortError and default or custom message', () => {
    const defaultErr = createAbortError()
    expect(defaultErr).toBeInstanceOf(Error)
    expect(defaultErr.name).toBe('AbortError')
    expect(defaultErr.message).toBe('Aborted')

    const customErr = createAbortError('Request aborted')
    expect(customErr).toBeInstanceOf(Error)
    expect(customErr.name).toBe('AbortError')
    expect(customErr.message).toBe('Request aborted')
  })
})

describe('isAbortError', () => {
  it('returns true for standard DOMException AbortError and createAbortError', () => {
    expect(isAbortError(new DOMException('Aborted', 'AbortError'))).toBe(true)
    expect(isAbortError(createAbortError())).toBe(true)
    expect(isAbortError(createAbortError('Request aborted'))).toBe(true)
  })

  it('returns true for real openai and @anthropic-ai/sdk APIUserAbortError instances', () => {
    const openAIError = new OpenAIAPIUserAbortError()
    const anthropicError = new AnthropicAPIUserAbortError()

    expect(isAbortError(openAIError)).toBe(true)
    expect(isAbortError(anthropicError)).toBe(true)
  })

  it('returns true for any error when signal.aborted is true', () => {
    const controller = new AbortController()
    controller.abort()

    expect(isAbortError(new Error('network'), controller.signal)).toBe(true)
    expect(isAbortError('unknown', controller.signal)).toBe(true)
    expect(isAbortError(null, controller.signal)).toBe(true)
  })

  it('returns false for non-abort errors when signal is absent or not aborted', () => {
    const controller = new AbortController()

    expect(isAbortError(new Error('network'))).toBe(false)
    expect(isAbortError(new Error('network'), controller.signal)).toBe(false)
    expect(isAbortError('AbortError')).toBe(false)
    expect(isAbortError(null)).toBe(false)
    expect(isAbortError(undefined)).toBe(false)
    expect(isAbortError(Object.create(null))).toBe(false)
  })
})
