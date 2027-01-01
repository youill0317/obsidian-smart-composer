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

it('waits for queued writes to finish and invoke onSaved in waitForPendingWrites', async () => {
  const { storage, notify } = fixture()
  let resolveSave!: () => void
  const save = jest.fn(
    () =>
      new Promise<void>((resolve) => {
        resolveSave = resolve
      }),
  )
  const onSaved = jest.fn()
  const store = new CredentialSettingsStore(storage, save, notify, onSaved)
  const initialLoad = store.load({ version: SETTINGS_SCHEMA_VERSION })
  resolveSave()
  await initialLoad
  onSaved.mockClear()
  save.mockClear()

  let resolveUpdateSave!: () => void
  save.mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        resolveUpdateSave = resolve
      }),
  )

  void store.update((s) => ({
    ...s,
    ragOptions: {
      ...s.ragOptions,
      chunkSize: 2048,
    },
  }))

  let drained = false
  const drainPromise = store.waitForPendingWrites().then(() => {
    drained = true
  })

  await Promise.resolve()
  expect(drained).toBe(false)
  expect(onSaved).not.toHaveBeenCalled()

  resolveUpdateSave()
  await drainPromise

  expect(drained).toBe(true)
  expect(store.settings.ragOptions.chunkSize).toBe(2048)
  expect(onSaved).toHaveBeenCalledTimes(1)
  expect(onSaved.mock.calls[0][0].ragOptions.chunkSize).toBe(2048)
})

it('surfaces saveData rejection to waitForPendingWrites callers and resolves cleanly once idle', async () => {
  const { storage, save, notify } = fixture()
  const store = new CredentialSettingsStore(storage, save, notify)
  await store.load({ version: SETTINGS_SCHEMA_VERSION })
  save.mockClear()

  let rejectSave!: (error: Error) => void
  save.mockImplementationOnce(
    () =>
      new Promise<void>((_resolve, reject) => {
        rejectSave = reject
      }),
  )

  const updatePromise = store
    .update((s) => ({
      ...s,
      ragOptions: {
        ...s.ragOptions,
        excludePatterns: ['private/**'],
      },
    }))
    .catch(() => {})

  const drainPromise = store.waitForPendingWrites()
  await Promise.resolve()
  rejectSave(new Error('disk full'))

  await expect(drainPromise).rejects.toThrow(
    'Smart Composer settings could not be saved.',
  )
  await updatePromise
  expect(store.settings.ragOptions.excludePatterns).toEqual([])

  // Subsequent idle drain resolves without replaying past settled failures.
  await expect(store.waitForPendingWrites()).resolves.toBeUndefined()
})

const gwscliOAuthClient = {
  clientId: '123456.apps.googleusercontent.com',
  clientSecret: 'super-secret-value',
  authUri: 'https://accounts.google.com/o/oauth2/v2/auth',
  tokenUri: 'https://oauth2.googleapis.com/token',
  projectId: 'my-gcp-project',
}

it('stores gwscli OAuth client strictly in Keychain and restores it without redundant writes', async () => {
  const { createStore, storage, save, disk } = fixture()
  const store = createStore()
  await store.load({ version: SETTINGS_SCHEMA_VERSION })

  await store.update((s) => ({
    ...s,
    cli: {
      ...s.cli,
      connections: s.cli.connections.map((c) =>
        c.preset === 'gwscli' ? { ...c, gwscliOAuthClient } : c,
      ),
    },
  }))

  expect(disk()).not.toContain(gwscliOAuthClient.clientId)
  expect(disk()).not.toContain(gwscliOAuthClient.clientSecret)
  const savedConnection = store.settings.cli.connections.find(
    (c) => c.preset === 'gwscli',
  )
  expect(savedConnection?.credentialsSecretId).toBe('smart-composer-cli-gwscli')
  expect(savedConnection?.gwscliOAuthClient).toEqual(gwscliOAuthClient)

  storage.getSecret.mockClear()
  storage.setSecret.mockClear()
  save.mockClear()

  const reloaded = createStore()
  await reloaded.load(JSON.parse(disk()))
  expect(storage.getSecret).toHaveBeenCalledTimes(1)
  expect(storage.setSecret).not.toHaveBeenCalled()
  expect(save).not.toHaveBeenCalled()
  expect(
    reloaded.settings.cli.connections.find((c) => c.preset === 'gwscli')
      ?.gwscliOAuthClient,
  ).toEqual(gwscliOAuthClient)
})

it('never writes gwscli OAuth client to disk when Keychain is unavailable or verification fails', async () => {
  const { save, notify, disk } = fixture()
  const noKeychainStore = new CredentialSettingsStore(undefined, save, notify)
  await noKeychainStore.load({ version: SETTINGS_SCHEMA_VERSION })
  await noKeychainStore.update((s) => ({
    ...s,
    cli: {
      ...s.cli,
      connections: s.cli.connections.map((c) =>
        c.preset === 'gwscli' ? { ...c, gwscliOAuthClient } : c,
      ),
    },
  }))
  expect(disk()).not.toContain(gwscliOAuthClient.clientId)
  expect(disk()).not.toContain(gwscliOAuthClient.clientSecret)
  expect(
    noKeychainStore.settings.cli.connections.find((c) => c.preset === 'gwscli')
      ?.gwscliOAuthClient,
  ).toBeUndefined()
  expect(notify).toHaveBeenCalledWith(
    expect.stringContaining('Google Workspace OAuth client was not saved'),
  )

  const badFixture = fixture()
  badFixture.storage.getSecret.mockReturnValue('mismatch')
  const badStore = badFixture.createStore()
  await badStore.load({ version: SETTINGS_SCHEMA_VERSION })
  await badStore.update((s) => ({
    ...s,
    cli: {
      ...s.cli,
      connections: s.cli.connections.map((c) =>
        c.preset === 'gwscli' ? { ...c, gwscliOAuthClient } : c,
      ),
    },
  }))
  expect(badFixture.disk()).not.toContain(gwscliOAuthClient.clientSecret)
  expect(
    badStore.settings.cli.connections.find((c) => c.preset === 'gwscli')
      ?.gwscliOAuthClient,
  ).toBeUndefined()
})

it('clears a removed gwscli Keychain entry only after saveData succeeds', async () => {
  const { createStore, save, secrets, disk } = fixture()
  const store = createStore()
  await store.load({ version: SETTINGS_SCHEMA_VERSION })
  await store.update((s) => ({
    ...s,
    cli: {
      ...s.cli,
      connections: s.cli.connections.map((c) =>
        c.preset === 'gwscli' ? { ...c, gwscliOAuthClient } : c,
      ),
    },
  }))
  expect(secrets.get('smart-composer-cli-gwscli')).toContain(
    gwscliOAuthClient.clientSecret,
  )

  const before = disk()
  const removeClient = () =>
    store.update((s) => ({
      ...s,
      cli: {
        ...s.cli,
        connections: s.cli.connections.map((c) =>
          c.preset === 'gwscli'
            ? {
                ...c,
                gwscliOAuthClient: undefined,
                credentialsSecretId: undefined,
              }
            : c,
        ),
      },
    }))

  save.mockRejectedValueOnce(new Error('disk full'))
  await expect(removeClient()).rejects.toThrow()
  expect(disk()).toBe(before)
  expect(secrets.get('smart-composer-cli-gwscli')).toContain(
    gwscliOAuthClient.clientSecret,
  )

  await removeClient()
  expect(secrets.get('smart-composer-cli-gwscli')).toBe('')
})

it('preserves an unresolved gwscli credentialsSecretId across unrelated saves', async () => {
  const { createStore, disk } = fixture()
  const store = createStore()
  await store.load({
    version: SETTINGS_SCHEMA_VERSION,
    cli: {
      connections: [
        {
          id: 'gwscli',
          name: 'Google Workspace',
          preset: 'gwscli',
          command: 'gwscli.exe',
          args: [],
          batchArgumentMode: 'direct',
          cwd: '',
          instructions: 'Use gwscli',
          enabled: false,
          timeoutSeconds: 60,
          credentialsSecretId: 'smart-composer-cli-gwscli',
          gwscliWriteServices: [],
        },
      ],
    },
  })

  await store.update((s) => ({ ...s, systemPrompt: 'updated' }))
  const parsed = JSON.parse(disk()) as SmartComposerSettings
  expect(parsed.systemPrompt).toBe('updated')
  expect(parsed.cli.connections[0].credentialsSecretId).toBe(
    'smart-composer-cli-gwscli',
  )
})

it('refuses invalid Google OAuth endpoints in load() and update()', async () => {
  const { createStore, secrets, disk } = fixture()
  secrets.set(
    'smart-composer-cli-gwscli',
    JSON.stringify({
      gwscliOAuthClient: {
        ...gwscliOAuthClient,
        tokenUri: 'https://evil.example.com/token',
      },
    }),
  )
  const store = createStore()
  await store.load({
    version: SETTINGS_SCHEMA_VERSION,
    cli: {
      connections: [
        {
          id: 'gwscli',
          name: 'Google Workspace',
          preset: 'gwscli',
          command: 'gwscli.exe',
          args: [],
          batchArgumentMode: 'direct',
          cwd: '',
          instructions: 'Use gwscli',
          enabled: false,
          timeoutSeconds: 60,
          credentialsSecretId: 'smart-composer-cli-gwscli',
          gwscliWriteServices: [],
        },
      ],
    },
  })
  expect(
    store.settings.cli.connections.find((c) => c.preset === 'gwscli')
      ?.gwscliOAuthClient,
  ).toBeUndefined()
  expect(
    store.settings.cli.connections.find((c) => c.preset === 'gwscli')
      ?.credentialsSecretId,
  ).toBe('smart-composer-cli-gwscli')

  await expect(
    store.update((s) => ({
      ...s,
      cli: {
        ...s.cli,
        connections: s.cli.connections.map((c) =>
          c.preset === 'gwscli'
            ? {
                ...c,
                gwscliOAuthClient: {
                  ...gwscliOAuthClient,
                  authUri: 'http://accounts.google.com/o/oauth2/v2/auth',
                },
              }
            : c,
        ),
      },
    })),
  ).rejects.toThrow(/Invalid Smart Composer settings/)
  expect(disk()).not.toContain('evil.example.com')
})

it('preserves existing gwscli OAuth client on replacement setSecret failure, verification mismatch, and saveData failure', async () => {
  const replacementClient = {
    ...gwscliOAuthClient,
    clientId: '999999.apps.googleusercontent.com',
    clientSecret: 'new-secret-value',
  }
  const setGwscliClient = (
    store: CredentialSettingsStore,
    client: typeof gwscliOAuthClient,
  ) =>
    store.update((s) => ({
      ...s,
      cli: {
        ...s.cli,
        connections: s.cli.connections.map((c) =>
          c.preset === 'gwscli' ? { ...c, gwscliOAuthClient: client } : c,
        ),
      },
    }))

  const { createStore, storage, save, notify, secrets, disk } = fixture()
  const store = createStore()
  await store.load({ version: SETTINGS_SCHEMA_VERSION })
  await setGwscliClient(store, gwscliOAuthClient)
  const initialDisk = disk()
  const initialSecret = secrets.get('smart-composer-cli-gwscli')

  // 1. setSecret throws
  storage.setSecret.mockImplementationOnce(() => {
    throw new Error('keychain write failed')
  })
  await setGwscliClient(store, replacementClient)
  expect(secrets.get('smart-composer-cli-gwscli')).toBe(initialSecret)
  expect(disk()).toBe(initialDisk)
  expect(
    store.settings.cli.connections.find((c) => c.preset === 'gwscli'),
  ).toMatchObject({
    credentialsSecretId: 'smart-composer-cli-gwscli',
    gwscliOAuthClient,
  })
  expect(notify).toHaveBeenCalledTimes(1)

  // 2. getSecret verification mismatch
  storage.getSecret.mockReturnValueOnce('mismatch')
  await setGwscliClient(store, replacementClient)
  expect(secrets.get('smart-composer-cli-gwscli')).toBe(initialSecret)
  expect(secrets.get('smart-composer-cli-gwscli-2')).toBe('')
  expect(disk()).toBe(initialDisk)
  expect(
    store.settings.cli.connections.find((c) => c.preset === 'gwscli'),
  ).toMatchObject({
    credentialsSecretId: 'smart-composer-cli-gwscli',
    gwscliOAuthClient,
  })
  expect(notify).toHaveBeenCalledTimes(2)

  // 3. saveData rejects
  save.mockRejectedValueOnce(new Error('disk full'))
  await expect(setGwscliClient(store, replacementClient)).rejects.toThrow(
    'Smart Composer settings could not be saved.',
  )
  expect(secrets.get('smart-composer-cli-gwscli')).toBe(initialSecret)
  expect(secrets.get('smart-composer-cli-gwscli-2')).toBe('')
  expect(disk()).toBe(initialDisk)
  expect(
    store.settings.cli.connections.find((c) => c.preset === 'gwscli'),
  ).toMatchObject({
    credentialsSecretId: 'smart-composer-cli-gwscli',
    gwscliOAuthClient,
  })

  // 4. Successful replacement writes a new ID, clears the old ID, and reloads cleanly.
  await setGwscliClient(store, replacementClient)
  expect(secrets.get('smart-composer-cli-gwscli')).toBe('')
  expect(secrets.get('smart-composer-cli-gwscli-2')).toContain(
    replacementClient.clientSecret,
  )
  expect(disk()).not.toContain(replacementClient.clientSecret)
  expect(
    store.settings.cli.connections.find((c) => c.preset === 'gwscli'),
  ).toMatchObject({
    credentialsSecretId: 'smart-composer-cli-gwscli-2',
    gwscliOAuthClient: replacementClient,
  })

  storage.getSecret.mockClear()
  storage.setSecret.mockClear()
  save.mockClear()

  const reloaded = createStore()
  await reloaded.load(JSON.parse(disk()))
  expect(storage.getSecret).toHaveBeenCalledTimes(1)
  expect(storage.setSecret).not.toHaveBeenCalled()
  expect(save).not.toHaveBeenCalled()
  expect(
    reloaded.settings.cli.connections.find((c) => c.preset === 'gwscli'),
  ).toMatchObject({
    credentialsSecretId: 'smart-composer-cli-gwscli-2',
    gwscliOAuthClient: replacementClient,
  })
})
