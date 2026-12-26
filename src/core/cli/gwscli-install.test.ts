import { createHash } from 'crypto'
import { EventEmitter } from 'events'
import { promises as fs } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { Readable } from 'stream'

import { App, FileSystemAdapter } from 'obsidian'

import { smartComposerSettingsSchema } from '../../settings/schema/setting.types'
import { ToolCallResponseStatus as Status } from '../../types/tool-call.types'

import { CliManager } from './cliManager'
import { managedGwscli } from './gwscli-install'
import * as releases from './gwscli-release'

const mockGet = jest.fn()
const mockExec = jest.fn()
jest.mock('https', () => ({
  get: (...args: unknown[]): unknown => mockGet(...args),
}))
jest.mock('child_process', () => ({
  ...jest.requireActual<typeof import('child_process')>('child_process'),
  execFile: (...args: unknown[]): unknown => mockExec(...args),
}))
jest.mock('obsidian', () => ({
  Platform: { isDesktop: true, isWin: true },
  FileSystemAdapter: class {
    getBasePath() {
      return process.cwd()
    }
  },
}))
jest.mock('./runner', () => ({ runCli: jest.fn() }))

it('selects only the official Windows x64 and ARM64 artifacts', () => {
  jest.restoreAllMocks()
  const x = releases.windowsRelease('win32', 'x64')
  const a = releases.windowsRelease('win32', 'arm64')
  expect(x.url).toBe('https://dl.google.com/workspace-cli/windows/gwscli.exe')
  expect(a.url).toBe(
    'https://dl.google.com/workspace-cli/windows_arm64/gwscli.exe',
  )
  expect(x.current).not.toBe(a.current)
  expect(() => releases.windowsRelease('linux', 'x64')).toThrow()
  expect(() => releases.windowsRelease('win32', 'ia32')).toThrow()
})

const hash = (data: string) => createHash('sha256').update(data).digest('hex')
const original = process.env.LOCALAPPDATA
const release = releases.windowsRelease('win32', 'x64')
let root: string
let app: App
let manager: CliManager
let body: string
let status: number
let length: number
let version: string
let marker: string
const settings = smartComposerSettingsSchema.parse({})
const connection =
  settings.cli.connections.find((c) => c.preset === 'gwscli') ??
  (() => {
    throw new Error('Missing preset')
  })()
const request = { cliId: connection.id, args: ['version'] }

beforeEach(async () => {
  root = await fs.mkdtemp(join(tmpdir(), 'gwscli-test-'))
  process.env.LOCALAPPDATA = root
  let record: unknown = null
  app = {
    vault: { adapter: new FileSystemAdapter() },
    loadLocalStorage: () => record,
    saveLocalStorage: (_key: string, value: unknown) => {
      record = value
    },
  } as unknown as App
  manager = new CliManager(app, () => settings)
  connection.enabled = false
  connection.command = 'gwscli.exe'
  body = 'old'
  version = '1'
  status = 200
  length = 3
  marker = ''
  jest.spyOn(releases, 'windowsRelease').mockImplementation(() => ({
    ...release,
    current: hash(version === '1' ? 'old' : 'new'),
    versions: new Map([
      [hash('old'), '1'],
      [hash('new'), '2'],
    ]),
  }))
  mockGet
    .mockReset()
    .mockImplementation(
      (
        url: string,
        options: { signal: AbortSignal },
        cb: (r: Readable) => void,
      ) => {
        expect(url).toBe(release.url)
        expect(options.signal).toBeDefined()
        cb(
          Object.assign(Readable.from([Buffer.from(body)]), {
            statusCode: status,
            headers: { 'content-length': length },
          }),
        )
        return new EventEmitter()
      },
    )
  mockExec
    .mockReset()
    .mockImplementation(
      (
        _file: string,
        _args: string[],
        _options: unknown,
        cb: (e: null, s: string) => void,
      ) => cb(null, 'gwscli version ' + version),
    )
  // Model NTFS streams on non-Windows hosts. All ordinary I/O uses a real temp directory.
  if (process.platform !== 'win32') {
    const read = fs.readFile
    const write = fs.writeFile
    jest.spyOn(fs, 'writeFile').mockImplementation(async (path, data, opts) => {
      if (
        typeof path === 'string' &&
        path.endsWith(':Zone.Identifier') &&
        typeof data === 'string'
      ) {
        marker = data
        return
      }
      return write(path, data, opts)
    })
    jest
      .spyOn(fs, 'readFile')
      .mockImplementation(async (path: string, opts: BufferEncoding) =>
        path.endsWith(':Zone.Identifier') ? marker : read(path, opts),
      )
  }
})
afterEach(async () => {
  jest.restoreAllMocks()
  if (original === undefined) delete process.env.LOCALAPPDATA
  else process.env.LOCALAPPDATA = original
  await fs.rm(root, { recursive: true, force: true })
})

it('installs explicitly, checks version without a shell, and requires fresh approval after updates', async () => {
  expect(await managedGwscli(app)).toBeNull()
  expect(mockGet).not.toHaveBeenCalled()
  await manager.changeWorkspaceCli('install')
  expect(connection.enabled).toBe(false)
  const first = await managedGwscli(app)
  expect(first?.version).toBe('1')
  expect(mockExec).toHaveBeenCalledWith(
    expect.stringContaining('gwscli.exe'),
    ['version'],
    expect.objectContaining({ shell: false, timeout: 10000 }),
    expect.any(Function),
  )
  expect(await fs.readFile(first?.file + ':Zone.Identifier', 'utf8')).toContain(
    'ZoneId=3',
  )
  connection.enabled = true
  const approved = await manager.prepare(request)
  expect(approved.command).toBe(first?.file)
  expect(approved.automatic).toBe(false)
  version = '2'
  body = 'new'
  await manager.changeWorkspaceCli('update')
  expect(connection.enabled).toBe(true)
  expect((await managedGwscli(app))?.version).toBe('2')
  expect((await manager.execute('stale', request, approved)).status).toBe(
    Status.PendingApproval,
  )
  const external = join(root, 'gwscli.exe')
  await fs.writeFile(external, 'external')
  connection.command = external
  expect((await manager.prepare(request)).command).toBe(
    await fs.realpath(external),
  )
  await manager.changeWorkspaceCli('uninstall')
  expect(await managedGwscli(app)).toBeNull()
  expect(await fs.readdir(root)).toEqual(['gwscli.exe'])
  expect(await fs.readFile(external, 'utf8')).toBe('external')
})

it.each([
  [302, 3],
  [200, 40 * 1024 * 1024],
  [200, 3],
])(
  'refuses redirect, oversize or unpinned bytes (%i, %i)',
  async (code, size) => {
    status = code
    length = size
    body = 'bad'
    await expect(manager.changeWorkspaceCli('install')).rejects.toThrow()
    expect(mockExec).not.toHaveBeenCalled()
    expect(await fs.readdir(root)).toEqual([])
  },
)

it('retains the old executable on failed probe or busy replacement and rejects a foreign file', async () => {
  await manager.changeWorkspaceCli('install')
  const old = await managedGwscli(app)
  if (!old) throw new Error('Expected installation')
  version = '2'
  body = 'new'
  mockExec.mockImplementationOnce(
    (
      _file: string,
      _args: string[],
      _options: unknown,
      cb: (e: Error) => void,
    ) => cb(new Error('blocked')),
  )
  await expect(manager.changeWorkspaceCli('update')).rejects.toThrow(
    /version check/,
  )
  jest.spyOn(fs, 'rename').mockRejectedValueOnce(new Error('busy'))
  await expect(manager.changeWorkspaceCli('update')).rejects.toThrow(/busy/)
  expect(await fs.readFile(old.file, 'utf8')).toBe('old')
  expect(await fs.readdir(join(old.file, '..'))).toEqual(['gwscli.exe'])
  await fs.writeFile(old.file, 'foreign')
  await expect(manager.changeWorkspaceCli('uninstall')).rejects.toThrow()
  expect(await fs.readFile(old.file, 'utf8')).toBe('foreign')
})

it('blocks removal while a chat command is pending and serializes competing installs', async () => {
  const one = manager.changeWorkspaceCli('install')
  const two = manager.changeWorkspaceCli('install')
  await one
  await expect(two).rejects.toThrow(/changed/)
  expect(mockGet).toHaveBeenCalledTimes(1)
  connection.enabled = true
  const pending = manager.execute('pending', request)
  await expect(manager.changeWorkspaceCli('uninstall')).rejects.toThrow(
    /in use/,
  )
  expect((await pending).status).toBe(Status.PendingApproval)
})
