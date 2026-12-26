import { CredentialSettingsStore } from './credentialSettingsStore'
import { SETTINGS_SCHEMA_VERSION } from './schema/migrations'
import { SmartComposerSettings } from './schema/setting.types'

const api = { id: 'openai', type: 'openai', apiKey: 'test-api-secret' } as const
const plan = {
  id: 'openai-plan',
  type: 'openai-plan' as const,
  oauth: {
    accessToken: 'test-access-secret',
    refreshToken: 'test-refresh-secret',
    expiresAt: 1000,
    idToken: 'id',
    scopes: [],
  },
}

function fixture() {
  const secrets = new Map<string, string>()
  const storage = {
    getSecret: jest.fn((id: string) => secrets.get(id) ?? null),
    setSecret: jest.fn((id: string, value: string) => {
      secrets.set(id, value)
    }),
  }
  let disk = ''
  const save = jest.fn(async (settings: SmartComposerSettings) => {
    disk = JSON.stringify(settings)
  })
  const notify = jest.fn()
  const createStore = () => new CredentialSettingsStore(storage, save, notify)
  return { createStore, storage, save, notify, secrets, disk: () => disk }
}

function makeProviders(count: number) {
  return Array.from({ length: count }, (_, i) => ({
    id: `provider-${i + 1}`,
    type: 'openai' as const,
    apiKey: `test-api-secret-${i + 1}`,
  }))
}

it('restores credentials after a token refresh and a simultaneous settings change', async () => {
  const { createStore, disk } = fixture()
  const store = createStore()
  const registration = { clientId: 'client', subject: 'user', email: 'a@b.c' }
  await store.load({
    version: SETTINGS_SCHEMA_VERSION,
    providers: [api, { ...plan, registration }],
  })
  const oauth = { ...plan.oauth, refreshToken: 'rotated-secret' }
  await Promise.all([
    store.update((s) => ({ ...s, systemPrompt: 'keep this' })),
    store.update((s) => ({
      ...s,
      providers: s.providers.map((p) =>
        p.type === 'openai-plan' ? { ...p, oauth } : p,
      ),
    })),
  ])

  for (const secret of [
    api.apiKey,
    oauth.accessToken,
    oauth.refreshToken,
    registration.email,
  ]) {
    expect(disk()).not.toContain(secret)
  }
  const reloaded = createStore()
  await reloaded.load(JSON.parse(disk()))
  expect(reloaded.settings.systemPrompt).toBe('keep this')
  expect(reloaded.settings.providers).toMatchObject([api, { ...plan, oauth }])
})

it('clears a removed key only after the settings file has been saved', async () => {
  const { createStore, save, secrets, disk } = fixture()
  const store = createStore()
  await store.load({ version: SETTINGS_SCHEMA_VERSION, providers: [api] })
  const before = disk()
  const remove = () => store.update((s) => ({ ...s, providers: [] }))

  save.mockRejectedValueOnce(new Error('disk full'))
  await expect(remove()).rejects.toThrow()
  expect(disk()).toBe(before)
  expect([...secrets.values()]).toContain(api.apiKey)

  await remove()
  expect([...secrets.values()]).not.toContain(api.apiKey)
})

it('does not read or clear a secret belonging to another plugin', async () => {
  const { createStore, storage, secrets } = fixture()
  secrets.set('other-plugin', 'untouched')
  const store = createStore()
  await store.load({
    version: SETTINGS_SCHEMA_VERSION,
    providers: [
      { id: api.id, type: api.type, credentialsSecretId: 'other-plugin' },
    ],
  })
  await store.update((s) => ({ ...s, providers: [] }))
  expect(storage.getSecret).not.toHaveBeenCalled()
  expect(secrets.get('other-plugin')).toBe('untouched')
})

it('keeps the API key but never writes plan tokens to disk if keychain verification fails', async () => {
  const { createStore, storage, disk } = fixture()
  storage.getSecret.mockReturnValue('wrong')
  const store = createStore()
  await store.load({ version: SETTINGS_SCHEMA_VERSION, providers: [api, plan] })
  expect(disk()).toContain(api.apiKey)
  expect(disk()).not.toContain(plan.oauth.accessToken)
  expect(disk()).not.toContain(plan.oauth.refreshToken)
})

it.each([1, 3, 5, 10])(
  'skips redundant keychain and disk writes on steady-state load with %i providers',
  async (count) => {
    const { createStore, storage, save, disk } = fixture()
    const providers = count === 1 ? [plan] : [...makeProviders(count - 1), plan]
    const initial = createStore()
    await initial.load({
      version: SETTINGS_SCHEMA_VERSION,
      providers,
    })

    storage.getSecret.mockClear()
    storage.setSecret.mockClear()
    save.mockClear()

    const reloaded = createStore()
    await reloaded.load(JSON.parse(disk()))

    expect(storage.getSecret).toHaveBeenCalledTimes(count)
    expect(storage.setSecret).not.toHaveBeenCalled()
    expect(save).not.toHaveBeenCalled()
    expect(reloaded.settings.providers).toMatchObject(providers)
  },
)

it('skips keychain calls when toggling an unrelated preference with 10 providers', async () => {
  const { createStore, storage, save, disk } = fixture()
  const initial = createStore()
  await initial.load({
    version: SETTINGS_SCHEMA_VERSION,
    providers: makeProviders(10),
  })

  const store = createStore()
  await store.load(JSON.parse(disk()))
  storage.getSecret.mockClear()
  storage.setSecret.mockClear()
  save.mockClear()

  await store.update((s) => ({
    ...s,
    chatOptions: {
      ...s.chatOptions,
      enableTools: !s.chatOptions.enableTools,
    },
  }))

  expect(storage.getSecret).not.toHaveBeenCalled()
  expect(storage.setSecret).not.toHaveBeenCalled()
  expect(save).toHaveBeenCalledTimes(1)
})

it('writes and verifies only the changed provider secret with 10 providers', async () => {
  const { createStore, storage, save, disk } = fixture()
  const initial = createStore()
  await initial.load({
    version: SETTINGS_SCHEMA_VERSION,
    providers: makeProviders(10),
  })

  const store = createStore()
  await store.load(JSON.parse(disk()))
  storage.getSecret.mockClear()
  storage.setSecret.mockClear()
  save.mockClear()

  await store.update((s) => ({
    ...s,
    providers: s.providers.map((p, index) =>
      index === 0 ? { ...p, apiKey: 'rotated-api-secret-1' } : p,
    ),
  }))

  expect(storage.setSecret).toHaveBeenCalledTimes(1)
  expect(storage.setSecret).toHaveBeenCalledWith(
    'smart-composer-provider-1',
    'rotated-api-secret-1',
  )
  expect(storage.getSecret).toHaveBeenCalledTimes(1)
  expect(save).not.toHaveBeenCalled()

  const reloaded = createStore()
  await reloaded.load(JSON.parse(disk()))
  expect(reloaded.settings.providers[0]).toMatchObject({
    id: 'provider-1',
    apiKey: 'rotated-api-secret-1',
  })
})

it('still migrates plaintext credentials, upgrades old schemas, clears legacy secrets, and notifies on startup', async () => {
  const { createStore, storage, save, notify, secrets } = fixture()
  secrets.set('smart-composer-anthropic-plan', 'legacy-plan-secret')

  const store = createStore()
  await store.load({
    version: 24,
    providers: [
      api,
      {
        id: 'anthropic-plan',
        type: 'anthropic-plan',
        credentialsSecretId: 'smart-composer-anthropic-plan',
      },
    ],
  })

  expect(storage.setSecret).toHaveBeenCalledWith(
    'smart-composer-openai',
    api.apiKey,
  )
  expect(save).toHaveBeenCalledTimes(1)
  expect(secrets.get('smart-composer-anthropic-plan')).toBe('')
  expect(notify).toHaveBeenCalledWith(
    'Smart Composer moved credentials to Keychain.',
  )
})

it('normalizes differing disk key order once and skips writes on subsequent launches', async () => {
  const { createStore, storage, save, disk } = fixture()
  const initial = createStore()
  await initial.load({
    version: SETTINGS_SCHEMA_VERSION,
    providers: [api],
  })

  const parsed = JSON.parse(disk()) as Record<string, unknown>
  const reordered = Object.fromEntries(Object.entries(parsed).reverse())

  storage.getSecret.mockClear()
  storage.setSecret.mockClear()
  save.mockClear()

  const normalized = createStore()
  await normalized.load(reordered)
  expect(storage.getSecret).toHaveBeenCalledTimes(1)
  expect(storage.setSecret).not.toHaveBeenCalled()
  expect(save).toHaveBeenCalledTimes(1)

  storage.getSecret.mockClear()
  storage.setSecret.mockClear()
  save.mockClear()

  const nextLaunch = createStore()
  await nextLaunch.load(JSON.parse(disk()))
  expect(storage.getSecret).toHaveBeenCalledTimes(1)
  expect(storage.setSecret).not.toHaveBeenCalled()
  expect(save).not.toHaveBeenCalled()
})

it('does not cache failed keychain writes and retries cleanly on the next update', async () => {
  const { createStore, storage, save, disk } = fixture()
  const store = createStore()
  await store.load({
    version: SETTINGS_SCHEMA_VERSION,
    providers: [api],
  })

  storage.getSecret.mockClear()
  storage.setSecret.mockClear()
  save.mockClear()

  storage.getSecret.mockReturnValueOnce('wrong')
  await store.update((s) => ({
    ...s,
    providers: s.providers.map((p) => ({ ...p, apiKey: 'failed-secret' })),
  }))
  expect(disk()).toContain('failed-secret')

  storage.getSecret.mockClear()
  storage.setSecret.mockClear()
  save.mockClear()

  await store.update((s) => ({
    ...s,
    providers: s.providers.map((p) => ({ ...p, apiKey: api.apiKey })),
  }))
  expect(storage.setSecret).toHaveBeenCalledWith(
    'smart-composer-openai',
    api.apiKey,
  )
  expect(disk()).not.toContain(api.apiKey)
  expect(save).toHaveBeenCalledTimes(1)
})

it('clears removed keychain secrets and resolves even when onSaved throws', async () => {
  const { storage, save, notify, secrets } = fixture()
  const onSaved = jest.fn(() => {
    throw new Error('listener boom')
  })
  const consoleErrorSpy = jest
    .spyOn(console, 'error')
    .mockImplementation(() => {})

  try {
    const store = new CredentialSettingsStore(storage, save, notify, onSaved)
    await store.load({ version: SETTINGS_SCHEMA_VERSION, providers: [api] })
    onSaved.mockClear()

    await expect(
      store.update((s) => ({ ...s, providers: [] })),
    ).resolves.toBeUndefined()

    expect(onSaved).toHaveBeenCalledTimes(1)
    expect([...secrets.values()]).not.toContain(api.apiKey)
    expect(consoleErrorSpy).toHaveBeenCalled()
  } finally {
    consoleErrorSpy.mockRestore()
  }
})

describe('remote MCP server authentication headers', () => {
  const remoteServer = {
    id: 'remote-mcp',
    enabled: true,
    parameters: {
      transport: 'streamable-http' as const,
      url: 'https://mcp.example.com/mcp',
      headers: {
        Authorization: 'Bearer mcp-secret-token',
        'X-API-Key': 'mcp-api-key',
      },
    },
    toolOptions: {},
  }

  it('stores remote MCP headers in Keychain, strips them from disk, and hydrates them on reload', async () => {
    const { createStore, storage, save, notify, secrets, disk } = fixture()
    const store = createStore()
    await store.load({
      version: SETTINGS_SCHEMA_VERSION,
      mcp: { servers: [remoteServer] },
    })

    expect(disk()).not.toContain('mcp-secret-token')
    expect(disk()).not.toContain('mcp-api-key')
    expect(JSON.parse(disk()).mcp.servers[0]).toMatchObject({
      id: 'remote-mcp',
      credentialsSecretId: 'smart-composer-mcp-remote-mcp',
      parameters: {
        transport: 'streamable-http',
        url: 'https://mcp.example.com/mcp',
      },
    })
    expect(JSON.parse(disk()).mcp.servers[0].parameters.headers).toBeUndefined()
    expect(secrets.get('smart-composer-mcp-remote-mcp')).toBe(
      JSON.stringify({ headers: remoteServer.parameters.headers }),
    )
    expect(notify).toHaveBeenCalledWith(
      'Smart Composer moved credentials to Keychain.',
    )

    storage.getSecret.mockClear()
    storage.setSecret.mockClear()
    save.mockClear()

    const reloaded = createStore()
    await reloaded.load(JSON.parse(disk()))

    expect(storage.getSecret).toHaveBeenCalledTimes(1)
    expect(storage.setSecret).not.toHaveBeenCalled()
    expect(save).not.toHaveBeenCalled()
    expect(reloaded.settings.mcp.servers[0]).toMatchObject({
      id: 'remote-mcp',
      credentialsSecretId: 'smart-composer-mcp-remote-mcp',
      parameters: remoteServer.parameters,
    })
  })

  it('rotates remote MCP headers in Keychain without rewriting disk when reference is unchanged', async () => {
    const { createStore, storage, save, disk } = fixture()
    const initial = createStore()
    await initial.load({
      version: SETTINGS_SCHEMA_VERSION,
      mcp: { servers: [remoteServer] },
    })

    const store = createStore()
    await store.load(JSON.parse(disk()))
    storage.getSecret.mockClear()
    storage.setSecret.mockClear()
    save.mockClear()

    const rotatedHeaders = { Authorization: 'Bearer rotated-mcp-token' }
    await store.update((s) => ({
      ...s,
      mcp: {
        ...s.mcp,
        servers: s.mcp.servers.map((server) =>
          server.id === 'remote-mcp'
            ? {
                ...server,
                parameters: {
                  ...server.parameters,
                  headers: rotatedHeaders,
                },
              }
            : server,
        ),
      },
    }))

    expect(storage.setSecret).toHaveBeenCalledWith(
      'smart-composer-mcp-remote-mcp',
      JSON.stringify({ headers: rotatedHeaders }),
    )
    expect(save).not.toHaveBeenCalled()
    expect(disk()).not.toContain('rotated-mcp-token')

    const reloaded = createStore()
    await reloaded.load(JSON.parse(disk()))
    expect(reloaded.settings.mcp.servers[0].parameters).toMatchObject({
      headers: rotatedHeaders,
    })
  })

  it('clears remote MCP Keychain secret only after settings are saved when server or headers are removed', async () => {
    const { createStore, save, secrets, disk } = fixture()
    const store = createStore()
    await store.load({
      version: SETTINGS_SCHEMA_VERSION,
      mcp: { servers: [remoteServer] },
    })
    const before = disk()
    const removeServer = () =>
      store.update((s) => ({ ...s, mcp: { ...s.mcp, servers: [] } }))

    save.mockRejectedValueOnce(new Error('disk full'))
    await expect(removeServer()).rejects.toThrow()
    expect(disk()).toBe(before)
    expect(secrets.get('smart-composer-mcp-remote-mcp')).toContain(
      'mcp-secret-token',
    )

    await removeServer()
    expect(secrets.get('smart-composer-mcp-remote-mcp')).toBe('')
  })

  it('falls back to plaintext with warning if Keychain verification fails for remote MCP headers', async () => {
    const { createStore, storage, notify, disk } = fixture()
    storage.getSecret.mockReturnValue('wrong')
    const store = createStore()
    await store.load({
      version: SETTINGS_SCHEMA_VERSION,
      mcp: { servers: [remoteServer] },
    })

    expect(disk()).toContain('mcp-secret-token')
    expect(
      JSON.parse(disk()).mcp.servers[0].credentialsSecretId,
    ).toBeUndefined()
    expect(notify).toHaveBeenCalledWith(
      expect.stringContaining(
        'Smart Composer: MCP server remote-mcp is using plaintext credential storage.',
      ),
    )
  })

  it('does not read or clear a remote MCP secret belonging to another plugin', async () => {
    const { createStore, storage, secrets } = fixture()
    secrets.set('other-plugin-mcp', 'untouched')
    const store = createStore()
    await store.load({
      version: SETTINGS_SCHEMA_VERSION,
      mcp: {
        servers: [
          {
            id: 'remote-mcp',
            enabled: true,
            parameters: {
              transport: 'streamable-http',
              url: 'https://mcp.example.com/mcp',
            },
            credentialsSecretId: 'other-plugin-mcp',
            toolOptions: {},
          },
        ],
      },
    })
    await store.update((s) => ({ ...s, mcp: { ...s.mcp, servers: [] } }))
    expect(storage.getSecret).not.toHaveBeenCalled()
    expect(secrets.get('other-plugin-mcp')).toBe('untouched')
  })
})
