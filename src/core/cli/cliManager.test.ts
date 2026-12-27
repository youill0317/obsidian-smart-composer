import * as fs from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

import { App, FileSystemAdapter } from 'obsidian'

import { smartComposerSettingsSchema } from '../../settings/schema/setting.types'
import { CLI_TOOL_NAME } from '../../types/cli.types'
import { ToolCallResponseStatus as Status } from '../../types/tool-call.types'
import { ToolManager } from '../tools/toolManager'

import { CliManager } from './cliManager'
import { runCli } from './runner'

jest.mock('obsidian', () => ({
  Platform: { isDesktop: true, isWin: true },
  FileSystemAdapter: class {
    getBasePath() {
      return process.cwd()
    }
  },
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

it('caps timeoutSeconds to 15s for testing runs while preserving full timeout for chat runs', async () => {
  const { manager, connection, cliId } = setup()
  connection.timeoutSeconds = 120

  const testExecution = await manager.prepare(
    { cliId, args: ['version'] },
    true,
  )
  expect(testExecution.timeoutSeconds).toBe(15)

  const chatExecution = await manager.prepare({ cliId, args: ['version'] })
  expect(chatExecution.timeoutSeconds).toBe(120)

  connection.timeoutSeconds = 10
  const shortTestExecution = await manager.prepare(
    { cliId, args: ['version'] },
    true,
  )
  expect(shortTestExecution.timeoutSeconds).toBe(10)
})

it('isolates testing runs from the shared chat queue and skips executed/recent deduplication', async () => {
  const { manager, cliId } = setup()
  let releaseHangingTest!: () => void
  const hangingTestDone = new Promise<void>((resolve) => {
    releaseHangingTest = resolve
  })

  run.mockImplementation(async (execution) => {
    if (execution.args[0] === 'version') {
      await hangingTestDone
      return {
        stdout: '1.0.0',
        stderr: '',
        exitCode: 0,
        signal: null,
        truncated: false,
      }
    }
    return {
      stdout: 'note contents',
      stderr: '',
      exitCode: 0,
      signal: null,
      truncated: false,
    }
  })

  const testPromise = manager.execute(
    'test-hang',
    { cliId, args: ['version'] },
    undefined,
    undefined,
    true,
  )
  const chatResponse = await manager.execute('chat-read', {
    cliId,
    args: ['read', 'path=note.md'],
  })
  expect(chatResponse.status).toBe(Status.Success)

  releaseHangingTest()
  expect((await testPromise).status).toBe(Status.Success)

  // Reusing a completed testing ID runs again instead of returning a cached chat result.
  const secondTest = await manager.execute(
    'test-hang',
    { cliId, args: ['version'] },
    undefined,
    undefined,
    true,
  )
  expect(secondTest.status).toBe(Status.Success)
  expect(run).toHaveBeenCalledTimes(3)
})

it('keeps custom CLI tests serialized on the chat queue while still capping timeout and allowing cancellation', async () => {
  const { manager, connection, cliId } = setup()
  const toolPath = join(directory, 'custom.exe')
  writeFileSync(toolPath, '')
  connection.preset = 'custom'
  connection.command = toolPath
  connection.args = ['--profile', 'work']
  connection.timeoutSeconds = 90
  connection.enabled = true

  const customTestExecution = await manager.prepare(
    { cliId, args: ['--help'] },
    true,
  )
  expect(customTestExecution.timeoutSeconds).toBe(15)

  const chatRequest = { cliId, args: ['sync'] }
  const approvedChat = await manager.prepare(chatRequest)
  expect(approvedChat.timeoutSeconds).toBe(90)

  let releaseChat!: () => void
  let notifyChatStarted!: () => void
  const chatStarted = new Promise<void>((resolve) => {
    notifyChatStarted = resolve
  })
  const chatDone = new Promise<void>((resolve) => {
    releaseChat = resolve
  })

  const events: string[] = []
  run.mockImplementation(async (execution, signal) => {
    const label = execution.args.includes('--help') ? 'test' : 'chat'
    events.push(`start:${label}`)
    if (label === 'chat' && events.length === 1) {
      notifyChatStarted()
      await chatDone
    } else if (label === 'test' && events.includes('end:chat')) {
      return new Promise((resolve) => {
        const onAbort = () =>
          resolve({
            stdout: '',
            stderr: '',
            exitCode: null,
            signal: null,
            truncated: false,
            aborted: true,
          })
        if (signal.aborted) {
          onAbort()
          return
        }
        signal.addEventListener('abort', onAbort, { once: true })
      })
    }
    events.push(`end:${label}`)
    return {
      stdout: 'ok',
      stderr: '',
      exitCode: 0,
      signal: null,
      truncated: false,
    }
  })

  // 1. A custom test queued while a chat command is running must not run concurrently.
  const chatPromise = manager.execute(
    'custom-chat-1',
    chatRequest,
    approvedChat,
  )
  await chatStarted
  const testPromise = manager.execute(
    'custom-test-1',
    { cliId, args: ['--help'] },
    undefined,
    undefined,
    true,
  )
  await Promise.resolve()
  await Promise.resolve()
  expect(events).toEqual(['start:chat'])

  releaseChat()
  expect((await chatPromise).status).toBe(Status.Success)

  // Wait until the queued custom test starts.
  await new Promise((resolve) => setTimeout(resolve, 0))
  expect(events).toEqual(['start:chat', 'end:chat', 'start:test'])

  // 2. A chat command queued behind a running custom test waits until the test is cancelled.
  const secondChatPromise = manager.execute(
    'custom-chat-2',
    chatRequest,
    approvedChat,
  )
  await Promise.resolve()
  await Promise.resolve()
  expect(events).toEqual(['start:chat', 'end:chat', 'start:test'])

  expect(manager.abortToolCall('custom-test-1')).toBe(true)
  expect((await testPromise).status).toBe(Status.Aborted)
  expect((await secondChatPromise).status).toBe(Status.Success)
  expect(events).toEqual([
    'start:chat',
    'end:chat',
    'start:test',
    'start:chat',
    'end:chat',
  ])
})

it('cancels running testing calls via AbortSignal and abortToolCall', async () => {
  const { manager, cliId } = setup()
  let onRunStarted: ((signal: AbortSignal) => void) | undefined

  run.mockImplementation(
    (_execution, signal) =>
      new Promise((resolve) => {
        onRunStarted?.(signal)
        const onAbort = () =>
          resolve({
            stdout: '',
            stderr: '',
            exitCode: null,
            signal: null,
            truncated: false,
            aborted: true,
          })
        if (signal.aborted) {
          onAbort()
          return
        }
        signal.addEventListener('abort', onAbort, { once: true })
      }),
  )

  const firstStarted = new Promise<AbortSignal>((resolve) => {
    onRunStarted = resolve
  })
  const controller = new AbortController()
  const signalTest = manager.execute(
    'test-signal',
    { cliId, args: ['version'] },
    undefined,
    controller.signal,
    true,
  )
  const firstSignal = await firstStarted
  controller.abort()
  expect((await signalTest).status).toBe(Status.Aborted)
  expect(firstSignal.aborted).toBe(true)

  const secondStarted = new Promise<AbortSignal>((resolve) => {
    onRunStarted = resolve
  })
  const idTest = manager.execute(
    'test-abort-id',
    { cliId, args: ['version'] },
    undefined,
    undefined,
    true,
  )
  const secondSignal = await secondStarted
  expect(manager.abortToolCall('test-abort-id')).toBe(true)
  expect((await idTest).status).toBe(Status.Aborted)
  expect(secondSignal.aborted).toBe(true)
})

describe('Google Workspace preset', () => {
  function workspace() {
    const settings = smartComposerSettingsSchema.parse({})
    const connection = settings.cli.connections.find(
      (c) => c.preset === 'gwscli',
    )
    if (!connection) throw new Error('Missing Workspace preset')
    const app = {
      vault: { adapter: new FileSystemAdapter() },
    } as unknown as App
    const cli = new CliManager(app, () => settings)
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
    return { cli, tools, connection, exe, cliId: connection.id }
  }

  it('discovers the native binary and requires fresh per-call approval through the chat tool', async () => {
    const { cli, tools, connection, exe, cliId } = workspace()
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
      )
      run.mockClear()
      connection.enabled = true
      expect((await tools.listAvailableTools())[0].description).toContain(
        'gwscli',
      )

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
      expect((await tools.callTool(helpCall)).status).toBe(Status.Success)

      const readArgs = JSON.stringify({
        cliId,
        args: ['calendar', 'list_events', '--maxResults=5'],
      })
      const readCall = { name: CLI_TOOL_NAME, id: 'chat-read', args: readArgs }
      expect(
        (
          await cli.prepare({
            cliId,
            args: ['calendar', 'list_events', '--maxResults=5'],
          })
        ).automatic,
      ).toBe(true)
      expect((await tools.callTool(readCall)).status).toBe(Status.Success)
      expect(run).toHaveBeenCalledTimes(2)
      expect(run.mock.calls[1][0].args).toEqual([
        'calendar',
        'list_events',
        '--maxResults=5',
      ])
      expect(run.mock.calls[1][0].stdin).toBeUndefined()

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
    } finally {
      process.env.PATH = originalPath
    }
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
