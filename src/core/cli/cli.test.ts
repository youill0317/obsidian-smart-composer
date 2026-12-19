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
