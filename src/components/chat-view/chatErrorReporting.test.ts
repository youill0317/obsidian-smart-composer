import { App } from 'obsidian'

import {
  LLMAPIKeyInvalidException,
  LLMAPIKeyNotSetException,
  LLMBaseUrlNotSetException,
} from '../../core/llm/exception'
import {
  SmartComposerSettings,
  smartComposerSettingsSchema,
} from '../../settings/schema/setting.types'
import { diagnosticsBuffer } from '../../utils/diagnostics/diagnostics'
import { ClassifiedError } from '../../utils/diagnostics/error-classifier'
import { ErrorModal } from '../modals/ErrorModal'

import { reportChatError } from './chatErrorReporting'

const mockOpen = jest.fn()

jest.mock('../modals/ErrorModal', () => ({
  ErrorModal: jest.fn().mockImplementation(() => ({
    open: mockOpen,
  })),
}))

function createSettings(
  overrides: Partial<SmartComposerSettings> = {},
): SmartComposerSettings {
  const base = smartComposerSettingsSchema.parse({})
  return {
    ...base,
    ...overrides,
  }
}

describe('reportChatError', () => {
  const app = {} as App
  let consoleErrorSpy: jest.SpyInstance

  beforeEach(() => {
    diagnosticsBuffer.clear()
    jest.clearAllMocks()
    consoleErrorSpy = jest.spyOn(console, 'error').mockImplementation(() => {})
  })

  afterEach(() => {
    consoleErrorSpy.mockRestore()
  })

  it('opens ErrorModal with rawError details and settings button for auth config exceptions with rawError', () => {
    const settings = createSettings()
    const rawError = new Error('401 Unauthorized: invalid token')
    const error = new LLMAPIKeyInvalidException('API key is invalid', rawError)
    const onNonAuthError = jest.fn()

    reportChatError({
      app,
      settings,
      error,
      source: 'chat',
      modelId: settings.chatModelId,
      logMessage: 'Failed to compile message',
      onNonAuthError,
    })

    expect(ErrorModal).toHaveBeenCalledTimes(1)
    expect(ErrorModal).toHaveBeenCalledWith(
      app,
      'Error',
      'API key is invalid',
      '401 Unauthorized: invalid token',
      { showSettingsButton: true },
    )
    expect(mockOpen).toHaveBeenCalledTimes(1)
    expect(consoleErrorSpy).not.toHaveBeenCalled()
    expect(onNonAuthError).not.toHaveBeenCalled()

    const entries = diagnosticsBuffer.getEntries()
    expect(entries).toHaveLength(1)
    expect(entries[0]).toMatchObject({
      source: 'chat',
      category: 'auth',
      modelId: settings.chatModelId,
      message: 'API key is invalid',
    })
  })

  it('opens ErrorModal with undefined log for auth config exceptions without rawError', () => {
    const settings = createSettings()
    const onNonAuthError = jest.fn()

    for (const error of [
      new LLMAPIKeyNotSetException('API key not set'),
      new LLMBaseUrlNotSetException('Base URL not set'),
    ]) {
      jest.clearAllMocks()

      reportChatError({
        app,
        settings,
        error,
        source: 'apply',
        modelId: settings.applyModelId,
        logMessage: 'Failed to apply changes',
        onNonAuthError,
      })

      expect(ErrorModal).toHaveBeenCalledTimes(1)
      expect(ErrorModal).toHaveBeenCalledWith(
        app,
        'Error',
        error.message,
        undefined,
        { showSettingsButton: true },
      )
      expect(mockOpen).toHaveBeenCalledTimes(1)
      expect(consoleErrorSpy).not.toHaveBeenCalled()
      expect(onNonAuthError).not.toHaveBeenCalled()
    }
  })

  it('logs and calls onNonAuthError with classified error for non-auth errors', () => {
    const settings = createSettings()
    const error = new Error('503 Service Unavailable')
    const onNonAuthError = jest.fn()

    reportChatError({
      app,
      settings,
      error,
      source: 'apply',
      modelId: settings.applyModelId,
      logMessage: 'Failed to apply changes',
      onNonAuthError,
    })

    expect(ErrorModal).not.toHaveBeenCalled()
    expect(consoleErrorSpy).toHaveBeenCalledWith(
      'Failed to apply changes',
      error,
    )
    expect(onNonAuthError).toHaveBeenCalledTimes(1)
    expect(onNonAuthError).toHaveBeenCalledWith(
      expect.objectContaining({
        category: 'network_or_server',
        message: '503 Service Unavailable',
      }),
    )

    const entries = diagnosticsBuffer.getEntries()
    expect(entries).toHaveLength(1)
    expect(entries[0]).toMatchObject({
      source: 'apply',
      category: 'network_or_server',
      modelId: settings.applyModelId,
      message: '503 Service Unavailable',
    })
  })

  it('uses pre-classified error when provided', () => {
    const settings = createSettings()
    const error = new Error('custom failure')
    const preClassified: ClassifiedError = {
      category: 'rate_limit',
      title: 'Rate limit exceeded',
      message: 'custom failure',
      retryable: true,
      openSettingsRecommended: false,
    }
    const onNonAuthError = jest.fn()

    reportChatError({
      app,
      settings,
      error,
      source: 'chat',
      modelId: settings.chatModelId,
      classified: preClassified,
      logMessage: 'Failed to compile message',
      onNonAuthError,
    })

    expect(onNonAuthError).toHaveBeenCalledWith(preClassified)
    expect(diagnosticsBuffer.getEntries()[0].category).toBe('rate_limit')
  })

  it('handles non-Error thrown values safely in diagnostics and onNonAuthError', () => {
    const settings = createSettings()
    const onNonAuthError = jest.fn()

    reportChatError({
      app,
      settings,
      error: 'string rejection',
      source: 'chat',
      modelId: settings.chatModelId,
      logMessage: 'Failed to compile message',
      onNonAuthError,
    })

    reportChatError({
      app,
      settings,
      error: null,
      source: 'chat',
      modelId: settings.chatModelId,
      logMessage: 'Failed to compile message',
      onNonAuthError,
    })

    reportChatError({
      app,
      settings,
      error: undefined,
      source: 'chat',
      modelId: settings.chatModelId,
      logMessage: 'Failed to compile message',
      onNonAuthError,
    })

    reportChatError({
      app,
      settings,
      error: { payload: 'sensitive-request-body', status: 500 },
      source: 'chat',
      modelId: settings.chatModelId,
      logMessage: 'Failed to compile message',
      onNonAuthError,
    })

    expect(ErrorModal).not.toHaveBeenCalled()
    expect(onNonAuthError).toHaveBeenCalledTimes(4)
    expect(consoleErrorSpy).toHaveBeenCalledTimes(4)

    const entries = diagnosticsBuffer.getEntries()
    expect(entries.map((entry) => entry.message)).toEqual([
      'string rejection',
      'Unknown',
      'Unknown',
      'Unknown',
    ])
  })

  it('redacts known secrets from settings before recording diagnostics', () => {
    const base = createSettings()
    const secretKey = 'custom-provider-secret-98765'
    const settings = createSettings({
      providers: base.providers.map((provider, index) =>
        index === 0 ? { ...provider, apiKey: secretKey } : provider,
      ),
    })
    const onNonAuthError = jest.fn()

    reportChatError({
      app,
      settings,
      error: new Error(`Request failed with key ${secretKey}`),
      source: 'chat',
      modelId: settings.chatModelId,
      logMessage: 'Failed to generate response',
      onNonAuthError,
    })

    const entries = diagnosticsBuffer.getEntries()
    expect(entries).toHaveLength(1)
    expect(entries[0].message).not.toContain(secretKey)
    expect(entries[0].message).toContain('[REDACTED]')
  })

  it('resolves providerType from settings.chatModels when omitted and respects explicit providerType', () => {
    const settings = createSettings()
    const targetModel = settings.chatModels[0]
    const onNonAuthError = jest.fn()

    reportChatError({
      app,
      settings,
      error: new Error('network error'),
      source: 'chat',
      modelId: targetModel.id,
      logMessage: 'Failed to compile message',
      onNonAuthError,
    })

    reportChatError({
      app,
      settings,
      error: new Error('network error'),
      source: 'chat',
      modelId: targetModel.id,
      providerType: 'custom-provider-override',
      logMessage: 'Failed to generate response',
      onNonAuthError,
    })

    reportChatError({
      app,
      settings,
      error: new Error('network error'),
      source: 'chat',
      modelId: 'non-existent-model-id',
      logMessage: 'Failed to compile message',
      onNonAuthError,
    })

    const entries = diagnosticsBuffer.getEntries()
    expect(entries[0].providerType).toBe(targetModel.providerType)
    expect(entries[1].providerType).toBe('custom-provider-override')
    expect(entries[2].providerType).toBeUndefined()
  })
})
