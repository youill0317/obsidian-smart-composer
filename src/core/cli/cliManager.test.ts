import { mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

import { App, FileSystemAdapter } from 'obsidian'

import { smartComposerSettingsSchema } from '../../settings/schema/setting.types'
import { ToolCallResponseStatus as Status } from '../../types/tool-call.types'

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

const run = jest.mocked(runCli)
let directory: string

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'cli-approval-'))
  writeFileSync(join(directory, 'Obsidian.com'), '')
  run.mockReset()
})

afterEach(() => rmSync(directory, { recursive: true, force: true }))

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

it('scopes session allowlists to a single conversation and cliId', async () => {
  const { manager, cliId } = setup()
  const request = { cliId, args: ['append', 'path=note.md', 'content=text'] }

  expect((await manager.prepare(request, false, 'conv-1')).automatic).toBe(
    false,
  )

  manager.allowForConversation(cliId, 'conv-1')

  expect((await manager.prepare(request, false, 'conv-1')).automatic).toBe(true)
  expect((await manager.prepare(request, false, 'conv-2')).automatic).toBe(
    false,
  )
  expect((await manager.prepare(request)).automatic).toBe(false)

  // Previously approved execution (with automatic: false) still executes cleanly
  const approvedBeforeAllow = {
    ...(await manager.prepare(request, false, 'conv-2')),
    automatic: false,
  }
  run.mockResolvedValue({
    stdout: 'ok',
    stderr: '',
    exitCode: 0,
    signal: null,
    truncated: false,
  })
  const result = await manager.execute(
    'session-allow-1',
    request,
    approvedBeforeAllow,
    undefined,
    false,
    'conv-1',
  )
  expect(result.status).toBe(Status.Success)
  expect(run).toHaveBeenCalledTimes(1)
})
