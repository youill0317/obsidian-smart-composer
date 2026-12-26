import { App, FileSystemAdapter, Platform } from 'obsidian'

import { windowsRelease } from './gwscli-release'

const KEY = 'smart-composer:gwscli-directory'
const LIMIT = 32 * 1024 * 1024
const EXE = 'gwscli.exe'

// Lazy Node imports keep the mobile bundle loadable.
function host() {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const fs = (require('fs') as typeof import('fs')).promises
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const path = require('path') as typeof import('path')
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const crypto = require('crypto') as typeof import('crypto')
  return { fs, path, crypto }
}

function release() {
  if (!Platform.isDesktop || !Platform.isWin)
    throw new Error('Windows desktop only.')
  return windowsRelease(
    process.platform,
    process.env.PROCESSOR_ARCHITEW6432 === 'ARM64' ? 'arm64' : process.arch,
  )
}

async function download(): Promise<Buffer> {
  // Node HTTPS does not follow redirects, send browser cookies or decompress.
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const https = require('https') as typeof import('https')
  const { url } = release()
  return new Promise((resolve, reject) => {
    const req = https.get(
      url,
      { signal: AbortSignal.timeout(60000) },
      (res) => {
        const chunks: Buffer[] = []
        let length = 0
        res.on('error', reject)
        if (
          res.statusCode !== 200 ||
          Number(res.headers['content-length']) > LIMIT
        ) {
          res.destroy()
          reject(new Error('Google download refused or too large.'))
          return
        }
        res.on('data', (chunk: Buffer) => {
          length += chunk.length
          if (length > LIMIT) {
            res.destroy()
            reject(new Error('Google download exceeded 32 MiB.'))
            return
          }
          chunks.push(chunk)
        })
        res.on('end', () => resolve(Buffer.concat(chunks)))
      },
    )
    req.on('error', reject)
  })
}

async function probe(file: string, version: string) {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const cp = require('child_process') as typeof import('child_process')
  return new Promise<void>((resolve, reject) => {
    cp.execFile(
      file,
      ['version'],
      {
        cwd: host().path.dirname(file),
        shell: false,
        windowsHide: true,
        timeout: 10000,
        maxBuffer: 4096,
      },
      (error, stdout) => {
        if (error || stdout.trim() !== `gwscli version ${version}`)
          reject(new Error('Verified CLI failed its version check.'))
        else resolve()
      },
    )
  })
}

async function location(app: App, id: string) {
  const { fs, path } = host()
  const base = process.env.LOCALAPPDATA
  if (
    !base ||
    !path.isAbsolute(base) ||
    base.startsWith('\\\\') ||
    !/^[a-f0-9]{32}$/.test(id) ||
    !(app.vault.adapter instanceof FileSystemAdapter)
  ) {
    throw new Error('Local application storage unavailable.')
  }
  const root = await fs.realpath(base)
  if (process.platform === 'win32' && !/^[a-z]:\\/i.test(root))
    throw new Error('A local drive is required.')
  const dir = path.join(root, 'SmartComposer-gwscli-' + id)
  const vault = await fs.realpath(app.vault.adapter.getBasePath())
  if (
    dir.toLowerCase() === vault.toLowerCase() ||
    dir.toLowerCase().startsWith((vault + path.sep).toLowerCase()) ||
    path.parse(vault).root === vault
  ) {
    throw new Error('Installation must be outside the vault.')
  }
  return dir
}

function zone(id: string) {
  return `[ZoneTransfer]\r\nZoneId=3\r\nHostUrl=${release().url}\r\n[SmartComposer]\r\nInstallId=${id}\r\n`
}

async function inspect(dir: string, id: string) {
  const { fs, path, crypto } = host()
  const file = path.join(dir, EXE)
  const stat = await fs.lstat(file)
  if (
    !stat.isFile() ||
    stat.nlink !== 1 ||
    stat.size > LIMIT ||
    (await fs.realpath(file)) !== file ||
    (await fs.lstat(dir)).isSymbolicLink()
  ) {
    throw new Error('Unsafe managed file or directory.')
  }
  if ((await fs.readFile(file + ':Zone.Identifier', 'utf8')) !== zone(id))
    throw new Error('Missing managed file marker or Internet zone.')
  const digest = crypto
    .createHash('sha256')
    .update(await fs.readFile(file))
    .digest('hex')
  const version = release().versions.get(digest)
  if (!version)
    throw new Error('Unrecognized managed executable. No changes made.')
  return { file, digest, version }
}

export async function managedGwscli(app: App) {
  const id: unknown = app.loadLocalStorage?.(KEY)
  if (id == null) return null
  if (typeof id !== 'string') throw new Error('Invalid installation record.')
  return inspect(await location(app, id), id)
}

export type InstallAction = 'install' | 'update' | 'uninstall'

// CliManager serializes these operations with all tool executions.
export async function changeGwscli(app: App, action: InstallAction) {
  const artifact = release()
  const { fs, path, crypto } = host()
  if (!app.loadLocalStorage || !app.saveLocalStorage)
    throw new Error('Managed installation requires Obsidian 1.8.7 or later.')
  const existing: unknown = app.loadLocalStorage(KEY)
  if (action === 'install' ? existing != null : typeof existing !== 'string')
    throw new Error('Installation changed. Refresh settings.')
  const id =
    typeof existing === 'string'
      ? existing
      : crypto.randomBytes(16).toString('hex')
  const dir = await location(app, id)
  const file = path.join(dir, EXE)
  if (action === 'install') await fs.mkdir(dir)
  else await inspect(dir, id)
  const lock = path.join(dir, '.busy')
  await fs.mkdir(lock)
  let removeDir = action === 'install'
  try {
    if (action === 'uninstall') {
      await inspect(dir, id)
      await fs.unlink(file)
      removeDir = true
      app.saveLocalStorage(KEY, null)
      return
    }
    const data = await download()
    if (
      crypto.createHash('sha256').update(data).digest('hex') !==
      artifact.current
    ) {
      throw new Error(
        'Google download does not match this plugin version. Use manual installation.',
      )
    }
    const stage = await fs.mkdtemp(path.join(dir, 'stage-'))
    const temp = path.join(stage, EXE)
    try {
      await fs.writeFile(temp, data, { flag: 'wx' })
      // Preserve Internet zone on the final NTFS file. Fail if ADS is unavailable.
      await fs.writeFile(temp + ':Zone.Identifier', zone(id), { flag: 'wx' })
      const checked = await inspect(stage, id)
      if (checked.digest !== artifact.current)
        throw new Error('Unexpected release.')
      await probe(temp, checked.version)
      if ((await inspect(stage, id)).digest !== artifact.current)
        throw new Error('Staged executable changed.')
      if (action === 'install') {
        // Exclusive creation. Never replace a pre-existing file.
        await fs.link(temp, file)
        try {
          await fs.unlink(temp)
          app.saveLocalStorage(KEY, id)
        } catch (error) {
          await fs.unlink(file)
          throw error
        }
        removeDir = false
      } else {
        await inspect(dir, id)
        await fs.rename(temp, file)
      }
    } finally {
      await fs.unlink(temp).catch(() => {})
      await fs.rmdir(stage).catch(() => {})
    }
  } finally {
    await fs.rmdir(lock)
    if (removeDir) await fs.rmdir(dir).catch(() => {})
  }
}
