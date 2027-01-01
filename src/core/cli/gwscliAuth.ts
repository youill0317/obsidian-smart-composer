import { Platform, requestUrl } from 'obsidian'

import {
  CliConnection,
  GwscliOAuthClient,
  GwscliWriteService,
} from '../../types/cli.types'

export const GOOGLE_OAUTH_AUTH_URI =
  'https://accounts.google.com/o/oauth2/v2/auth'
export const GOOGLE_OAUTH_TOKEN_URI = 'https://oauth2.googleapis.com/token'
export const GOOGLE_OAUTH_REVOKE_URI = 'https://oauth2.googleapis.com/revoke'

export const GWSCLI_READONLY_SCOPES = [
  'https://www.googleapis.com/auth/gmail.readonly',
  'https://www.googleapis.com/auth/drive.readonly',
  'https://www.googleapis.com/auth/documents.readonly',
  'https://www.googleapis.com/auth/spreadsheets.readonly',
  'https://www.googleapis.com/auth/presentations.readonly',
  'https://www.googleapis.com/auth/calendar.calendarlist.readonly',
  'https://www.googleapis.com/auth/calendar.events.readonly',
  'https://www.googleapis.com/auth/calendar.events.freebusy',
  'https://www.googleapis.com/auth/chat.spaces.readonly',
  'https://www.googleapis.com/auth/chat.memberships.readonly',
  'https://www.googleapis.com/auth/chat.messages.readonly',
  'https://www.googleapis.com/auth/tasks.readonly',
  'https://www.googleapis.com/auth/contacts.readonly',
  'https://www.googleapis.com/auth/directory.readonly',
] as const

export const GWSCLI_WRITE_SERVICE_SCOPES: Record<
  GwscliWriteService,
  readonly string[]
> = {
  drive: ['https://www.googleapis.com/auth/drive.file'],
  gmail: [
    'https://www.googleapis.com/auth/gmail.compose',
    'https://www.googleapis.com/auth/gmail.modify',
    'https://www.googleapis.com/auth/gmail.settings.basic',
  ],
  calendar: ['https://www.googleapis.com/auth/calendar.events'],
  docs: [
    'https://www.googleapis.com/auth/drive.file',
    'https://www.googleapis.com/auth/documents',
  ],
  sheets: [
    'https://www.googleapis.com/auth/drive.file',
    'https://www.googleapis.com/auth/spreadsheets',
  ],
  slides: [
    'https://www.googleapis.com/auth/drive.file',
    'https://www.googleapis.com/auth/presentations',
  ],
  tasks: ['https://www.googleapis.com/auth/tasks'],
  chat: [
    'https://www.googleapis.com/auth/chat.messages.create',
    'https://www.googleapis.com/auth/chat.users.readstate',
    'https://www.googleapis.com/auth/chat.users.spacesettings',
    'https://www.googleapis.com/auth/chat.memberships',
    'https://www.googleapis.com/auth/chat.messages.reactions.create',
    'https://www.googleapis.com/auth/chat.spaces.create',
  ],
}

const DEFAULT_CALLBACK_TIMEOUT_MS = 180_000
const REFRESH_MARGIN_MS = 60_000
const ALLOWED_AUTH_HOSTNAMES = new Set(['accounts.google.com'])
const ALLOWED_TOKEN_HOSTNAMES = new Set([
  'oauth2.googleapis.com',
  'www.googleapis.com',
])
const TERMINAL_REFRESH_ERROR_CODES = new Set([
  'invalid_grant',
  'invalid_client',
  'unauthorized_client',
])

export type GoogleTokenResponse = {
  access_token: string
  refresh_token?: string
  expires_in?: number
  scope?: string
  token_type?: string
}

export type GwscliSession = {
  accessToken: string
  refreshToken?: string
  expiresAt: number
  grantedScopes: string[]
  clientId: string
  clientSecret: string
  tokenUri: string
  writeServicesKey: string
}

export type GwscliSessionInfo = {
  connected: boolean
  grantedScopes: string[]
  expiresAt: number
}

export class GwscliCallbackCancelledError extends Error {
  constructor(message = 'Google sign-in cancelled.') {
    super(message)
    this.name = 'GwscliCallbackCancelledError'
  }
}

export function isGwscliCallbackCancelledError(error: unknown): boolean {
  return error instanceof GwscliCallbackCancelledError
}

export class GwscliOAuthError extends Error {
  constructor(
    message: string,
    public status: number,
    public code?: string,
  ) {
    super(message)
    this.name = 'GwscliOAuthError'
  }
}

function validateGoogleEndpoint(
  value: unknown,
  fallback: string,
  allowedHostnames: ReadonlySet<string>,
  label: string,
): string {
  if (value === undefined || value === null || value === '') return fallback
  if (typeof value !== 'string') {
    throw new Error(`Invalid ${label} in Google OAuth client JSON.`)
  }
  const trimmed = value.trim()
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    throw new Error(`Invalid ${label} URL in Google OAuth client JSON.`)
  }
  if (parsed.protocol !== 'https:' || !allowedHostnames.has(parsed.hostname)) {
    throw new Error(
      `Unsupported ${label} host in Google OAuth client JSON. Expected Google OAuth HTTPS endpoint.`,
    )
  }
  return trimmed
}

export function parseGoogleOAuthClientJson(raw: string): GwscliOAuthClient {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw new Error('Google OAuth client JSON could not be parsed.')
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Google OAuth client JSON must be a JSON object.')
  }
  const record = parsed as Record<string, unknown>
  const installed = record.installed
  if (record.web && !installed) {
    throw new Error(
      'This JSON is for a Web application client. Create a Desktop app ("installed") OAuth client in Google Cloud.',
    )
  }
  if (!installed || typeof installed !== 'object' || Array.isArray(installed)) {
    throw new Error(
      'Google OAuth client JSON must contain an "installed" object from a Desktop app client.',
    )
  }
  const config = installed as Record<string, unknown>
  const clientId =
    typeof config.client_id === 'string' ? config.client_id.trim() : ''
  const clientSecret =
    typeof config.client_secret === 'string' ? config.client_secret.trim() : ''
  if (!clientId || !clientSecret) {
    throw new Error(
      'Google OAuth client JSON is missing "installed.client_id" or "installed.client_secret".',
    )
  }
  const authUri = validateGoogleEndpoint(
    config.auth_uri,
    GOOGLE_OAUTH_AUTH_URI,
    ALLOWED_AUTH_HOSTNAMES,
    'auth_uri',
  )
  const tokenUri = validateGoogleEndpoint(
    config.token_uri,
    GOOGLE_OAUTH_TOKEN_URI,
    ALLOWED_TOKEN_HOSTNAMES,
    'token_uri',
  )
  const projectId =
    typeof config.project_id === 'string' && config.project_id.trim()
      ? config.project_id.trim()
      : undefined
  return {
    clientId,
    clientSecret,
    authUri,
    tokenUri,
    ...(projectId ? { projectId } : {}),
  }
}

export function buildFallbackGwscliScopes(
  writeServices: readonly GwscliWriteService[],
): string[] {
  const scopes = new Set<string>(GWSCLI_READONLY_SCOPES)
  for (const service of writeServices) {
    const serviceScopes = GWSCLI_WRITE_SERVICE_SCOPES[service]
    if (serviceScopes) {
      for (const scope of serviceScopes) {
        scopes.add(scope)
      }
    }
  }
  return [...scopes]
}

export function parsePrintedScopes(stdout: string): string[] {
  const scopes = new Set<string>()
  for (const token of stdout.split(/[\s,]+/)) {
    const trimmed = token.trim()
    if (
      trimmed.startsWith('https://www.googleapis.com/auth/') ||
      trimmed.startsWith('https://')
    ) {
      scopes.add(trimmed)
    }
  }
  return [...scopes]
}

export function selectGwscliSmokeTestCommand(
  grantedScopes: readonly string[],
): string[] | null {
  const granted = new Set(grantedScopes)
  const hasAny = (...candidates: string[]) =>
    candidates.some((scope) => granted.has(scope))

  if (
    hasAny(
      'https://www.googleapis.com/auth/calendar.calendarlist.readonly',
      'https://www.googleapis.com/auth/calendar.readonly',
      'https://www.googleapis.com/auth/calendar',
    )
  ) {
    return ['calendar', 'list_calendars']
  }
  if (
    hasAny(
      'https://www.googleapis.com/auth/gmail.readonly',
      'https://www.googleapis.com/auth/gmail.modify',
    )
  ) {
    return ['gmail', 'list_labels']
  }
  if (
    hasAny(
      'https://www.googleapis.com/auth/tasks.readonly',
      'https://www.googleapis.com/auth/tasks',
    )
  ) {
    return ['tasks', 'list_task_lists']
  }
  if (
    hasAny(
      'https://www.googleapis.com/auth/drive.readonly',
      'https://www.googleapis.com/auth/drive.file',
      'https://www.googleapis.com/auth/drive',
    )
  ) {
    return ['drive', 'list_recent_files']
  }
  return null
}

function base64UrlEncode(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer)
  let binary = ''
  for (const byte of bytes) {
    binary += String.fromCharCode(byte)
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

function generateRandomState(): string {
  return base64UrlEncode(crypto.getRandomValues(new Uint8Array(32)).buffer)
}

function generateRandomVerifier(length = 64): string {
  const chars =
    'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~'
  const bytes = crypto.getRandomValues(new Uint8Array(length))
  return Array.from(bytes)
    .map((b) => chars[b % chars.length])
    .join('')
}

async function generatePkce(): Promise<{
  verifier: string
  challenge: string
}> {
  const verifier = generateRandomVerifier(64)
  const data = new TextEncoder().encode(verifier)
  const hash = await crypto.subtle.digest('SHA-256', data)
  return { verifier, challenge: base64UrlEncode(hash) }
}

export function buildGoogleAuthorizeUrl(params: {
  client: GwscliOAuthClient
  redirectUri: string
  scopes: readonly string[]
  state: string
  pkceChallenge: string
}): string {
  const query = new URLSearchParams({
    client_id: params.client.clientId,
    redirect_uri: params.redirectUri,
    response_type: 'code',
    scope: params.scopes.join(' '),
    state: params.state,
    code_challenge: params.pkceChallenge,
    code_challenge_method: 'S256',
    access_type: 'offline',
    prompt: 'select_account consent',
    include_granted_scopes: 'true',
  })
  return `${params.client.authUri}?${query.toString()}`
}

function parseOAuthErrorCode(text: string): string | undefined {
  try {
    const parsed = JSON.parse(text) as { error?: unknown }
    if (typeof parsed.error === 'string') return parsed.error
    if (
      parsed.error &&
      typeof parsed.error === 'object' &&
      typeof (parsed.error as { code?: unknown }).code === 'string'
    ) {
      return (parsed.error as { code: string }).code
    }
  } catch {
    // Non-JSON error body.
  }
  return undefined
}

// oauth2.googleapis.com does not send CORS headers to app://obsidian.md,
// so OAuth token and revoke requests must use Obsidian's requestUrl.
async function postGoogleTokenEndpoint(
  tokenUri: string,
  body: Record<string, string>,
): Promise<GoogleTokenResponse> {
  const response = await requestUrl({
    url: tokenUri,
    method: 'POST',
    contentType: 'application/x-www-form-urlencoded',
    body: new URLSearchParams(body).toString(),
    throw: false,
  })
  if (response.status >= 400) {
    const code = parseOAuthErrorCode(response.text)
    throw new GwscliOAuthError(
      `Google OAuth token request failed: ${response.status}${code ? ` (${code})` : ''}`,
      response.status,
      code,
    )
  }
  const data = response.json as Partial<GoogleTokenResponse>
  if (!data?.access_token || typeof data.access_token !== 'string') {
    throw new GwscliOAuthError(
      'Google OAuth token response did not include an access token.',
      response.status,
    )
  }
  return data as GoogleTokenResponse
}

export async function exchangeGoogleAuthCode(params: {
  client: GwscliOAuthClient
  code: string
  redirectUri: string
  pkceVerifier: string
}): Promise<GoogleTokenResponse> {
  return postGoogleTokenEndpoint(params.client.tokenUri, {
    grant_type: 'authorization_code',
    client_id: params.client.clientId,
    client_secret: params.client.clientSecret,
    code: params.code,
    redirect_uri: params.redirectUri,
    code_verifier: params.pkceVerifier,
  })
}

export async function refreshGoogleAccessToken(params: {
  clientId: string
  clientSecret: string
  tokenUri: string
  refreshToken: string
}): Promise<GoogleTokenResponse> {
  return postGoogleTokenEndpoint(params.tokenUri, {
    grant_type: 'refresh_token',
    client_id: params.clientId,
    client_secret: params.clientSecret,
    refresh_token: params.refreshToken,
  })
}

export async function revokeGoogleToken(token: string): Promise<boolean> {
  try {
    const response = await requestUrl({
      url: GOOGLE_OAUTH_REVOKE_URI,
      method: 'POST',
      contentType: 'application/x-www-form-urlencoded',
      body: new URLSearchParams({ token }).toString(),
      throw: false,
    })
    return response.status >= 200 && response.status < 300
  } catch {
    return false
  }
}

export type GoogleLoopbackServer = {
  redirectUri: string
  waitForCode: Promise<{ code: string }>
  close: () => void
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

export async function startGoogleLoopbackServer(params: {
  state: string
  timeoutMs?: number
  signal?: AbortSignal
}): Promise<GoogleLoopbackServer> {
  if (!Platform.isDesktop) {
    throw new Error('Google sign-in is supported on desktop only.')
  }
  if (params.signal?.aborted) {
    throw new GwscliCallbackCancelledError()
  }

  // Lazy require keeps desktop Node built-ins out of mobile module evaluation.
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const http = require('http') as typeof import('http')

  return new Promise((resolveStart, rejectStart) => {
    let finalized = false
    let started = false
    let timeout: ReturnType<typeof setTimeout> | undefined
    let resolveCode!: (result: { code: string }) => void
    let rejectCode!: (error: Error) => void

    const waitForCode = new Promise<{ code: string }>((res, rej) => {
      resolveCode = res
      rejectCode = rej
    })
    // Avoid transient unhandled rejections before the caller awaits waitForCode.
    waitForCode.catch(() => undefined)

    const onAbort = () => {
      finalize(new GwscliCallbackCancelledError())
    }

    const server = http.createServer((req, res) => {
      res.setHeader('Connection', 'close')
      let requestUrl: URL
      try {
        requestUrl = new URL(req.url ?? '/', 'http://127.0.0.1')
      } catch {
        res.statusCode = 400
        res.end('Bad request')
        return
      }

      if (requestUrl.pathname !== '/') {
        res.statusCode = 404
        res.end('Not found')
        return
      }

      const incomingState = requestUrl.searchParams.get('state')
      const code = requestUrl.searchParams.get('code')
      const error = requestUrl.searchParams.get('error')
      const errorDescription = requestUrl.searchParams.get('error_description')

      // Keep waiting: stray local requests must not abort the real OAuth redirect.
      if (incomingState !== params.state) {
        res.statusCode = 400
        res.setHeader('Content-Type', 'text/plain; charset=utf-8')
        res.end('Invalid state parameter.')
        return
      }

      if (error) {
        const message = errorDescription ?? error
        res.statusCode = 400
        res.setHeader('Content-Type', 'text/html; charset=utf-8')
        res.end(
          `<!doctype html><html><head><meta charset="utf-8"><title>Authorization Failed</title></head><body><p>Authorization failed: ${escapeHtml(message)}. You can close this tab and return to Obsidian.</p></body></html>`,
        )
        finalize(new Error(`Google authorization failed: ${message}`))
        return
      }

      if (!code) {
        res.statusCode = 400
        res.setHeader('Content-Type', 'text/html; charset=utf-8')
        res.end(
          '<!doctype html><html><head><meta charset="utf-8"><title>Authorization Failed</title></head><body><p>Missing authorization code. You can close this tab and return to Obsidian.</p></body></html>',
        )
        finalize(new Error('Missing authorization code from Google OAuth.'))
        return
      }

      res.statusCode = 200
      res.setHeader('Content-Type', 'text/html; charset=utf-8')
      res.end(
        '<!doctype html><html><head><meta charset="utf-8"><title>Authorization Successful</title></head><body><p>Authorization successful. You can close this tab and return to Obsidian.</p><script>setTimeout(() => window.close(), 1500)</script></body></html>',
      )
      finalize(undefined, { code })
    })

    const finalize = (error?: Error, result?: { code: string }) => {
      if (finalized) return
      finalized = true
      if (timeout) {
        clearTimeout(timeout)
        timeout = undefined
      }
      params.signal?.removeEventListener('abort', onAbort)
      try {
        server.close()
      } catch {
        // Ignore close errors if server was never bound.
      }
      if (!started) {
        rejectStart(
          error ?? new Error('OAuth callback server failed to start.'),
        )
        rejectCode(error ?? new Error('OAuth callback server failed to start.'))
        return
      }
      if (error) {
        rejectCode(error)
      } else if (result) {
        resolveCode(result)
      } else {
        rejectCode(new Error('OAuth callback failed.'))
      }
    }

    const close = () => {
      finalize(new GwscliCallbackCancelledError())
    }

    server.on('error', (error) => {
      finalize(
        error instanceof Error
          ? error
          : new Error('OAuth callback server error.'),
      )
    })

    server.listen(0, '127.0.0.1', () => {
      if (finalized) {
        server.close()
        return
      }
      const address = server.address()
      if (!address || typeof address === 'string') {
        finalize(new Error('Failed to bind local OAuth callback port.'))
        return
      }
      started = true
      timeout = setTimeout(() => {
        finalize(
          new Error('Google sign-in timed out before completing in browser.'),
        )
      }, params.timeoutMs ?? DEFAULT_CALLBACK_TIMEOUT_MS)
      params.signal?.addEventListener('abort', onAbort, { once: true })
      if (params.signal?.aborted) {
        onAbort()
        return
      }
      resolveStart({
        redirectUri: `http://127.0.0.1:${address.port}/`,
        waitForCode,
        close,
      })
    })
  })
}

function getWriteServicesKey(connection: CliConnection): string {
  return [...(connection.gwscliWriteServices ?? [])].sort().join(',')
}

function sessionMatchesConnection(
  session: GwscliSession,
  connection: CliConnection,
): boolean {
  const client = connection.gwscliOAuthClient
  if (!client) return false
  return (
    session.clientId === client.clientId &&
    session.clientSecret === client.clientSecret &&
    session.tokenUri === client.tokenUri &&
    session.writeServicesKey === getWriteServicesKey(connection)
  )
}

function isTerminalRefreshError(error: unknown): boolean {
  if (!(error instanceof GwscliOAuthError)) return false
  if (error.code && TERMINAL_REFRESH_ERROR_CODES.has(error.code)) return true
  return error.status === 400 || error.status === 401
}

const NOT_CONNECTED_MESSAGE =
  'Google Workspace is not connected for this session. Open Settings -> Smart Composer -> CLI and click Connect & Test to sign in.'

export class GwscliAuthManager {
  private readonly sessions = new Map<string, GwscliSession>()
  private readonly inFlightRefreshes = new Map<string, Promise<GwscliSession>>()
  private readonly activeLogins = new Map<string, () => void>()
  private readonly listeners = new Set<() => void>()

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  private notify() {
    for (const listener of [...this.listeners]) {
      try {
        listener()
      } catch (error) {
        console.error('Error in gwscli auth listener:', error)
      }
    }
  }

  isConnected(connection: CliConnection): boolean {
    const session = this.sessions.get(connection.id)
    return !!session && sessionMatchesConnection(session, connection)
  }

  getSessionInfo(connection: CliConnection): GwscliSessionInfo | null {
    const session = this.sessions.get(connection.id)
    if (!session || !sessionMatchesConnection(session, connection)) {
      return null
    }
    return {
      connected: true,
      grantedScopes: [...session.grantedScopes],
      expiresAt: session.expiresAt,
    }
  }

  async getValidAccessToken(connection: CliConnection): Promise<string> {
    const client = connection.gwscliOAuthClient
    if (!client) {
      throw new Error(
        'Google OAuth client JSON is not configured in Obsidian Keychain. Open Edit to add it.',
      )
    }
    const session = this.sessions.get(connection.id)
    if (!session) {
      throw new Error(NOT_CONNECTED_MESSAGE)
    }
    if (!sessionMatchesConnection(session, connection)) {
      await this.disconnect(connection.id)
      throw new Error(NOT_CONNECTED_MESSAGE)
    }
    if (session.expiresAt - REFRESH_MARGIN_MS > Date.now()) {
      return session.accessToken
    }
    const refreshed = await this.refreshShared(connection.id, session)
    return refreshed.accessToken
  }

  private refreshShared(
    cliId: string,
    session: GwscliSession,
  ): Promise<GwscliSession> {
    const existing = this.inFlightRefreshes.get(cliId)
    if (existing) return existing

    if (!session.refreshToken) {
      this.sessions.delete(cliId)
      this.notify()
      return Promise.reject(new Error(NOT_CONNECTED_MESSAGE))
    }

    const refreshToken = session.refreshToken
    const refreshPromise = refreshGoogleAccessToken({
      clientId: session.clientId,
      clientSecret: session.clientSecret,
      tokenUri: session.tokenUri,
      refreshToken,
    })
      .then((tokens) => {
        // Ignore stale refresh if the user disconnected or re-signed in mid-flight.
        if (this.sessions.get(cliId) !== session) {
          throw new Error(NOT_CONNECTED_MESSAGE)
        }
        const grantedScopes = tokens.scope
          ? tokens.scope.split(/\s+/).filter(Boolean)
          : session.grantedScopes
        const updated: GwscliSession = {
          ...session,
          accessToken: tokens.access_token,
          refreshToken: tokens.refresh_token ?? refreshToken,
          expiresAt: Date.now() + (tokens.expires_in ?? 3600) * 1000,
          grantedScopes,
        }
        this.sessions.set(cliId, updated)
        this.notify()
        return updated
      })
      .catch((error: unknown) => {
        if (
          this.sessions.get(cliId) === session &&
          isTerminalRefreshError(error)
        ) {
          this.sessions.delete(cliId)
          this.notify()
          throw new Error(NOT_CONNECTED_MESSAGE)
        }
        throw error
      })
      .finally(() => {
        if (this.inFlightRefreshes.get(cliId) === refreshPromise) {
          this.inFlightRefreshes.delete(cliId)
        }
      })

    this.inFlightRefreshes.set(cliId, refreshPromise)
    return refreshPromise
  }

  async signInInteractive(params: {
    connection: CliConnection
    scopes: readonly string[]
    signal?: AbortSignal
    openUrl?: (url: string) => void
    timeoutMs?: number
  }): Promise<GwscliSession> {
    const { connection, scopes, signal, openUrl, timeoutMs } = params
    const client = connection.gwscliOAuthClient
    if (!client) {
      throw new Error(
        'Google OAuth client JSON is not configured in Obsidian Keychain. Open Edit to add it.',
      )
    }
    if (!scopes.length) {
      throw new Error('No Google OAuth scopes were requested.')
    }

    this.activeLogins.get(connection.id)?.()
    await this.disconnect(connection.id)

    if (signal?.aborted) {
      throw new GwscliCallbackCancelledError()
    }

    const state = generateRandomState()
    const pkce = await generatePkce()
    const server = await startGoogleLoopbackServer({
      state,
      timeoutMs,
      signal,
    })
    this.activeLogins.set(connection.id, server.close)

    try {
      const authorizeUrl = buildGoogleAuthorizeUrl({
        client,
        redirectUri: server.redirectUri,
        scopes,
        state,
        pkceChallenge: pkce.challenge,
      })
      const open = openUrl ?? ((url: string) => window.open(url, '_blank'))
      open(authorizeUrl)

      const { code } = await server.waitForCode
      if (signal?.aborted) {
        throw new GwscliCallbackCancelledError()
      }

      const tokens = await exchangeGoogleAuthCode({
        client,
        code,
        redirectUri: server.redirectUri,
        pkceVerifier: pkce.verifier,
      })

      if (signal?.aborted) {
        void revokeGoogleToken(tokens.refresh_token ?? tokens.access_token)
        throw new GwscliCallbackCancelledError()
      }

      const grantedScopes = tokens.scope
        ? tokens.scope.split(/\s+/).filter(Boolean)
        : [...scopes]

      const session: GwscliSession = {
        accessToken: tokens.access_token,
        refreshToken: tokens.refresh_token,
        expiresAt: Date.now() + (tokens.expires_in ?? 3600) * 1000,
        grantedScopes,
        clientId: client.clientId,
        clientSecret: client.clientSecret,
        tokenUri: client.tokenUri,
        writeServicesKey: getWriteServicesKey(connection),
      }
      this.sessions.set(connection.id, session)
      this.notify()
      return session
    } finally {
      server.close()
      if (this.activeLogins.get(connection.id) === server.close) {
        this.activeLogins.delete(connection.id)
      }
    }
  }

  async disconnect(cliId: string): Promise<{ revoked: boolean }> {
    this.activeLogins.get(cliId)?.()
    this.activeLogins.delete(cliId)

    const inFlight = this.inFlightRefreshes.get(cliId)
    if (inFlight) {
      this.inFlightRefreshes.delete(cliId)
      await inFlight.catch(() => undefined)
    }

    const session = this.sessions.get(cliId)
    if (!session) {
      return { revoked: false }
    }
    this.sessions.delete(cliId)
    this.notify()

    const token = session.refreshToken ?? session.accessToken
    const revoked = token ? await revokeGoogleToken(token) : false
    return { revoked }
  }

  cleanup() {
    for (const close of [...this.activeLogins.values()]) {
      close()
    }
    this.activeLogins.clear()
    this.inFlightRefreshes.clear()

    const sessions = [...this.sessions.values()]
    this.sessions.clear()
    if (sessions.length > 0) {
      this.notify()
      for (const session of sessions) {
        const token = session.refreshToken ?? session.accessToken
        if (token) {
          void revokeGoogleToken(token)
        }
      }
    }
  }
}
