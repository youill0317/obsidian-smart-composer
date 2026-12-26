import * as http from 'http'
import * as net from 'net'

import { Platform } from 'obsidian'

import {
  CodexCallbackCancelledError,
  isCodexCallbackCancelledError,
  startCodexCallbackServer,
  stopCodexCallbackServer,
} from './codexAuth'

async function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      if (!address || typeof address === 'string') {
        server.close(() => reject(new Error('Failed to allocate port')))
        return
      }
      const { port } = address
      server.close((err) => {
        if (err) reject(err)
        else resolve(port)
      })
    })
  })
}

async function httpGet(url: string): Promise<{ statusCode: number }> {
  return new Promise((resolve, reject) => {
    const req = http.get(url, { headers: { Connection: 'close' } }, (res) => {
      res.resume()
      res.on('end', () => resolve({ statusCode: res.statusCode ?? 0 }))
    })
    req.on('error', reject)
  })
}

describe('codexAuth callback server', () => {
  beforeEach(() => {
    Platform.isDesktop = true
    Platform.isMobile = false
  })

  afterEach(async () => {
    jest.restoreAllMocks()
    await stopCodexCallbackServer()
  })

  it('clears the timeout and rejects with CodexCallbackCancelledError when stopped', async () => {
    const port = await getFreePort()
    const setTimeoutSpy = jest.spyOn(global, 'setTimeout')
    const clearTimeoutSpy = jest.spyOn(global, 'clearTimeout')

    const callbackPromise = startCodexCallbackServer({
      state: 'test-state',
      redirectUri: `http://127.0.0.1:${port}/auth/callback`,
      timeoutMs: 60_000,
    })

    // Give server.listen a tick to bind
    await new Promise((resolve) => setTimeout(resolve, 20))

    const timeoutCallIndex = setTimeoutSpy.mock.calls.findIndex(
      ([, delay]) => delay === 60_000,
    )
    expect(timeoutCallIndex).toBeGreaterThanOrEqual(0)
    const timeoutHandle = setTimeoutSpy.mock.results[timeoutCallIndex]
      ?.value as ReturnType<typeof setTimeout>
    expect(timeoutHandle).toBeDefined()

    await stopCodexCallbackServer()

    let caughtError: unknown
    try {
      await callbackPromise
    } catch (error) {
      caughtError = error
    }

    expect(caughtError).toBeInstanceOf(CodexCallbackCancelledError)
    expect(isCodexCallbackCancelledError(caughtError)).toBe(true)
    expect(clearTimeoutSpy).toHaveBeenCalledWith(timeoutHandle)
  })

  it('cleanly cancels a prior callback server when started again on the same port', async () => {
    const port = await getFreePort()
    const redirectUri = `http://127.0.0.1:${port}/auth/callback`

    const firstPromise = startCodexCallbackServer({
      state: 'state-1',
      redirectUri,
      timeoutMs: 60_000,
    })
    firstPromise.catch(() => undefined)

    await new Promise((resolve) => setTimeout(resolve, 20))

    const secondPromise = startCodexCallbackServer({
      state: 'state-2',
      redirectUri,
      timeoutMs: 60_000,
    })

    await expect(firstPromise).rejects.toBeInstanceOf(
      CodexCallbackCancelledError,
    )

    await new Promise((resolve) => setTimeout(resolve, 20))

    const response = await httpGet(
      `${redirectUri}?code=auth-code-123&state=state-2&client_id=client-xyz`,
    )
    expect(response.statusCode).toBe(200)
    await expect(secondPromise).resolves.toEqual({
      code: 'auth-code-123',
      clientId: 'client-xyz',
    })
  })

  it('rejects on mobile when Platform.isDesktop is false', async () => {
    Platform.isDesktop = false
    Platform.isMobile = true

    await expect(
      startCodexCallbackServer({ state: 'mobile-state' }),
    ).rejects.toThrow('Codex callback server is not supported on mobile')
  })
})
