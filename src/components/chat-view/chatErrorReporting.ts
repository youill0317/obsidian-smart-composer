import { App } from 'obsidian'

import { SmartComposerSettings } from '../../settings/schema/setting.types'
import {
  DiagnosticErrorSource,
  collectKnownSecrets,
  diagnosticsBuffer,
} from '../../utils/diagnostics/diagnostics'
import {
  ClassifiedError,
  classifyError,
  isAuthConfigException,
} from '../../utils/diagnostics/error-classifier'
import { ErrorModal } from '../modals/ErrorModal'

export type ReportChatErrorParams = {
  app: App
  settings: SmartComposerSettings
  error: unknown
  source: DiagnosticErrorSource
  modelId: string
  providerType?: string
  classified?: ClassifiedError
  logMessage: string
  onNonAuthError: (classified: ClassifiedError) => void
}

function formatErrorMessage(error: unknown): string {
  if (error instanceof Error) {
    return error.message
  }
  if (typeof error === 'string') {
    return error
  }
  if (error == null) {
    return 'Unknown'
  }
  if (
    typeof error === 'number' ||
    typeof error === 'boolean' ||
    typeof error === 'bigint'
  ) {
    return String(error)
  }
  try {
    return JSON.stringify(error) ?? 'Unknown'
  } catch {
    return 'Unknown'
  }
}

export function reportChatError({
  app,
  settings,
  error,
  source,
  modelId,
  providerType,
  classified,
  logMessage,
  onNonAuthError,
}: ReportChatErrorParams): void {
  const resolvedClassified = classified ?? classifyError(error)
  const resolvedProviderType =
    providerType ??
    settings.chatModels.find((m) => m.id === modelId)?.providerType

  diagnosticsBuffer.recordError(
    {
      source,
      category: resolvedClassified.category,
      providerType: resolvedProviderType,
      modelId,
      message: formatErrorMessage(error),
    },
    collectKnownSecrets(settings),
  )

  if (isAuthConfigException(error) && error instanceof Error) {
    new ErrorModal(
      app,
      'Error',
      error.message,
      'rawError' in error && error.rawError instanceof Error
        ? error.rawError.message
        : undefined,
      {
        showSettingsButton: true,
      },
    ).open()
    return
  }

  console.error(logMessage, error)
  onNonAuthError(resolvedClassified)
}
