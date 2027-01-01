import * as http from 'http'

import { Platform, requestUrl } from 'obsidian'

import { DEFAULT_GWSCLI, GwscliOAuthClient } from '../../types/cli.types'

import {
  GOOGLE_OAUTH_AUTH_URI,
  GOOGLE_OAUTH_REVOKE_URI,
  GOOGLE_OAUTH_TOKEN_URI,
  GWSCLI_READONLY_SCOPES,
  GwscliAuthManager,
  GwscliCallbackCancelledError,
  buildFallbackGwscliScopes,
  isGwscliCallbackCancelledError,
  parseGoogleOAuthClientJson,
  parsePrintedScopes,
  selectGwscliSmokeTestCommand,
  startGoogleLoopbackServer,
} from './gwscliAuth'

jest.mock('obsidian', () => ({
  Platform: { isDesktop: true, isMobile: false },
  requestUrl: jest.fn(),
}))

const mockRequestUrl = jest.mocked(requestUrl)

const sampleClient: GwscliOAuthClient = {
  clientId: 'client-123.apps.googleusercontent.com',
  clientSecret: 'secret-456',
  authUri: GOOGLE_OAUTH_AUTH_URI,
  tokenUri: GOOGLE_OAUTH_TOKEN_URI,
  projectId: 'demo-project',
}

function makeConnection(
  overrides: Partial<typeof DEFAULT_GWSCLI> = {},
): typeof DEFAULT_GWSCLI {
  return {
    ...DEFAULT_GWSCLI,
    args: [],
    gwscliWriteServices: [],
    gwscliOAuthClient: sampleClient,
    ...overrides,
  }
}

function httpGet(url: string): Promise<{ statusCode: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.get(url, { headers: { Connection: 'close' } }, (res) => {
      let body = ''
      res.setEncoding('utf8')
      res.on('data', (chunk) => {
        body += chunk
      })
      res.on('end', () => resolve({ statusCode: res.statusCode ?? 0, body }))
    })
    req.on('error', reject)
  })
}

function mockResponse(status: number, body: unknown) {
  const text = typeof body === 'string' ? body : JSON.stringify(body)
  return {
    status,
    headers: {},
    arrayBuffer: new ArrayBuffer(0),
    text,
    json: typeof body === 'string' ? {} : body,
  }
}

beforeEach(() => {
  Platform.isDesktop = true
  mockRequestUrl.mockReset()
})

describe('parseGoogleOAuthClientJson', () => {
  it('parses valid Desktop app ("installed") OAuth JSON with defaults', () => {
    const parsed = parseGoogleOAuthClientJson(
      JSON.stringify({
        installed: {
          client_id: '  abc.apps.googleusercontent.com  ',
          client_secret: '  xyz  ',
          project_id: 'my-proj',
        },
      }),
    )
    expect(parsed).toEqual({
      clientId: 'abc.apps.googleusercontent.com',
      clientSecret: 'xyz',
      authUri: GOOGLE_OAUTH_AUTH_URI,
      tokenUri: GOOGLE_OAUTH_TOKEN_URI,
      projectId: 'my-proj',
    })
  })

  it('rejects Web application JSON, malformed JSON, missing fields, and non-Google endpoints', () => {
    expect(() =>
      parseGoogleOAuthClientJson(
        JSON.stringify({
          web: { client_id: 'a', client_secret: 'b' },
        }),
      ),
    ).toThrow(/Desktop app/)

    expect(() => parseGoogleOAuthClientJson('{bad')).toThrow(/parsed/)
    expect(() => parseGoogleOAuthClientJson('[]')).toThrow(/object/)
    expect(() =>
      parseGoogleOAuthClientJson(
        JSON.stringify({ installed: { client_id: 'a' } }),
      ),
    ).toThrow(/client_secret/)
    expect(() =>
      parseGoogleOAuthClientJson(
        JSON.stringify({
          installed: {
            client_id: 'a',
            client_secret: 'b',
            auth_uri: 'http://accounts.google.com/o/oauth2/v2/auth',
          },
        }),
      ),
    ).toThrow(/auth_uri/)
    expect(() =>
      parseGoogleOAuthClientJson(
        JSON.stringify({
          installed: {
            client_id: 'a',
            client_secret: 'b',
            token_uri: 'https://evil.example.com/token',
          },
        }),
      ),
    ).toThrow(/token_uri/)
  })
})

describe('scope helpers', () => {
  it('builds deduplicated fallback scopes and parses printed scope output', () => {
    const scopes = buildFallbackGwscliScopes(['drive', 'docs'])
    expect(scopes).toContain(GWSCLI_READONLY_SCOPES[0])
    expect(
      scopes.filter((s) => s === 'https://www.googleapis.com/auth/drive.file'),
    ).toHaveLength(1)
    expect(scopes).toContain('https://www.googleapis.com/auth/documents')

    expect(
      parsePrintedScopes(
        'https://www.googleapis.com/auth/gmail.readonly, https://www.googleapis.com/auth/drive.readonly\nhttps://www.googleapis.com/auth/gmail.readonly noise',
      ),
    ).toEqual([
      'https://www.googleapis.com/auth/gmail.readonly',
      'https://www.googleapis.com/auth/drive.readonly',
    ])
  })

  it('selects the highest-priority read-only smoke test matching granted scopes', () => {
    expect(
      selectGwscliSmokeTestCommand([
        'https://www.googleapis.com/auth/drive.readonly',
        'https://www.googleapis.com/auth/calendar.calendarlist.readonly',
      ]),
    ).toEqual(['calendar', 'list_calendars'])
    expect(
      selectGwscliSmokeTestCommand([
        'https://www.googleapis.com/auth/gmail.readonly',
      ]),
    ).toEqual(['gmail', 'list_labels'])
    expect(
      selectGwscliSmokeTestCommand([
        'https://www.googleapis.com/auth/tasks.readonly',
      ]),
    ).toEqual(['tasks', 'list_task_lists'])
    expect(
      selectGwscliSmokeTestCommand([
        'https://www.googleapis.com/auth/drive.readonly',
      ]),
    ).toEqual(['drive', 'list_recent_files'])
    expect(
      selectGwscliSmokeTestCommand([
        'https://www.googleapis.com/auth/contacts.readonly',
      ]),
    ).toBeNull()
  })
})

describe('startGoogleLoopbackServer', () => {
  it('ignores non-root paths and invalid state, then resolves on matching code', async () => {
    const server = await startGoogleLoopbackServer({
      state: 'expected-state',
      timeoutMs: 10_000,
    })
    try {
      const favicon = await httpGet(`${server.redirectUri}favicon.ico`)
      expect(favicon.statusCode).toBe(404)

      const wrongState = await httpGet(
        `${server.redirectUri}?state=wrong&code=bad`,
      )
      expect(wrongState.statusCode).toBe(400)

      const ok = await httpGet(
        `${server.redirectUri}?state=expected-state&code=auth-code-1`,
      )
      expect(ok.statusCode).toBe(200)
      expect(ok.body).toContain('Authorization successful')

      await expect(server.waitForCode).resolves.toEqual({ code: 'auth-code-1' })
    } finally {
      server.close()
    }
  })

  it('rejects with cancellation error when aborted', async () => {
    const controller = new AbortController()
    const server = await startGoogleLoopbackServer({
      state: 's',
      timeoutMs: 10_000,
      signal: controller.signal,
    })
    controller.abort()
    let caught: unknown
    try {
      await server.waitForCode
    } catch (error) {
      caught = error
    }
    expect(caught).toBeInstanceOf(GwscliCallbackCancelledError)
    expect(isGwscliCallbackCancelledError(caught)).toBe(true)
  })
})

describe('GwscliAuthManager', () => {
  afterEach(() => {
    jest.restoreAllMocks()
  })

  it('signs in interactively, deduplicates refreshes, preserves refresh token, and disconnects cleanly', async () => {
    const auth = new GwscliAuthManager()
    const listener = jest.fn()
    const unsubscribe = auth.subscribe(listener)
    const connection = makeConnection()

    mockRequestUrl.mockResolvedValueOnce(
      mockResponse(200, {
        access_token: 'access-1',
        refresh_token: 'refresh-1',
        expires_in: 10,
        scope: 'https://www.googleapis.com/auth/calendar.calendarlist.readonly',
      }),
    )

    const session = await auth.signInInteractive({
      connection,
      scopes: [
        'https://www.googleapis.com/auth/calendar.calendarlist.readonly',
      ],
      openUrl: (rawUrl) => {
        const parsed = new URL(rawUrl)
        const redirectUri = parsed.searchParams.get('redirect_uri') ?? ''
        const state = parsed.searchParams.get('state') ?? ''
        expect(redirectUri).not.toBe('')
        expect(state).not.toBe('')
        expect(parsed.searchParams.get('code_challenge_method')).toBe('S256')
        expect(parsed.searchParams.get('access_type')).toBe('offline')
        expect(parsed.searchParams.get('prompt')).toBe('select_account consent')
        void httpGet(
          `${redirectUri}?state=${encodeURIComponent(state)}&code=c1`,
        )
      },
    })

    expect(session.accessToken).toBe('access-1')
    expect(auth.isConnected(connection)).toBe(true)
    const info = auth.getSessionInfo(connection)
    expect(info).toEqual({
      connected: true,
      grantedScopes: [
        'https://www.googleapis.com/auth/calendar.calendarlist.readonly',
      ],
      expiresAt: expect.any(Number),
    })
    expect(JSON.stringify(info)).not.toContain('access-1')
    expect(JSON.stringify(info)).not.toContain('refresh-1')

    // Token expires in 10s (within 60s margin), so concurrent calls share one refresh.
    let resolveRefresh!: (value: ReturnType<typeof mockResponse>) => void
    mockRequestUrl.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveRefresh = resolve
        }) as ReturnType<typeof requestUrl>,
    )

    const p1 = auth.getValidAccessToken(connection)
    const p2 = auth.getValidAccessToken(connection)
    await Promise.resolve()
    expect(mockRequestUrl).toHaveBeenCalledTimes(2)

    resolveRefresh(
      mockResponse(200, {
        access_token: 'access-2',
        expires_in: 3600,
      }),
    )
    await expect(Promise.all([p1, p2])).resolves.toEqual([
      'access-2',
      'access-2',
    ])

    // Refresh without refresh_token keeps the existing refresh token for disconnect revocation.
    mockRequestUrl.mockResolvedValueOnce(mockResponse(200, ''))
    const result = await auth.disconnect(connection.id)
    expect(result).toEqual({ revoked: true })
    expect(auth.isConnected(connection)).toBe(false)
    expect(mockRequestUrl).toHaveBeenLastCalledWith(
      expect.objectContaining({
        url: GOOGLE_OAUTH_REVOKE_URI,
        body: 'token=refresh-1',
      }),
    )
    expect(listener).toHaveBeenCalled()
    unsubscribe()
  })

  it('clears the session on terminal refresh errors and on client/scope changes', async () => {
    const auth = new GwscliAuthManager()
    const connection = makeConnection()

    mockRequestUrl.mockResolvedValueOnce(
      mockResponse(200, {
        access_token: 'access-1',
        refresh_token: 'refresh-1',
        expires_in: 10,
      }),
    )
    await auth.signInInteractive({
      connection,
      scopes: ['https://www.googleapis.com/auth/drive.readonly'],
      openUrl: (rawUrl) => {
        const parsed = new URL(rawUrl)
        const state = parsed.searchParams.get('state') ?? ''
        void httpGet(
          `${parsed.searchParams.get('redirect_uri') ?? ''}?state=${encodeURIComponent(
            state,
          )}&code=c1`,
        )
      },
    })

    mockRequestUrl.mockResolvedValueOnce(
      mockResponse(400, { error: 'invalid_grant' }),
    )
    await expect(auth.getValidAccessToken(connection)).rejects.toThrow(
      /not connected for this session/i,
    )
    expect(auth.isConnected(connection)).toBe(false)

    // Re-sign in and change write services -> invalidated and revoked.
    mockRequestUrl.mockResolvedValueOnce(
      mockResponse(200, {
        access_token: 'access-2',
        refresh_token: 'refresh-2',
        expires_in: 3600,
      }),
    )
    await auth.signInInteractive({
      connection,
      scopes: ['https://www.googleapis.com/auth/drive.readonly'],
      openUrl: (rawUrl) => {
        const parsed = new URL(rawUrl)
        const state = parsed.searchParams.get('state') ?? ''
        void httpGet(
          `${parsed.searchParams.get('redirect_uri') ?? ''}?state=${encodeURIComponent(
            state,
          )}&code=c2`,
        )
      },
    })

    mockRequestUrl.mockResolvedValueOnce(mockResponse(200, ''))
    const changed = makeConnection({ gwscliWriteServices: ['drive'] })
    expect(auth.isConnected(changed)).toBe(false)
    await expect(auth.getValidAccessToken(changed)).rejects.toThrow(
      /not connected for this session/i,
    )
    expect(mockRequestUrl).toHaveBeenLastCalledWith(
      expect.objectContaining({
        url: GOOGLE_OAUTH_REVOKE_URI,
        body: 'token=refresh-2',
      }),
    )
  })

  it('clears and fires best-effort revocation on cleanup()', async () => {
    const auth = new GwscliAuthManager()
    const connection = makeConnection()
    mockRequestUrl.mockResolvedValueOnce(
      mockResponse(200, {
        access_token: 'access-cleanup',
        refresh_token: 'refresh-cleanup',
        expires_in: 3600,
      }),
    )
    await auth.signInInteractive({
      connection,
      scopes: ['https://www.googleapis.com/auth/gmail.readonly'],
      openUrl: (rawUrl) => {
        const parsed = new URL(rawUrl)
        const state = parsed.searchParams.get('state') ?? ''
        void httpGet(
          `${parsed.searchParams.get('redirect_uri') ?? ''}?state=${encodeURIComponent(
            state,
          )}&code=c3`,
        )
      },
    })

    mockRequestUrl.mockResolvedValueOnce(mockResponse(200, ''))
    auth.cleanup()
    expect(auth.isConnected(connection)).toBe(false)
    await Promise.resolve()
    expect(mockRequestUrl).toHaveBeenLastCalledWith(
      expect.objectContaining({
        url: GOOGLE_OAUTH_REVOKE_URI,
        body: 'token=refresh-cleanup',
      }),
    )
  })
})
