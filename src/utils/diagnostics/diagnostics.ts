import { SmartComposerSettings } from '../../settings/schema/setting.types'
import {
  getMcpTransportType,
  isRemoteMcpServerParameters,
} from '../../types/mcp.types'

import { ErrorCategory } from './error-classifier'

export type DiagnosticErrorSource = 'chat' | 'apply' | 'vector'

export type DiagnosticErrorEntry = {
  timestamp: string
  source: DiagnosticErrorSource
  category: ErrorCategory
  providerType?: string
  modelId?: string
  message: string
}

const DEFAULT_MAX_DIAGNOSTIC_ENTRIES = 50
const REDACTED_TOKEN = '[REDACTED]'
const REDACTED_PATH = '[REDACTED_PATH]'

const SENSITIVE_KEY_PATTERN = /key|token|secret|auth|header|pass|cookie/i

const BEARER_OR_BASIC_PATTERN = /\b(Bearer|Basic)\s+[A-Za-z0-9\-._~+/]+=*/gi

const AUTH_HEADER_PATTERN =
  /((?:authorization|x-api-key|api-key|x-auth-token|cookie|set-cookie)\s*[:=]\s*)(?:(?:Bearer|Basic)\s+)?[^\s,;'"}\]]+/gi

const KNOWN_API_KEY_PREFIX_PATTERN =
  /\b(?:sk-(?:proj-|ant-|or-v1-)?[A-Za-z0-9_-]{12,}|AIza[0-9A-Za-z_-]{20,}|ghp_[A-Za-z0-9]{20,}|xai-[A-Za-z0-9_-]{12,}|gsk_[A-Za-z0-9_-]{12,}|pplx-[A-Za-z0-9_-]{12,})\b/g

const QUERY_SECRET_PATTERN =
  /([?&](?:api_?key|key|token|access_token|secret)=)[^&\s'"]+/gi

const WINDOWS_PATH_PATTERN =
  /\b[A-Za-z]:[\\/](?:[^\s"'`<>|*?()[\]{},;]+[\\/])*[^\s"'`<>|*?()[\]{},;]+/g

const UNIX_PATH_PATTERN =
  /(^|[\s('"`:=])(\/(?:Users|home|var|tmp|etc|opt|Volumes|private|root|mnt|srv)\/[^\s"'`<>|*?()[\]{},;]+)/g

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

export function collectKnownSecrets(
  settings?: SmartComposerSettings | null,
): string[] {
  if (!settings) return []

  const secrets = new Set<string>()
  const addSecret = (value: unknown) => {
    if (typeof value === 'string') {
      const trimmed = value.trim()
      if (trimmed.length >= 4) {
        secrets.add(trimmed)
      }
    }
  }

  for (const provider of settings.providers) {
    addSecret(provider.apiKey)
    if ('oauth' in provider && provider.oauth) {
      addSecret(provider.oauth.accessToken)
      addSecret(provider.oauth.refreshToken)
      addSecret(provider.oauth.idToken)
    }
    if (provider.additionalSettings) {
      for (const [key, value] of Object.entries(provider.additionalSettings)) {
        if (SENSITIVE_KEY_PATTERN.test(key)) {
          addSecret(value)
        }
      }
    }
  }

  for (const server of settings.mcp.servers) {
    if (isRemoteMcpServerParameters(server.parameters)) {
      if (server.parameters.headers) {
        for (const value of Object.values(server.parameters.headers)) {
          addSecret(value)
        }
      }
    } else if (server.parameters.env) {
      for (const value of Object.values(server.parameters.env)) {
        addSecret(value)
      }
    }
  }

  return Array.from(secrets).sort((a, b) => b.length - a.length)
}

export function redactText(text: string, knownSecrets: string[] = []): string {
  let result = text

  for (const secret of knownSecrets) {
    if (!secret) continue
    result = result.replace(
      new RegExp(escapeRegExp(secret), 'g'),
      REDACTED_TOKEN,
    )
  }

  result = result.replace(AUTH_HEADER_PATTERN, `$1${REDACTED_TOKEN}`)
  result = result.replace(BEARER_OR_BASIC_PATTERN, `$1 ${REDACTED_TOKEN}`)
  result = result.replace(KNOWN_API_KEY_PREFIX_PATTERN, REDACTED_TOKEN)
  result = result.replace(QUERY_SECRET_PATTERN, `$1${REDACTED_TOKEN}`)
  result = result.replace(WINDOWS_PATH_PATTERN, REDACTED_PATH)
  result = result.replace(UNIX_PATH_PATTERN, `$1${REDACTED_PATH}`)

  return result
}

export class DiagnosticsBuffer {
  private entries: DiagnosticErrorEntry[] = []

  constructor(
    private readonly maxEntries: number = DEFAULT_MAX_DIAGNOSTIC_ENTRIES,
  ) {}

  recordError(
    entry: Omit<DiagnosticErrorEntry, 'timestamp'> & { timestamp?: string },
    knownSecrets: string[] = [],
  ): DiagnosticErrorEntry {
    const sanitizedEntry: DiagnosticErrorEntry = {
      timestamp: entry.timestamp ?? new Date().toISOString(),
      source: entry.source,
      category: entry.category,
      providerType: entry.providerType,
      modelId: entry.modelId,
      message: redactText(entry.message, knownSecrets),
    }

    this.entries.push(sanitizedEntry)
    if (this.entries.length > this.maxEntries) {
      this.entries = this.entries.slice(-this.maxEntries)
    }

    return sanitizedEntry
  }

  getEntries(): DiagnosticErrorEntry[] {
    return [...this.entries]
  }

  clear(): void {
    this.entries = []
  }
}

export const diagnosticsBuffer = new DiagnosticsBuffer(
  DEFAULT_MAX_DIAGNOSTIC_ENTRIES,
)

export type BuildDiagnosticsReportParams = {
  pluginVersion: string
  obsidianVersion: string
  settings: SmartComposerSettings
  recentErrors?: DiagnosticErrorEntry[]
  generatedAt?: string
}

export function buildDiagnosticsReport({
  pluginVersion,
  obsidianVersion,
  settings,
  recentErrors = diagnosticsBuffer.getEntries(),
  generatedAt = new Date().toISOString(),
}: BuildDiagnosticsReportParams): string {
  const knownSecrets = collectKnownSecrets(settings)

  const chatModel = settings.chatModels.find(
    (model) => model.id === settings.chatModelId,
  )
  const applyModel = settings.chatModels.find(
    (model) => model.id === settings.applyModelId,
  )
  const embeddingModel = settings.embeddingModels.find(
    (model) => model.id === settings.embeddingModelId,
  )

  const configuredProviders = settings.providers.map((provider) => {
    const hasApiKey = Boolean(provider.apiKey?.trim())
    const hasOAuth = Boolean('oauth' in provider && provider.oauth?.accessToken)
    const hasCustomBaseUrl = Boolean(provider.baseUrl?.trim())
    return `- ${provider.id} (type: ${provider.type}, apiKey: ${hasApiKey ? 'configured' : 'unset'}, oauth: ${hasOAuth ? 'connected' : 'none'}, customBaseUrl: ${hasCustomBaseUrl ? 'yes' : 'no'})`
  })

  const mcpServers = settings.mcp.servers.map((server) => {
    const transport = getMcpTransportType(server.parameters)
    if (isRemoteMcpServerParameters(server.parameters)) {
      const headerCount = server.parameters.headers
        ? Object.keys(server.parameters.headers).length
        : 0
      return `- ${server.id} (enabled: ${server.enabled ? 'yes' : 'no'}, transport: ${transport}, headers: ${headerCount})`
    }
    const envVarCount = server.parameters.env
      ? Object.keys(server.parameters.env).length
      : 0
    return `- ${server.id} (enabled: ${server.enabled ? 'yes' : 'no'}, transport: ${transport}, envVars: ${envVarCount})`
  })

  const errorLines =
    recentErrors.length === 0
      ? ['- None recorded in this session']
      : recentErrors.map((entry) => {
          const metaParts = [
            entry.providerType ? `provider=${entry.providerType}` : null,
            entry.modelId ? `model=${entry.modelId}` : null,
          ].filter(Boolean)
          const metaSuffix =
            metaParts.length > 0 ? ` (${metaParts.join(', ')})` : ''
          return `- [${entry.timestamp}] [${entry.source}] [${entry.category}]${metaSuffix}: ${entry.message}`
        })

  const lines = [
    '## Smart Composer Diagnostics',
    '',
    `- Generated at: ${generatedAt}`,
    `- Plugin version: ${pluginVersion}`,
    `- Obsidian version: ${obsidianVersion}`,
    '',
    '### Active Models',
    `- Chat model: ${settings.chatModelId}${chatModel ? ` (${chatModel.providerType})` : ''}`,
    `- Apply model: ${settings.applyModelId}${applyModel ? ` (${applyModel.providerType})` : ''}`,
    `- Embedding model: ${settings.embeddingModelId}${embeddingModel ? ` (${embeddingModel.providerType})` : ''}`,
    '',
    '### Chat Options',
    `- Include current file content: ${settings.chatOptions.includeCurrentFileContent ? 'yes' : 'no'}`,
    `- Tools enabled: ${settings.chatOptions.enableTools ? 'yes' : 'no'}`,
    `- Max auto iterations: ${settings.chatOptions.maxAutoIterations}`,
    '',
    `### Providers (${configuredProviders.length})`,
    ...configuredProviders,
    '',
    `### MCP Servers (${mcpServers.length})`,
    ...(mcpServers.length > 0 ? mcpServers : ['- None configured']),
    '',
    `### Recent Errors (${recentErrors.length})`,
    ...errorLines,
  ]

  return redactText(lines.join('\n'), knownSecrets)
}

export function exportDiagnosticsFile(
  report: string,
  filename = `smart-composer-diagnostics-${new Date().toISOString().slice(0, 10)}.md`,
): void {
  const blob = new Blob([report], { type: 'text/markdown;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  document.body.appendChild(link)
  link.click()
  document.body.removeChild(link)
  URL.revokeObjectURL(url)
}
