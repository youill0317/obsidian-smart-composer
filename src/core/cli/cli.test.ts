import * as childProcess from 'child_process'
import { EventEmitter } from 'events'

import { CliExecution } from '../../types/cli.types'

import { isObsidianReadOnly } from './obsidian-policy'
import { runCli } from './runner'

const execution = (code: string): CliExecution => ({
  cliId: 'node',
  name: 'Node',
  command: process.execPath,
  args: ['-e', code],
  cwd: process.cwd(),
  timeoutSeconds: 5,
  automatic: false,
  configuration: '',
})

function createMockChild() {
  const child = new EventEmitter() as unknown as childProcess.ChildProcess
  child.stdout =
    new EventEmitter() as unknown as childProcess.ChildProcess['stdout']
  child.stderr =
    new EventEmitter() as unknown as childProcess.ChildProcess['stderr']
  const stdin = new EventEmitter() as EventEmitter & { end: jest.Mock }
  stdin.end = jest.fn(() => {
    process.nextTick(() => child.emit('close', 0, null))
  })
  child.stdin = stdin as unknown as childProcess.ChildProcess['stdin']
  return child
}

async function withWin32Platform<T>(fn: () => Promise<T>): Promise<T> {
  const originalDescriptor = Object.getOwnPropertyDescriptor(
    process,
    'platform',
  )
  Object.defineProperty(process, 'platform', {
    value: 'win32',
    configurable: true,
  })
  try {
    return await fn()
  } finally {
    if (originalDescriptor) {
      Object.defineProperty(process, 'platform', originalDescriptor)
    }
  }
}

it('requires approval for writes and for extra input on a read', () => {
  const read = ['read', 'path=note.md']
  expect(isObsidianReadOnly(read)).toBe(true)
  expect(isObsidianReadOnly([...read, 'overwrite'])).toBe(false)
  expect(isObsidianReadOnly(read, 'input')).toBe(false)
  expect(isObsidianReadOnly(['delete', 'path=note.md'])).toBe(false)
})

it('round-trips stdin and arguments without shell interpolation', async () => {
  const data = '한글\nline two'
  const args = [
    'space value',
    'a"b',
    '& echo unwanted',
    '|',
    '%PATH%',
    '!x!',
    '^',
    'trailing\\',
  ]
  const input = execution(
    'let s="";process.stdin.setEncoding("utf8");process.stdin.on("data",c=>s+=c);process.stdin.on("end",()=>console.log(JSON.stringify([s,process.argv.slice(1)])))',
  )
  const result = await runCli(
    { ...input, stdin: data, args: [...input.args, ...args] },
    new AbortController().signal,
  )
  expect(result.exitCode).toBe(0)
  expect(JSON.parse(result.stdout)).toEqual([data, args])
})

it('rejects unsafe direct Windows batch arguments and escapes safe/forwarded args', async () => {
  const spawnSpy = jest
    .spyOn(childProcess, 'spawn')
    .mockImplementation(() => createMockChild())
  try {
    await withWin32Platform(async () => {
      const baseBatch: CliExecution = {
        cliId: 'batch',
        name: 'Batch',
        command: 'C:\\tools\\script.bat',
        args: [],
        cwd: process.cwd(),
        timeoutSeconds: 5,
        batchArgumentMode: 'direct',
        automatic: false,
        configuration: '',
      }

      for (const unsafeArg of [
        ' alpha"&echo BOUNDARY_MARKER&rem  ',
        'a"b',
        'a&b',
        'a|b',
        '%PATH%',
        'a^b',
      ]) {
        const rejected = await runCli(
          { ...baseBatch, args: [unsafeArg] },
          new AbortController().signal,
        )
        expect(rejected.error).toMatch(/stdin.*\.exe\/\.com/i)
        expect(rejected.exitCode).toBeNull()
      }
      expect(spawnSpy).not.toHaveBeenCalled()

      const safeDirect = await runCli(
        { ...baseBatch, args: ['hello world', 'trailing\\'] },
        new AbortController().signal,
      )
      expect(safeDirect.error).toBeUndefined()
      expect(safeDirect.exitCode).toBe(0)
      expect(spawnSpy).toHaveBeenCalledTimes(1)
      const directCmdArgs = spawnSpy.mock.calls[0][1] as string[]
      expect(directCmdArgs[4]).toBe(
        '"C:\\tools\\script.bat ^"hello^ world^" ^"trailing\\\\^""',
      )

      const forwarded = await runCli(
        {
          ...baseBatch,
          batchArgumentMode: 'forwarded',
          args: [' alpha"&echo BOUNDARY_MARKER&rem  '],
        },
        new AbortController().signal,
      )
      expect(forwarded.error).toBeUndefined()
      expect(forwarded.exitCode).toBe(0)
      expect(spawnSpy).toHaveBeenCalledTimes(2)
      const forwardedCmdArgs = spawnSpy.mock.calls[1][1] as string[]
      expect(forwardedCmdArgs[4]).toContain(
        '^^^"^^^ alpha\\^^^"^^^&echo^^^ BOUNDARY_MARKER^^^&rem^^^ ^^^ ^^^"',
      )
    })
  } finally {
    spawnSpy.mockRestore()
  }
})

it('injects and unsets extraEnv variables for the child without mutating process.env', async () => {
  const previousKeep = process.env.SC_TEST_KEEP
  const previousUnset = process.env.SC_TEST_UNSET
  process.env.SC_TEST_KEEP = 'parent-keep'
  process.env.SC_TEST_UNSET = 'parent-unset'
  try {
    const input = execution(
      'console.log(JSON.stringify({ token: process.env.GWSCLI_OAUTH_TOKEN ?? null, keep: process.env.SC_TEST_KEEP ?? null, unset: Object.prototype.hasOwnProperty.call(process.env, "SC_TEST_UNSET") }))',
    )
    const result = await runCli(input, new AbortController().signal, {
      GWSCLI_OAUTH_TOKEN: 'ephemeral-session-token',
      SC_TEST_UNSET: undefined,
    })
    expect(result.exitCode).toBe(0)
    expect(JSON.parse(result.stdout)).toEqual({
      token: 'ephemeral-session-token',
      keep: 'parent-keep',
      unset: false,
    })
    expect(process.env.GWSCLI_OAUTH_TOKEN).toBeUndefined()
    expect(process.env.SC_TEST_UNSET).toBe('parent-unset')
  } finally {
    if (previousKeep === undefined) delete process.env.SC_TEST_KEEP
    else process.env.SC_TEST_KEEP = previousKeep
    if (previousUnset === undefined) delete process.env.SC_TEST_UNSET
    else process.env.SC_TEST_UNSET = previousUnset
  }
})
