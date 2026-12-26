import type { SecretStorage } from 'obsidian'
import { z } from 'zod'

import { PLAN_PROVIDER_TYPES } from '../constants'
import {
  McpServerConfig,
  isRemoteMcpServerParameters,
  mcpServerConfigSchema,
} from '../types/mcp.types'
import { LLMProvider, llmProviderSchema } from '../types/provider.types'

import {
  SettingsUpdate,
  SmartComposerSettings,
  smartComposerSettingsSchema,
} from './schema/setting.types'
import { parseSmartComposerSettings } from './schema/settings'

// The API has no way to delete an entry, so removed ones are emptied.
type Storage = Pick<SecretStorage, 'getSecret' | 'setSecret'>

const payloadSchema = z.object({
  apiKey: z.string().optional(),
  oauth: z.unknown().optional(),
})

const mcpHeadersPayloadSchema = z.object({
  headers: z.record(z.string(), z.string()),
})

function credentials(provider: LLMProvider) {
  return {
    apiKey: provider.apiKey === '' ? undefined : provider.apiKey,
    oauth: 'oauth' in provider ? provider.oauth : undefined,
  }
}

function hasCredentials(provider: LLMProvider) {
  const value = credentials(provider)
  return !!value.apiKey || !!value.oauth
}

function mcpHeaders(
  server: McpServerConfig,
): Record<string, string> | undefined {
  if (!isRemoteMcpServerParameters(server.parameters)) return undefined
  const headers = server.parameters.headers
  return headers && Object.keys(headers).length > 0 ? headers : undefined
}

function hasMcpCredentials(server: McpServerConfig) {
  return !!mcpHeaders(server)
}

function ownsSecret(id: string) {
  return /^smart-composer-[a-z0-9-]+$/.test(id)
}

// Keychain IDs allow lowercase letters, digits and dashes, up to 64 characters.
function secretId(provider: LLMProvider, n = 1) {
  const name = provider.id
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
  const suffix = n > 1 ? `-${n}` : ''
  return (
    ('smart-composer-' + (name || 'provider')).slice(0, 64 - suffix.length) +
    suffix
  )
}

function mcpSecretId(server: McpServerConfig, n = 1) {
  const name = server.id
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
  const suffix = n > 1 ? `-${n}` : ''
  return (
    ('smart-composer-mcp-' + (name || 'server')).slice(0, 64 - suffix.length) +
    suffix
  )
}

// API keys are stored as is. Subscription tokens, and entries under the
// generated IDs of 1.2.22 and earlier, hold a JSON payload.
function holdsPayload(provider: LLMProvider, id: string) {
  return (
    PLAN_PROVIDER_TYPES.includes(provider.type) ||
    /^smart-composer-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(
      id,
    )
  )
}

// Only the references removed by the v20 -> v21 (openai-plan) and v24 -> v25
// (anthropic-plan, gemini-plan) migrations.
function legacyReferences(data: unknown): string[] {
  const { providers, version } =
    (data as { providers?: unknown; version?: unknown } | null) ?? {}
  if (
    !Array.isArray(providers) ||
    typeof version !== 'number' ||
    version >= 25
  ) {
    return []
  }
  return providers
    .filter((provider) => {
      const type = (provider as { type?: unknown } | null)?.type
      return (
        (type === 'openai-plan' && version < 21) ||
        type === 'anthropic-plan' ||
        type === 'gemini-plan'
      )
    })
    .map(
      (provider) =>
        (provider as { credentialsSecretId?: unknown } | null)
          ?.credentialsSecretId,
    )
    .filter((id): id is string => typeof id === 'string' && ownsSecret(id))
}

/**
 * Runtime settings contain resolved credentials; only persist() may serialize
 * them. The public SecretStorage API cannot acknowledge durable disk writes.
 */
export class CredentialSettingsStore {
  settings: SmartComposerSettings = smartComposerSettingsSchema.parse({})
  private knownRefs = new Set<string>()
  private syncedSecrets = new Map<string, string>()
  private lastDiskJson: string | undefined
  private warned = new Set<string>()
  private queue: Promise<void> = Promise.resolve()

  constructor(
    private storage: Storage | undefined,
    private saveData: (settings: SmartComposerSettings) => Promise<void>,
    private notify: (message: string) => void,
    private onSaved: (settings: SmartComposerSettings) => void = () => {},
  ) {}

  get hasKeychain() {
    return !!this.storage
  }

  async load(data: unknown) {
    this.syncedSecrets.clear()
    this.lastDiskJson =
      data !== null && typeof data === 'object' && !Array.isArray(data)
        ? JSON.stringify(data)
        : undefined
    const parsed = parseSmartComposerSettings(data)
    // Migrations may drop references; keep them known so their secrets are
    // cleared after the migrated settings are saved.
    this.knownRefs = new Set([
      ...this.references(parsed),
      ...legacyReferences(data),
    ])
    this.settings = {
      ...parsed,
      providers: parsed.providers.map((provider) => {
        const id = provider.credentialsSecretId
        // Plaintext is authoritative after a fallback, including interrupted
        // migrations. Never restore an older Keychain value over it.
        if (!id || hasCredentials(provider)) return provider
        try {
          if (!this.storage || !ownsSecret(id)) throw new Error()
          const value = this.storage.getSecret(id)
          if (!value) throw new Error()
          const payload = holdsPayload(provider, id)
            ? payloadSchema.parse(JSON.parse(value))
            : { apiKey: value }
          const resolved = llmProviderSchema.parse({ ...provider, ...payload })
          if (!hasCredentials(resolved)) throw new Error()
          this.syncedSecrets.set(id, value)
          return resolved
        } catch {
          // Preserve an unresolved reference through unrelated settings saves.
          return provider
        }
      }),
      mcp: {
        ...parsed.mcp,
        servers: parsed.mcp.servers.map((server) => {
          const id = server.credentialsSecretId
          if (
            !id ||
            !isRemoteMcpServerParameters(server.parameters) ||
            hasMcpCredentials(server)
          ) {
            return server
          }
          try {
            if (!this.storage || !ownsSecret(id)) throw new Error()
            const value = this.storage.getSecret(id)
            if (!value) throw new Error()
            const payload = mcpHeadersPayloadSchema.parse(JSON.parse(value))
            if (Object.keys(payload.headers).length === 0) throw new Error()
            const resolved = mcpServerConfigSchema.parse({
              ...server,
              parameters: {
                ...server.parameters,
                headers: payload.headers,
              },
            })
            this.syncedSecrets.set(id, value)
            return resolved
          } catch {
            // Preserve an unresolved reference through unrelated settings saves.
            return server
          }
        }),
      },
    }
    try {
      await this.persist(this.settings, true)
    } catch {
      this.notify('Smart Composer settings could not be saved.')
    }
  }

  update(update: SettingsUpdate): Promise<void> {
    // Serialize the settings file and credential writes together. Evaluate
    // functional updates only when their turn starts, against the latest state.
    const operation = this.queue.then(async () => {
      const proposed =
        typeof update === 'function' ? update(this.settings) : update
      const result = smartComposerSettingsSchema.safeParse(proposed)
      if (!result.success) {
        throw new Error(
          'Invalid Smart Composer settings. Changes were not saved.',
        )
      }
      await this.persist(result.data)
    })
    this.queue = operation.catch(() => {})
    return operation
  }

  private references(settings: SmartComposerSettings) {
    return new Set([
      ...settings.providers
        .map((provider) => provider.credentialsSecretId)
        .filter((id): id is string => !!id && ownsSecret(id)),
      ...settings.mcp.servers
        .map((server) => server.credentialsSecretId)
        .filter((id): id is string => !!id && ownsSecret(id)),
    ])
  }

  private warnOnce(id: string, message: string) {
    if (this.warned.has(id)) return
    this.warned.add(id)
    this.notify(message)
  }

  private async persist(next: SmartComposerSettings, migrating = false) {
    let migrated = false
    const rejected = new Set<number>()
    // Keep unresolved references so another provider or MCP server never takes their entry.
    const used = new Set([
      ...next.providers
        .filter((provider) => !hasCredentials(provider))
        .map((provider) => provider.credentialsSecretId),
      ...next.mcp.servers
        .filter((server) => !hasMcpCredentials(server))
        .map((server) => server.credentialsSecretId),
    ])
    const providers = next.providers.map((provider, index): LLMProvider => {
      if (!hasCredentials(provider)) return { ...provider }

      let id = secretId(provider)
      for (let n = 2; used.has(id); n++) id = secretId(provider, n)
      used.add(id)
      let reason = ''
      if (this.storage) {
        try {
          const payload = holdsPayload(provider, id)
            ? JSON.stringify(credentials(provider))
            : (provider.apiKey ?? '')
          this.knownRefs.add(id)
          if (
            provider.credentialsSecretId !== id ||
            this.syncedSecrets.get(id) !== payload
          ) {
            this.syncedSecrets.delete(id)
            this.storage.setSecret(id, payload)
            if (this.storage.getSecret(id) !== payload) throw new Error()
            this.syncedSecrets.set(id, payload)
          }
          const stored = { ...provider, credentialsSecretId: id }
          delete stored.apiKey
          if ('oauth' in stored) delete stored.oauth
          migrated ||= migrating && !provider.credentialsSecretId
          return stored
        } catch {
          reason = ' Keychain storage or verification failed.'
        }
      }

      const fallback = { ...provider }
      delete fallback.credentialsSecretId
      if (fallback.type === 'openai-plan') {
        // Sign in with ChatGPT tokens must stay in protected storage.
        delete fallback.oauth
        rejected.add(index)
        this.warnOnce(
          provider.id,
          'Smart Composer: ChatGPT sign-in was not saved because Obsidian Keychain is unavailable.' +
            reason,
        )
        return fallback
      }
      this.warnOnce(
        provider.id,
        'Smart Composer: ' +
          provider.id +
          ' is using plaintext credential storage.' +
          reason,
      )
      return fallback
    })
    const mcpServers = next.mcp.servers.map((server): McpServerConfig => {
      const headers = mcpHeaders(server)
      if (!headers || !isRemoteMcpServerParameters(server.parameters)) {
        return { ...server }
      }

      let id = mcpSecretId(server)
      for (let n = 2; used.has(id); n++) id = mcpSecretId(server, n)
      used.add(id)
      let reason = ''
      if (this.storage) {
        try {
          const payload = JSON.stringify({ headers })
          this.knownRefs.add(id)
          if (
            server.credentialsSecretId !== id ||
            this.syncedSecrets.get(id) !== payload
          ) {
            this.syncedSecrets.delete(id)
            this.storage.setSecret(id, payload)
            if (this.storage.getSecret(id) !== payload) throw new Error()
            this.syncedSecrets.set(id, payload)
          }
          const { headers: _headers, ...parametersWithoutHeaders } =
            server.parameters
          migrated ||= migrating && !server.credentialsSecretId
          return {
            ...server,
            parameters: parametersWithoutHeaders,
            credentialsSecretId: id,
          }
        } catch {
          reason = ' Keychain storage or verification failed.'
        }
      }

      const fallback = { ...server }
      delete fallback.credentialsSecretId
      this.warnOnce(
        'mcp-' + server.id,
        'Smart Composer: MCP server ' +
          server.id +
          ' is using plaintext credential storage.' +
          reason,
      )
      return fallback
    })
    const diskSettings = {
      ...next,
      providers,
      mcp: {
        ...next.mcp,
        servers: mcpServers,
      },
    }
    const refs = this.references(diskSettings)
    const removed = [...this.knownRefs].filter((id) => !refs.has(id))
    const diskJson = JSON.stringify(diskSettings)
    // Do not publish success or clear any old secrets until this write succeeds.
    if (diskJson !== this.lastDiskJson || removed.length > 0) {
      try {
        await this.saveData(diskSettings)
        this.lastDiskJson = diskJson
      } catch {
        // A refresh token may already have rotated remotely. Preserve the new
        // in-memory credentials for retry, while retaining the old configuration.
        this.settings = {
          ...this.settings,
          providers: this.settings.providers.map((previous) => {
            const index = next.providers.findIndex(
              (p) => p.id === previous.id && p.type === previous.type,
            )
            if (index < 0 || !hasCredentials(next.providers[index])) {
              return previous
            }
            return {
              ...previous,
              ...credentials(next.providers[index]),
              credentialsSecretId: providers[index].credentialsSecretId,
            } as LLMProvider
          }),
        }
        throw new Error('Smart Composer settings could not be saved.')
      }
    }
    this.knownRefs = refs
    this.settings = {
      ...next,
      providers: providers.map((stored, index) =>
        rejected.has(index)
          ? stored
          : {
              ...stored,
              ...credentials(next.providers[index]),
            },
      ),
      mcp: {
        ...next.mcp,
        servers: mcpServers.map((stored, index) => {
          const headers = mcpHeaders(next.mcp.servers[index])
          if (!headers || !isRemoteMcpServerParameters(stored.parameters)) {
            return stored
          }
          return {
            ...stored,
            parameters: {
              ...stored.parameters,
              headers,
            },
          }
        }),
      },
    }
    for (const id of removed) {
      try {
        if (!this.storage) throw new Error()
        // Clear only our own referenced values.
        if (this.storage.getSecret(id)) this.storage.setSecret(id, '')
        if (this.storage.getSecret(id)) throw new Error()
      } catch {
        this.warnOnce(
          'cleanup-' + id,
          'Smart Composer disconnected the credentials, but could not clear an old Keychain entry.',
        )
      } finally {
        this.syncedSecrets.delete(id)
      }
    }
    try {
      this.onSaved(this.settings)
    } catch (error) {
      console.error('Error in settings onSaved callback:', error)
    }
    if (migrated) {
      this.notify('Smart Composer moved credentials to Keychain.')
    }
  }
}
