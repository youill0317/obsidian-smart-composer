import { CODEX_PLAN_USAGE_SCOPE } from '../../constants'
import { LLMProvider } from '../../types/provider.types'

import { formatConnectionTestError, redactSecretFromMessage } from './base'
import { testProviderConnection } from './manager'

describe('testProviderConnection', () => {
  const originalFetch = global.fetch

  afterEach(() => {
    global.fetch = originalFetch
    jest.restoreAllMocks()
  })

  function mockFetchResponse(status: number, body: unknown = { data: [] }) {
    const fetchMock = jest.fn().mockResolvedValue(
      new Response(typeof body === 'string' ? body : JSON.stringify(body), {
        status,
        headers: { 'content-type': 'application/json' },
      }),
    )
    global.fetch = fetchMock as unknown as typeof fetch
    return fetchMock
  }

  it('succeeds for OpenAI provider with valid API key', async () => {
    const fetchMock = mockFetchResponse(200, { data: [{ id: 'gpt-6.2-sol' }] })

    const result = await testProviderConnection({
      provider: {
        type: 'openai',
        id: 'openai',
        apiKey: 'sk-valid-test-key',
      },
    })

    expect(result).toEqual({ ok: true, message: 'Connection successful' })
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('fails with missing API key message for cloud API-key providers without calling fetch', async () => {
    const fetchMock = mockFetchResponse(200)

    const result = await testProviderConnection({
      provider: {
        type: 'anthropic',
        id: 'anthropic',
        apiKey: '',
      },
    })

    expect(result.ok).toBe(false)
    expect(result.message).toMatch(/API key is missing/i)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('fails with actionable error on 401 invalid API key without logging or leaking the key', async () => {
    const secretKey = 'sk-super-secret-value-987654'
    const consoleErrorSpy = jest
      .spyOn(console, 'error')
      .mockImplementation(() => undefined)
    const consoleLogSpy = jest
      .spyOn(console, 'log')
      .mockImplementation(() => undefined)

    mockFetchResponse(401, {
      error: { message: `Incorrect API key provided: ${secretKey}` },
    })

    const result = await testProviderConnection({
      provider: {
        type: 'openai',
        id: 'openai',
        apiKey: secretKey,
      },
    })

    expect(result.ok).toBe(false)
    expect(result.message).toMatch(/invalid/i)
    expect(result.message).not.toContain(secretKey)
    expect(consoleErrorSpy).not.toHaveBeenCalled()
    expect(consoleLogSpy).not.toHaveBeenCalled()
  })

  it('tests OpenRouter via /auth/key and rejects invalid keys', async () => {
    const fetchMock = mockFetchResponse(401, { error: { message: 'Invalid' } })

    const result = await testProviderConnection({
      provider: {
        type: 'openrouter',
        id: 'openrouter',
        apiKey: 'sk-or-invalid',
      },
    })

    expect(result.ok).toBe(false)
    expect(result.message).toMatch(/invalid/i)
    expect(fetchMock).toHaveBeenCalledWith(
      'https://openrouter.ai/api/v1/auth/key',
      expect.objectContaining({ method: 'GET' }),
    )
  })

  it('tests local Ollama server without requiring an API key', async () => {
    const fetchMock = mockFetchResponse(200, { data: [{ id: 'llama3' }] })

    const result = await testProviderConnection({
      provider: {
        type: 'ollama',
        id: 'ollama',
        baseUrl: 'http://127.0.0.1:11434',
      },
    })

    expect(result).toEqual({ ok: true, message: 'Connection successful' })
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('reports clear local reachability error when LM Studio is unreachable', async () => {
    global.fetch = jest
      .fn()
      .mockRejectedValue(
        new TypeError('Failed to fetch'),
      ) as unknown as typeof fetch

    const result = await testProviderConnection({
      provider: {
        type: 'lm-studio',
        id: 'lm-studio',
      },
    })

    expect(result.ok).toBe(false)
    expect(result.message).toContain('LM Studio')
    expect(result.message).toContain('http://127.0.0.1:1234')
  })

  it('supports openai-plan OAuth provider checks', async () => {
    const missingOauth = await testProviderConnection({
      provider: {
        type: 'openai-plan',
        id: 'openai-plan',
      },
    })
    expect(missingOauth.ok).toBe(false)
    expect(missingOauth.message).toMatch(/OAuth credentials are missing/i)

    const fetchMock = mockFetchResponse(200, { data: [] })
    const validPlan: LLMProvider = {
      type: 'openai-plan',
      id: 'openai-plan',
      oauth: {
        accessToken: 'oauth-access-token',
        refreshToken: 'oauth-refresh-token',
        expiresAt: Date.now() + 3600_000,
        idToken: 'id-token',
        scopes: [CODEX_PLAN_USAGE_SCOPE],
      },
      registration: {
        clientId: 'client-123',
        subject: 'sub-123',
      },
    }
    const validResult = await testProviderConnection({ provider: validPlan })
    expect(validResult).toEqual({ ok: true, message: 'Connection successful' })
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('supports Azure OpenAI, Voyage, and Microsoft AI providers', async () => {
    const azureFetch = mockFetchResponse(200, { data: [] })
    const azureResult = await testProviderConnection({
      provider: {
        type: 'azure-openai',
        id: 'my-azure',
        apiKey: 'azure-key',
        baseUrl: 'https://my-resource.openai.azure.com',
        additionalSettings: {
          deployment: 'gpt-4o',
          apiVersion: '2024-06-01',
        },
      },
    })
    expect(azureResult.ok).toBe(true)
    expect(azureFetch).toHaveBeenCalledWith(
      'https://my-resource.openai.azure.com/openai/models?api-version=2024-06-01',
      expect.objectContaining({
        headers: { 'api-key': 'azure-key' },
      }),
    )

    const voyageFetch = mockFetchResponse(200, { data: [{ embedding: [0.1] }] })
    const voyageResult = await testProviderConnection({
      provider: {
        type: 'voyage',
        id: 'voyage',
        apiKey: 'pa-voyage-key',
      },
    })
    expect(voyageResult.ok).toBe(true)
    expect(voyageFetch).toHaveBeenCalledWith(
      'https://api.voyageai.com/v1/embeddings',
      expect.objectContaining({ method: 'POST' }),
    )

    const msFetch = mockFetchResponse(200, 'jwt-token')
    const msResult = await testProviderConnection({
      provider: {
        type: 'microsoft-ai',
        id: 'microsoft-ai',
        apiKey: 'ms-speech-key',
        additionalSettings: { region: 'westus2' },
      },
    })
    expect(msResult.ok).toBe(true)
    expect(msFetch).toHaveBeenCalledWith(
      'https://westus2.api.cognitive.microsoft.com/sts/v1.0/issueToken',
      expect.objectContaining({
        method: 'POST',
        headers: { 'Ocp-Apim-Subscription-Key': 'ms-speech-key' },
      }),
    )
  })

  it('allows testing a new unsaved provider before an ID is entered', async () => {
    mockFetchResponse(200, { data: [] })

    const result = await testProviderConnection({
      provider: {
        type: 'openai-compatible',
        id: '',
        baseUrl: 'http://localhost:8080/v1',
        apiKey: '',
      },
    })

    expect(result).toEqual({ ok: true, message: 'Connection successful' })
  })

  it('times out cleanly within the configured timeout', async () => {
    global.fetch = jest.fn(
      (_input: RequestInfo | URL, init?: RequestInit) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            const abortError = new Error('The operation was aborted')
            abortError.name = 'AbortError'
            reject(abortError)
          })
        }),
    ) as unknown as typeof fetch

    const result = await testProviderConnection({
      provider: {
        type: 'xai',
        id: 'xai',
        apiKey: 'xai-test-key',
      },
      options: { timeoutMs: 25 },
    })

    expect(result.ok).toBe(false)
    expect(result.message).toMatch(/timed out/i)
  })

  it('redacts raw API keys, query keys, and bearer tokens from error messages', () => {
    const secret = 'sk-live-secret-token-xyz'
    const raw = `Request failed for https://example.com/v1/models?key=${secret} with Authorization: Bearer ${secret}`
    const redacted = redactSecretFromMessage(raw, secret)

    expect(redacted).not.toContain(secret)
    expect(redacted).toContain('[redacted]')

    const formatted = formatConnectionTestError(new Error(raw), {
      providerLabel: 'OpenAI',
      apiKey: secret,
    })
    expect(formatted).not.toContain(secret)
  })

  it('resolves API key credentials saved in Obsidian SecretStorage', async () => {
    const fetchMock = mockFetchResponse(200, { data: [{ id: 'gpt-6.2-sol' }] })
    const secretStorage = {
      getSecret: jest.fn((id: string) =>
        id === 'smart-composer-openai' ? 'sk-from-secret-storage' : null,
      ),
    }

    const result = await testProviderConnection({
      provider: {
        type: 'openai',
        id: 'openai',
        credentialsSecretId: 'smart-composer-openai',
      },
      secretStorage,
    })

    expect(result).toEqual({ ok: true, message: 'Connection successful' })
    expect(secretStorage.getSecret).toHaveBeenCalledWith(
      'smart-composer-openai',
    )
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('resolves legacy UUID JSON payloads and openai-plan OAuth tokens from SecretStorage', async () => {
    const legacyId = 'smart-composer-12345678-1234-1234-1234-123456789abc'
    const oauthPayload = JSON.stringify({
      oauth: {
        accessToken: 'codex-keychain-access-token',
        refreshToken: 'codex-keychain-refresh-token',
        expiresAt: Date.now() + 600_000,
        idToken: 'id-token',
        scopes: [CODEX_PLAN_USAGE_SCOPE],
      },
    })
    const secretStorage = {
      getSecret: jest.fn((id: string) => {
        if (id === legacyId) {
          return JSON.stringify({ apiKey: 'sk-legacy-json-key' })
        }
        if (id === 'smart-composer-openai-plan') {
          return oauthPayload
        }
        return null
      }),
    }

    mockFetchResponse(200, { data: [] })
    const legacyResult = await testProviderConnection({
      provider: {
        type: 'openai',
        id: 'openai',
        credentialsSecretId: legacyId,
      },
      secretStorage,
    })
    expect(legacyResult).toEqual({ ok: true, message: 'Connection successful' })

    const codexFetch = mockFetchResponse(200, { models: [] })
    const planResult = await testProviderConnection({
      provider: {
        type: 'openai-plan',
        id: 'openai-plan',
        credentialsSecretId: 'smart-composer-openai-plan',
        registration: { clientId: 'client-1', subject: 'sub-1' },
      },
      secretStorage,
    })
    expect(planResult).toEqual({ ok: true, message: 'Connection successful' })
    expect(codexFetch).toHaveBeenCalledWith(
      expect.stringContaining('/models'),
      expect.objectContaining({
        headers: { authorization: 'Bearer codex-keychain-access-token' },
      }),
    )
  })

  it('does not read SecretStorage entries owned by other plugins', async () => {
    const secretStorage = {
      getSecret: jest.fn(() => 'other-plugin-secret'),
    }

    const result = await testProviderConnection({
      provider: {
        type: 'openai',
        id: 'openai',
        credentialsSecretId: 'other-plugin-key',
      },
      secretStorage,
    })

    expect(result.ok).toBe(false)
    expect(result.message).toMatch(/API key is missing/i)
    expect(secretStorage.getSecret).not.toHaveBeenCalled()
  })

  it('prefers an unsaved form API key over SecretStorage and redacts SecretStorage keys on error', async () => {
    const keychainSecret = 'sk-keychain-secret-do-not-leak'
    const secretStorage = {
      getSecret: jest.fn(() => keychainSecret),
    }

    const fetchWithTypedKey = mockFetchResponse(200, { data: [] })
    const typedResult = await testProviderConnection({
      provider: {
        type: 'openai',
        id: 'openai',
        apiKey: 'sk-newly-typed-key',
        credentialsSecretId: 'smart-composer-openai',
      },
      secretStorage,
    })
    expect(typedResult.ok).toBe(true)
    expect(secretStorage.getSecret).not.toHaveBeenCalled()
    expect(fetchWithTypedKey).toHaveBeenCalledTimes(1)

    mockFetchResponse(500, {
      error: { message: `Upstream error for ${keychainSecret}` },
    })
    const errorResult = await testProviderConnection({
      provider: {
        type: 'openai',
        id: 'openai',
        credentialsSecretId: 'smart-composer-openai',
      },
      secretStorage,
    })
    expect(errorResult.ok).toBe(false)
    expect(errorResult.message).not.toContain(keychainSecret)
  })
})
