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
    setSecret: (id: string, value: string) => secrets.set(id, value),
  }
  let disk = ''
  const save = jest.fn(async (settings: SmartComposerSettings) => {
    disk = JSON.stringify(settings)
  })
  const createStore = () =>
    new CredentialSettingsStore(storage, save, jest.fn())
  return { createStore, storage, save, secrets, disk: () => disk }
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
