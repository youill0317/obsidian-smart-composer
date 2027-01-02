import * as fs from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

import { App, FileSystemAdapter } from 'obsidian'

import { smartComposerSettingsSchema } from '../../settings/schema/setting.types'
import { CLI_TOOL_NAME } from '../../types/cli.types'
import { ToolCallResponseStatus as Status } from '../../types/tool-call.types'
import { ToolManager } from '../tools/toolManager'

import { CliManager } from './cliManager'
import { GwscliAuthManager, GwscliCallbackCancelledError } from './gwscliAuth'
import { runCli } from './runner'

jest.mock('obsidian', () => ({
  Platform: { isDesktop: true, isWin: true },
  FileSystemAdapter: class {
    getBasePath() {
      return process.cwd()
    }
  },
  requestUrl: jest.fn(),
}))
jest.mock('./runner', () => ({ runCli: jest.fn() }))

const { mkdtempSync, rmSync, symlinkSync, unlinkSync, writeFileSync } = fs
const run = jest.mocked(runCli)
let directory: string

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'cli-approval-'))
  writeFileSync(join(directory, 'Obsidian.com'), '')
  run.mockReset()
})

afterEach(() => {
  jest.restoreAllMocks()
  rmSync(directory, { recursive: true, force: true })
})

function setup() {
  const settings = smartComposerSettingsSchema.parse({})
  const connection = settings.cli.connections[0]
  connection.enabled = true
  connection.command = join(directory, 'Obsidian.com')
  const app = { vault: { adapter: new FileSystemAdapter() } } as unknown as App
  const manager = new CliManager(app, () => settings)
  return { manager, connection, cliId: connection.id }
}

it('runs a write only once and only with the latest approval', async () => {
  const { manager, connection, cliId } = setup()
  const request = { cliId, args: ['append', 'path=note.md', 'content=text'] }
  const old = await manager.prepare(request)
  connection.timeoutSeconds += 1
  expect((await manager.execute('one', request)).status).toBe(
    Status.PendingApproval,
  )
  expect((await manager.execute('one', request, old)).status).toBe(
    Status.PendingApproval,
  )
  expect(run).not.toHaveBeenCalled()

  const approved = await manager.prepare(request)
  run.mockResolvedValue({
    stdout: 'ok',
    stderr: '',
    exitCode: 0,
    signal: null,
    truncated: false,
  })
  const approve = () => manager.execute('one', request, approved)
  const [first, second] = await Promise.all([approve(), approve()])
  expect(first.status).toBe(Status.Success)
  expect(second).toEqual(first)
  expect(await approve()).toEqual(first)
  expect(run).toHaveBeenCalledTimes(1)
})

it('does not run a queued command after cancellation', async () => {
  const { manager, cliId } = setup()
  const result = manager.execute('read', {
    cliId,
    args: ['read', 'path=note.md'],
  })
  manager.abortToolCall('read')
  expect((await result).status).toBe(Status.Aborted)
  expect(run).not.toHaveBeenCalled()
})

it('refuses an implicit file target or a different vault', async () => {
  const { manager, cliId } = setup()
  const prepare = (...args: string[]) => manager.prepare({ cliId, args })
  expect((await prepare('read', 'path=x')).automatic).toBe(true)
  await expect(prepare('delete')).rejects.toThrow()
  await expect(prepare('read', 'path=x', 'vault=Other')).rejects.toThrow()
})

it('rejects unsafe cmd.exe metacharacters for direct batch arguments', async () => {
  const { manager, connection, cliId } = setup()
  const batchPath = join(directory, 'tool.bat')
  writeFileSync(batchPath, '@echo off\r\n')
  connection.preset = 'custom'
  connection.command = batchPath
  connection.batchArgumentMode = 'direct'

  const unsafeArgs = [
    ' alpha"&echo BOUNDARY_MARKER&rem  ',
    'a"b',
    'a&b',
    'a|b',
    'a<b',
    'a>b',
    '%PATH%',
    'a^b',
    '!VAR!',
    '(a)',
  ]
  for (const arg of unsafeArgs) {
    await expect(manager.prepare({ cliId, args: [arg] })).rejects.toThrow(
      /stdin.*\.exe\/\.com/i,
    )
  }

  const safe = await manager.prepare({
    cliId,
    args: ['hello world', 'trailing\\'],
  })
  expect(safe.args).toEqual(['hello world', 'trailing\\'])

  connection.batchArgumentMode = 'forwarded'
  const forwarded = await manager.prepare({
    cliId,
    args: [' alpha"&echo BOUNDARY_MARKER&rem  '],
  })
  expect(forwarded.args).toEqual([' alpha"&echo BOUNDARY_MARKER&rem  '])
  await expect(
    manager.prepare({ cliId, args: ['line1\nline2'] }),
  ).rejects.toThrow(/line breaks/i)
})

it('uses async fs.promises methods in prepare without calling sync fs APIs', async () => {
  const { manager, connection, cliId } = setup()
  connection.command = 'Obsidian.com'

  const originalExecPath = process.execPath
  Object.defineProperty(process, 'execPath', {
    value: join(directory, 'Obsidian.exe'),
    configurable: true,
  })

  try {
    const statSyncSpy = jest.spyOn(fs, 'statSync')
    const existsSyncSpy = jest.spyOn(fs, 'existsSync')
    const realpathSyncSpy = jest.spyOn(fs, 'realpathSync')
    const statSpy = jest.spyOn(fs.promises, 'stat')
    const accessSpy = jest.spyOn(fs.promises, 'access')
    const realpathSpy = jest.spyOn(fs.promises, 'realpath')

    const execution = await manager.prepare({ cliId, args: ['version'] })

    expect(execution.command).toBe(
      await fs.promises.realpath(join(directory, 'Obsidian.com')),
    )
    expect(statSpy).toHaveBeenCalledTimes(1)
    expect(accessSpy).toHaveBeenCalledWith(join(directory, 'Obsidian.com'))
    expect(realpathSpy).toHaveBeenCalledWith(join(directory, 'Obsidian.com'))
    expect(statSyncSpy).not.toHaveBeenCalled()
    expect(existsSyncSpy).not.toHaveBeenCalled()
    expect(realpathSyncSpy).not.toHaveBeenCalled()
  } finally {
    Object.defineProperty(process, 'execPath', {
      value: originalExecPath,
      configurable: true,
    })
  }
})

it('falls back to PATH lookup when bundled Obsidian.com is missing', async () => {
  const { manager, connection, cliId } = setup()
  connection.command = 'Obsidian.com'

  const emptyDir = mkdtempSync(join(tmpdir(), 'cli-empty-'))
  const originalExecPath = process.execPath
  Object.defineProperty(process, 'execPath', {
    value: join(emptyDir, 'Obsidian.exe'),
    configurable: true,
  })
  const originalPath = process.env.PATH
  // On Linux, `which` requires the executable bit to find a file on PATH.
  fs.chmodSync(join(directory, 'Obsidian.com'), 0o755)
  process.env.PATH = `${directory}:${originalPath ?? ''}`

  try {
    const accessSpy = jest.spyOn(fs.promises, 'access')
    const execution = await manager.prepare({ cliId, args: ['version'] })
    expect(accessSpy).toHaveBeenCalledWith(join(emptyDir, 'Obsidian.com'))
    expect(execution.command).toBe(
      await fs.promises.realpath(join(directory, 'Obsidian.com')),
    )
  } finally {
    process.env.PATH = originalPath
    Object.defineProperty(process, 'execPath', {
      value: originalExecPath,
      configurable: true,
    })
    rmSync(emptyDir, { recursive: true, force: true })
  }
})

it('rejects missing cwd, non-directory cwd, and broken executable symlinks', async () => {
  const { manager, connection, cliId } = setup()
  connection.preset = 'custom'

  connection.cwd = join(directory, 'does-not-exist')
  await expect(manager.prepare({ cliId, args: ['--help'] })).rejects.toThrow(
    /ENOENT/,
  )

  const filePath = join(directory, 'not-a-dir.txt')
  writeFileSync(filePath, 'content')
  connection.cwd = filePath
  await expect(manager.prepare({ cliId, args: ['--help'] })).rejects.toThrow(
    'Working folder must be an existing absolute directory.',
  )

  connection.cwd = directory
  const brokenLink = join(directory, 'broken.exe')
  symlinkSync(join(directory, 'missing-target.exe'), brokenLink)
  connection.command = brokenLink
  await expect(manager.prepare({ cliId, args: ['--help'] })).rejects.toThrow(
    /ENOENT/,
  )
})

it('rejects stale approved execution when executable symlink target drifts', async () => {
  const { manager, connection, cliId } = setup()
  const targetA = join(directory, 'tool-a.exe')
  const targetB = join(directory, 'tool-b.exe')
  const linkPath = join(directory, 'tool.exe')
  writeFileSync(targetA, '')
  writeFileSync(targetB, '')
  symlinkSync(targetA, linkPath)

  connection.preset = 'custom'
  connection.command = linkPath

  const request = { cliId, args: ['--version'] }
  const approved = await manager.prepare(request)

  unlinkSync(linkPath)
  symlinkSync(targetB, linkPath)

  const response = await manager.execute('symlink-drift', request, approved)
  expect(response.status).toBe(Status.PendingApproval)
  expect(run).not.toHaveBeenCalled()
})

it('allows testing runs without pre-approval while preserving non-testing approval gate', async () => {
  const { manager, connection, cliId } = setup()
  const toolPath = join(directory, 'custom.exe')
  writeFileSync(toolPath, '')
  connection.preset = 'custom'
  connection.command = toolPath
  connection.enabled = false

  const request = { cliId, args: ['--help'] }
  run.mockResolvedValue({
    stdout: 'usage',
    stderr: '',
    exitCode: 0,
    signal: null,
    truncated: false,
  })

  const testResult = await manager.execute(
    'test-run',
    request,
    undefined,
    undefined,
    true,
  )
  expect(testResult.status).toBe(Status.Success)
  expect(run).toHaveBeenCalledTimes(1)

  connection.enabled = true
  const nonTestResult = await manager.execute('non-test-run', request)
  expect(nonTestResult.status).toBe(Status.PendingApproval)
  expect(run).toHaveBeenCalledTimes(1)
})

describe('Google Workspace preset', () => {
  const oauthClient = {
    clientId: 'workspace-client.apps.googleusercontent.com',
    clientSecret: 'super-secret-oauth-client',
    authUri: 'https://accounts.google.com/o/oauth2/v2/auth',
    tokenUri: 'https://oauth2.googleapis.com/token',
  }

  function workspace(withClient = true) {
    const settings = smartComposerSettingsSchema.parse({})
    const connection = settings.cli.connections.find(
      (c) => c.preset === 'gwscli',
    )
    if (!connection) throw new Error('Missing Workspace preset')
    if (withClient) {
      connection.gwscliOAuthClient = { ...oauthClient }
    }
    const app = {
      vault: { adapter: new FileSystemAdapter() },
    } as unknown as App
    const gwscliAuth = new GwscliAuthManager()
    const cli = new CliManager(app, () => settings, gwscliAuth)
    const tools = new ToolManager(cli, async () => {
      throw new Error('MCP unavailable')
    })
    const exe = join(directory, 'gwscli.exe')
    writeFileSync(exe, '', { mode: 0o755 })
    run.mockResolvedValue({
      stdout: 'ok',
      stderr: '',
      exitCode: 0,
      signal: null,
      truncated: false,
    })
    return { cli, tools, connection, exe, cliId: connection.id, gwscliAuth }
  }

  it('discovers the native binary, requires session auth, injects GWSCLI_OAUTH_TOKEN, and sanitizes secrets', async () => {
    const { cli, tools, connection, exe, cliId, gwscliAuth } = workspace()
    expect(cli.listAvailableTools()).toEqual([])
    expect(connection.command).toBe('gwscli.exe')
    const originalPath = process.env.PATH
    process.env.PATH = directory
    try {
      const request = { cliId, args: ['version'] }
      await expect(cli.prepare(request)).rejects.toThrow(/disabled/)
      expect(
        (await cli.execute('test', request, undefined, undefined, true)).status,
      ).toBe(Status.Success)
      expect(run).toHaveBeenCalledWith(
        expect.objectContaining({
          command: await fs.promises.realpath(exe),
          args: ['version'],
        }),
        expect.any(AbortSignal),
        { GWSCLI_OAUTH_TOKEN: undefined },
      )
      run.mockClear()
      connection.enabled = true
      expect((await tools.listAvailableTools())[0].description).toContain(
        'gwscli',
      )

      // Unauthenticated non-offline calls fail before spawning gwscli.exe.
      const unauthRead = await tools.callTool({
        name: CLI_TOOL_NAME,
        id: 'chat-unauth-read',
        args: JSON.stringify({
          cliId,
          args: ['calendar', 'list_events', '--maxResults=5'],
        }),
      })
      expect(unauthRead.status).toBe(Status.Error)
      if (unauthRead.status === Status.Error) {
        expect(unauthRead.error).toMatch(/Settings -> .*CLI/i)
        expect(unauthRead.error).toMatch(/Connect & Test/i)
      }
      expect(run).not.toHaveBeenCalled()

      // Offline --help does not require a session token and unsets any inherited token.
      const helpArgs = JSON.stringify({
        cliId,
        args: ['calendar', 'list_events', '--help'],
      })
      const helpCall = { name: CLI_TOOL_NAME, id: 'chat-help', args: helpArgs }
      expect(
        (
          await cli.prepare({
            cliId,
            args: ['calendar', 'list_events', '--help'],
          })
        ).automatic,
      ).toBe(true)
      const tokenSpy = jest
        .spyOn(gwscliAuth, 'getValidAccessToken')
        .mockResolvedValue('session-access-token')
      expect((await tools.callTool(helpCall)).status).toBe(Status.Success)

      const readArgs = JSON.stringify({
        cliId,
        args: ['calendar', 'list_events', '--maxResults=5'],
      })
      const readCall = { name: CLI_TOOL_NAME, id: 'chat-read', args: readArgs }
      const readPrep = await cli.prepare({
        cliId,
        args: ['calendar', 'list_events', '--maxResults=5'],
      })
      expect(readPrep.automatic).toBe(true)
      expect(readPrep.configuration).not.toContain(oauthClient.clientSecret)
      expect(readPrep.configuration).not.toContain('session-access-token')
      expect((await tools.callTool(readCall)).status).toBe(Status.Success)
      expect(tokenSpy).toHaveBeenCalledWith(connection)
      expect(run).toHaveBeenCalledTimes(2)
      expect(run.mock.calls[1][0].args).toEqual([
        'calendar',
        'list_events',
        '--maxResults=5',
      ])
      expect(run.mock.calls[1][0].stdin).toBeUndefined()
      expect(run.mock.calls[1][2]).toEqual({
        GWSCLI_OAUTH_TOKEN: 'session-access-token',
      })

      run.mockClear()
      const downloadArgs = JSON.stringify({
        cliId,
        args: [
          'drive',
          'download_file_content',
          '--fileId=abc',
          '--destinationPath=./file.pdf',
        ],
      })
      const downloadCall = {
        name: CLI_TOOL_NAME,
        id: 'chat-download',
        args: downloadArgs,
      }
      expect((await tools.callTool(downloadCall)).status).toBe(
        Status.PendingApproval,
      )
      expect(run).not.toHaveBeenCalled()

      const args = JSON.stringify({
        cliId,
        args: ['calendar', 'create_event', '--summary=Standup'],
      })
      const call = { name: CLI_TOOL_NAME, id: 'chat-write', args }
      const preview = await tools.prepareCall(
        { ...call, arguments: args },
        'conversation',
      )
      expect(preview.status).toBe(Status.PendingApproval)
      if (preview.status !== Status.PendingApproval || !preview.execution)
        throw new Error('Missing approval')
      expect(preview.execution.configuration).not.toContain(
        oauthClient.clientSecret,
      )
      expect((await tools.callTool(call)).status).toBe(Status.PendingApproval)
      connection.timeoutSeconds++
      const stale = await tools.callTool({
        ...call,
        approved: preview.execution,
      })
      expect(stale.status).toBe(Status.PendingApproval)
      if (stale.status !== Status.PendingApproval)
        throw new Error('Missing updated approval')
      expect(run).not.toHaveBeenCalled()
      expect(
        (await tools.callTool({ ...call, approved: stale.execution })).status,
      ).toBe(Status.Success)
      expect(run).toHaveBeenCalledTimes(1)
      expect(run.mock.calls[0][0].args).toEqual([
        'calendar',
        'create_event',
        '--summary=Standup',
      ])
      expect(run.mock.calls[0][0].stdin).toBeUndefined()
      expect(run.mock.calls[0][2]).toEqual({
        GWSCLI_OAUTH_TOKEN: 'session-access-token',
      })
    } finally {
      process.env.PATH = originalPath
    }
  })

  it('connects and smoke-tests via testGwscliConnection with scope discovery and fallback', async () => {
    const { cli, connection, cliId, gwscliAuth } = workspace()
    connection.gwscliWriteServices = ['drive']
    const originalPath = process.env.PATH
    process.env.PATH = directory
    try {
      const granted = [
        'https://www.googleapis.com/auth/calendar.calendarlist.readonly',
        'https://www.googleapis.com/auth/drive.file',
      ]
      const signInSpy = jest
        .spyOn(gwscliAuth, 'signInInteractive')
        .mockResolvedValue({
          accessToken: 'smoke-token',
          refreshToken: 'smoke-refresh',
          expiresAt: Date.now() + 3600_000,
          grantedScopes: granted,
          clientId: oauthClient.clientId,
          clientSecret: oauthClient.clientSecret,
          tokenUri: oauthClient.tokenUri,
          writeServicesKey: 'drive',
        })
      const disconnectSpy = jest.spyOn(gwscliAuth, 'disconnect')

      run
        .mockResolvedValueOnce({
          stdout: 'gwscli 1.0.30',
          stderr: '',
          exitCode: 0,
          signal: null,
          truncated: false,
        })
        .mockResolvedValueOnce({
          stdout:
            'https://www.googleapis.com/auth/calendar.calendarlist.readonly',
          stderr: '',
          exitCode: 0,
          signal: null,
          truncated: false,
        })
        .mockResolvedValueOnce({
          stdout: 'https://www.googleapis.com/auth/drive.file',
          stderr: '',
          exitCode: 0,
          signal: null,
          truncated: false,
        })
        .mockResolvedValueOnce({
          stdout: '{"calendars":[]}',
          stderr: 'Using access token from GWSCLI_OAUTH_TOKEN',
          exitCode: 0,
          signal: null,
          truncated: false,
        })

      const result = await cli.testGwscliConnection(cliId)
      expect(result).toEqual({
        version: 'gwscli 1.0.30',
        testCommand: ['calendar', 'list_calendars'],
        grantedScopes: granted,
      })
      expect(signInSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          activate: false,
          scopes: [
            'https://www.googleapis.com/auth/calendar.calendarlist.readonly',
            'https://www.googleapis.com/auth/drive.file',
          ],
        }),
      )
      expect(gwscliAuth.isConnected(connection)).toBe(true)
      expect(run.mock.calls[3][0].args).toEqual(['calendar', 'list_calendars'])
      expect(run.mock.calls[3][2]).toEqual({
        GWSCLI_OAUTH_TOKEN: 'smoke-token',
      })
      expect(disconnectSpy).not.toHaveBeenCalled()

      // Fallback scopes when discovery fails, and disconnect when stderr omits GWSCLI_OAUTH_TOKEN.
      await gwscliAuth.disconnect(cliId)
      disconnectSpy.mockClear()
      run.mockReset()
      signInSpy.mockClear()
      run
        .mockResolvedValueOnce({
          stdout: 'gwscli 1.0.10',
          stderr: '',
          exitCode: 0,
          signal: null,
          truncated: false,
        })
        .mockResolvedValueOnce({
          stdout: '',
          stderr: 'unknown flag',
          exitCode: 1,
          signal: null,
          truncated: false,
        })
        .mockResolvedValueOnce({
          stdout: '{"calendars":[]}',
          stderr: '',
          exitCode: 0,
          signal: null,
          truncated: false,
        })

      await expect(cli.testGwscliConnection(cliId)).rejects.toThrow(
        /did not acknowledge GWSCLI_OAUTH_TOKEN/,
      )
      expect(signInSpy.mock.calls[0][0].scopes).toContain(
        'https://www.googleapis.com/auth/drive.file',
      )
      expect(disconnectSpy).toHaveBeenCalledWith(cliId)
      expect(gwscliAuth.isConnected(connection)).toBe(false)

      // Smoke test failure disconnects the session and includes agent/API guidance on 403.
      run.mockReset()
      disconnectSpy.mockClear()
      run
        .mockResolvedValueOnce({
          stdout: 'gwscli 1.0.30',
          stderr: '',
          exitCode: 0,
          signal: null,
          truncated: false,
        })
        .mockResolvedValueOnce({
          stdout:
            'https://www.googleapis.com/auth/calendar.calendarlist.readonly',
          stderr: '',
          exitCode: 0,
          signal: null,
          truncated: false,
        })
        .mockResolvedValueOnce({
          stdout: 'https://www.googleapis.com/auth/drive.file',
          stderr: '',
          exitCode: 0,
          signal: null,
          truncated: false,
        })
        .mockResolvedValueOnce({
          stdout: '',
          stderr: '403 invalid_token',
          exitCode: 1,
          signal: null,
          truncated: false,
        })

      await expect(cli.testGwscliConnection(cliId)).rejects.toThrow(
        /Use this client for an AI-powered agent/,
      )
      expect(disconnectSpy).toHaveBeenCalledWith(cliId)
      expect(gwscliAuth.isConnected(connection)).toBe(false)
    } finally {
      process.env.PATH = originalPath
    }
  })

  it('does not activate a session when smoke test is aborted or disconnected mid-flight', async () => {
    const { cli, connection, cliId, gwscliAuth } = workspace()
    const originalPath = process.env.PATH
    process.env.PATH = directory
    try {
      const granted = [
        'https://www.googleapis.com/auth/calendar.calendarlist.readonly',
      ]
      const pendingSession = {
        accessToken: 'smoke-token',
        refreshToken: 'smoke-refresh',
        expiresAt: Date.now() + 3600_000,
        grantedScopes: granted,
        clientId: oauthClient.clientId,
        clientSecret: oauthClient.clientSecret,
        tokenUri: oauthClient.tokenUri,
        writeServicesKey: '',
      }
      jest
        .spyOn(gwscliAuth, 'signInInteractive')
        .mockResolvedValue(pendingSession)

      // 1. Abort during smoke test leaves session disconnected.
      const controller = new AbortController()
      run
        .mockResolvedValueOnce({
          stdout: 'gwscli 1.0.30',
          stderr: '',
          exitCode: 0,
          signal: null,
          truncated: false,
        })
        .mockResolvedValueOnce({
          stdout: granted[0],
          stderr: '',
          exitCode: 0,
          signal: null,
          truncated: false,
        })
        .mockImplementationOnce(async () => {
          controller.abort()
          return {
            stdout: '',
            stderr: '',
            exitCode: null,
            signal: 'SIGTERM',
            aborted: true,
            truncated: false,
          }
        })

      await expect(
        cli.testGwscliConnection(cliId, controller.signal),
      ).rejects.toBeInstanceOf(GwscliCallbackCancelledError)
      expect(gwscliAuth.isConnected(connection)).toBe(false)

      // 2. Disconnect during smoke test prevents late activation after smoke test succeeds.
      run.mockReset()
      jest.spyOn(gwscliAuth, 'activateSession').mockReturnValueOnce(false)
      run
        .mockResolvedValueOnce({
          stdout: 'gwscli 1.0.30',
          stderr: '',
          exitCode: 0,
          signal: null,
          truncated: false,
        })
        .mockResolvedValueOnce({
          stdout: granted[0],
          stderr: '',
          exitCode: 0,
          signal: null,
          truncated: false,
        })
        .mockResolvedValueOnce({
          stdout: '{"calendars":[]}',
          stderr: 'Using access token from GWSCLI_OAUTH_TOKEN',
          exitCode: 0,
          signal: null,
          truncated: false,
        })

      await expect(cli.testGwscliConnection(cliId)).rejects.toBeInstanceOf(
        GwscliCallbackCancelledError,
      )
      expect(gwscliAuth.isConnected(connection)).toBe(false)
    } finally {
      process.env.PATH = originalPath
    }
  })

  it('aborts CLI execution without spawning gwscli.exe when disconnected during in-flight refresh', async () => {
    const { cli, connection, cliId, gwscliAuth } = workspace()
    connection.enabled = true
    const originalPath = process.env.PATH
    process.env.PATH = directory
    try {
      const obsidian = await import('obsidian')
      const mockRequestUrl = jest.mocked(obsidian.requestUrl)

      // Seed a near-expiry session via real activateSession.
      gwscliAuth.activateSession(cliId, {
        accessToken: 'stale-token',
        refreshToken: 'refresh-1',
        expiresAt: Date.now() - 1_000,
        grantedScopes: [
          'https://www.googleapis.com/auth/calendar.calendarlist.readonly',
        ],
        clientId: oauthClient.clientId,
        clientSecret: oauthClient.clientSecret,
        tokenUri: oauthClient.tokenUri,
        writeServicesKey: '',
      })

      let resolveRefresh!: (value: {
        status: number
        headers: Record<string, string>
        arrayBuffer: ArrayBuffer
        text: string
        json: unknown
      }) => void
      mockRequestUrl.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveRefresh = resolve
          }) as ReturnType<typeof obsidian.requestUrl>,
      )

      const executePromise = cli.execute('call-refresh-disconnect', {
        cliId,
        args: ['calendar', 'list_events'],
      })

      while (mockRequestUrl.mock.calls.length === 0) {
        await new Promise((resolve) => setTimeout(resolve, 5))
      }

      await gwscliAuth.disconnect(cliId)
      resolveRefresh({
        status: 200,
        headers: {},
        arrayBuffer: new ArrayBuffer(0),
        text: JSON.stringify({
          access_token: 'late-refreshed-token',
          expires_in: 3600,
        }),
        json: {
          access_token: 'late-refreshed-token',
          expires_in: 3600,
        },
      })

      const response = await executePromise
      expect(response.status).toBe(Status.Error)
      if (response.status === Status.Error) {
        expect(response.error).toMatch(/not connected/i)
      }
      expect(run).not.toHaveBeenCalled()
      expect(gwscliAuth.isConnected(connection)).toBe(false)
    } finally {
      process.env.PATH = originalPath
    }
  })

  it('delegates cleanup() to gwscliAuth.cleanup()', () => {
    const { cli, gwscliAuth } = workspace()
    const cleanupSpy = jest.spyOn(gwscliAuth, 'cleanup')
    cli.cleanup()
    expect(cleanupSpy).toHaveBeenCalledTimes(1)
  })

  it('rejects substitutions, confirmation input, auth and non-version tests', async () => {
    const { cli, connection, exe, cliId } = workspace()
    connection.enabled = true
    connection.command = join(directory, 'Obsidian.com')
    await expect(cli.prepare({ cliId, args: ['version'] })).rejects.toThrow(
      /gwscli.exe/,
    )
    connection.command = exe
    await expect(
      cli.prepare({ cliId, args: ['auth', 'login'] }),
    ).rejects.toThrow(/authentication/)
    await expect(
      cli.prepare({ cliId, args: ['--oauth_token=dummy', 'commands'] }),
    ).rejects.toThrow(/authentication/)
    await expect(
      cli.prepare({ cliId, args: ['commands'], stdin: 'ALLOW_ONCE' }),
    ).rejects.toThrow(/stdin/)
    await expect(
      cli.prepare({ cliId, args: ['commands'] }, true),
    ).rejects.toThrow(/version/)
    connection.args = ['commands']
    await expect(
      cli.prepare({ cliId, args: ['version'] }, true),
    ).rejects.toThrow(/fixed arguments/)
    expect(run).not.toHaveBeenCalled()
  })

  it('falls back to %USERPROFILE%\\bin\\gwscli.exe using async fs APIs when missing from PATH', async () => {
    const { cli, connection, cliId } = workspace()
    connection.enabled = true
    const homeDir = mkdtempSync(join(tmpdir(), 'gws-home-'))
    const binDir = join(homeDir, 'bin')
    fs.mkdirSync(binDir)
    const fallbackExe = join(binDir, 'gwscli.exe')
    writeFileSync(fallbackExe, '', { mode: 0o755 })

    const originalPath = process.env.PATH
    const originalUserProfile = process.env.USERPROFILE
    process.env.PATH = ''
    process.env.USERPROFILE = homeDir

    try {
      const statSyncSpy = jest.spyOn(fs, 'statSync')
      const existsSyncSpy = jest.spyOn(fs, 'existsSync')
      const realpathSyncSpy = jest.spyOn(fs, 'realpathSync')
      const statSpy = jest.spyOn(fs.promises, 'stat')

      const execution = await cli.prepare({ cliId, args: ['version'] })

      expect(execution.command).toBe(await fs.promises.realpath(fallbackExe))
      expect(statSpy).toHaveBeenCalledWith(fallbackExe)
      expect(statSyncSpy).not.toHaveBeenCalled()
      expect(existsSyncSpy).not.toHaveBeenCalled()
      expect(realpathSyncSpy).not.toHaveBeenCalled()
    } finally {
      process.env.PATH = originalPath
      if (originalUserProfile === undefined) delete process.env.USERPROFILE
      else process.env.USERPROFILE = originalUserProfile
      rmSync(homeDir, { recursive: true, force: true })
    }
  })

  it('reports setup instructions when gwscli.exe is missing from PATH and %USERPROFILE%\\bin', async () => {
    const { cli, connection, cliId } = workspace()
    connection.enabled = true
    const emptyDir = mkdtempSync(join(tmpdir(), 'gws-empty-'))

    const originalPath = process.env.PATH
    const originalUserProfile = process.env.USERPROFILE
    process.env.PATH = ''
    process.env.USERPROFILE = emptyDir

    try {
      await expect(cli.prepare({ cliId, args: ['version'] })).rejects.toThrow(
        /Open Edit for setup instructions/,
      )
    } finally {
      process.env.PATH = originalPath
      if (originalUserProfile === undefined) delete process.env.USERPROFILE
      else process.env.USERPROFILE = originalUserProfile
      rmSync(emptyDir, { recursive: true, force: true })
    }
  })

  it('prefers an explicit absolute path over PATH and %USERPROFILE%\\bin', async () => {
    const { cli, connection, exe, cliId } = workspace()
    connection.enabled = true
    const pathDir = mkdtempSync(join(tmpdir(), 'gws-path-'))
    const homeDir = mkdtempSync(join(tmpdir(), 'gws-home-'))
    const binDir = join(homeDir, 'bin')
    fs.mkdirSync(binDir)
    writeFileSync(join(pathDir, 'gwscli.exe'), '', { mode: 0o755 })
    writeFileSync(join(binDir, 'gwscli.exe'), '', { mode: 0o755 })
    connection.command = exe

    const originalPath = process.env.PATH
    const originalUserProfile = process.env.USERPROFILE
    process.env.PATH = pathDir
    process.env.USERPROFILE = homeDir

    try {
      const execution = await cli.prepare({ cliId, args: ['version'] })
      expect(execution.command).toBe(await fs.promises.realpath(exe))
    } finally {
      process.env.PATH = originalPath
      if (originalUserProfile === undefined) delete process.env.USERPROFILE
      else process.env.USERPROFILE = originalUserProfile
      rmSync(pathDir, { recursive: true, force: true })
      rmSync(homeDir, { recursive: true, force: true })
    }
  })
})
