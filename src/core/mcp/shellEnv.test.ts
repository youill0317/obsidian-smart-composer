import { Platform } from 'obsidian'

import {
  DEFAULT_SHELL_ENV_TIMEOUT_MS,
  SHELL_ENV_DELIMITER,
  getShellEnv,
  parseShellEnv,
} from './shellEnv'

type ExecFileCallback = (
  error: Error | null,
  stdout: string,
  stderr: string,
) => void

const mockExecFile = jest.fn()
const mockUserInfo = jest.fn<{ shell: string | null }, unknown[]>()

jest.mock('child_process', () => ({
  execFile: (...args: unknown[]) => {
    mockExecFile(...args)
  },
}))

jest.mock('os', () => ({
  userInfo: (...args: unknown[]) => mockUserInfo(...args),
}))

describe('parseShellEnv', () => {
  it('extracts variables between delimiters, strips ANSI codes, and preserves = and multiline values', () => {
    const esc = String.fromCharCode(0x1b)
    const stdout = [
      'Welcome to zsh!',
      `${SHELL_ENV_DELIMITER}PATH=${esc}[32m/opt/homebrew/bin:/usr/bin${esc}[0m`,
      'TOKEN=abc=def==',
      'MULTILINE=first line',
      'second line',
      'EMPTY_VAR=',
      '',
      `LAST=ok${SHELL_ENV_DELIMITER}`,
      'logout',
    ].join('\n')

    expect(parseShellEnv(stdout)).toEqual({
      PATH: '/opt/homebrew/bin:/usr/bin',
      TOKEN: 'abc=def==',
      MULTILINE: 'first line\nsecond line',
      EMPTY_VAR: '',
      LAST: 'ok',
    })
  })

  it('returns null when delimiters are missing', () => {
    expect(parseShellEnv('PATH=/usr/bin\n')).toBeNull()
    expect(parseShellEnv(`${SHELL_ENV_DELIMITER}PATH=/usr/bin`)).toBeNull()
  })
})

describe('getShellEnv', () => {
  const originalPlatformDescriptor = Object.getOwnPropertyDescriptor(
    process,
    'platform',
  )
  const originalEnv = process.env
  const originalIsDesktop = Platform.isDesktop

  function setPlatform(platform: NodeJS.Platform) {
    Object.defineProperty(process, 'platform', {
      configurable: true,
      value: platform,
    })
  }

  beforeEach(() => {
    jest.clearAllMocks()
    Platform.isDesktop = true
    process.env = {
      PATH: '/usr/local/bin:/usr/bin',
      EXISTING: 'value',
      UNDEFINED_VAR: undefined,
    }
    mockUserInfo.mockReturnValue({ shell: '/bin/zsh' })
  })

  afterEach(() => {
    Platform.isDesktop = originalIsDesktop
    process.env = originalEnv
    if (originalPlatformDescriptor) {
      Object.defineProperty(process, 'platform', originalPlatformDescriptor)
    }
  })

  it('returns empty object without calling Node built-ins on mobile', async () => {
    Platform.isDesktop = false
    setPlatform('darwin')

    const result = await getShellEnv()

    expect(result).toEqual({})
    expect(mockUserInfo).not.toHaveBeenCalled()
    expect(mockExecFile).not.toHaveBeenCalled()
  })

  it('returns a string-only copy of process.env immediately on win32 without spawning a shell', async () => {
    setPlatform('win32')

    const result = await getShellEnv()

    expect(result).toEqual({
      PATH: '/usr/local/bin:/usr/bin',
      EXISTING: 'value',
    })
    expect(result).not.toBe(process.env)
    expect(mockUserInfo).not.toHaveBeenCalled()
    expect(mockExecFile).not.toHaveBeenCalled()
  })

  it('resolves POSIX login shell env via execFile with inherited process.env and DISABLE_AUTO_UPDATE override', async () => {
    setPlatform('darwin')
    process.env = {
      PATH: '/usr/local/bin:/usr/bin',
      XDG_CONFIG_HOME: '/Users/test/.config',
      DISABLE_AUTO_UPDATE: 'false',
      UNDEFINED_VAR: undefined,
    }
    mockUserInfo.mockReturnValue({ shell: '/opt/homebrew/bin/zsh' })
    mockExecFile.mockImplementation(
      (
        _shell: string,
        _args: string[],
        _options: Record<string, unknown>,
        callback: ExecFileCallback,
      ) => {
        callback(
          null,
          `banner\n${SHELL_ENV_DELIMITER}PATH=/opt/homebrew/bin:/usr/bin\nXDG_CONFIG_HOME=/Users/test/.config\nFOO=bar=baz${SHELL_ENV_DELIMITER}\n`,
          '',
        )
      },
    )

    const controller = new AbortController()
    const result = await getShellEnv({
      timeoutMs: 3000,
      signal: controller.signal,
    })

    expect(result).toEqual({
      PATH: '/opt/homebrew/bin:/usr/bin',
      XDG_CONFIG_HOME: '/Users/test/.config',
      FOO: 'bar=baz',
    })
    expect(mockExecFile).toHaveBeenCalledWith(
      '/opt/homebrew/bin/zsh',
      [
        '-ilc',
        `echo -n "${SHELL_ENV_DELIMITER}"; env; echo -n "${SHELL_ENV_DELIMITER}"; exit`,
      ],
      expect.objectContaining({
        env: {
          PATH: '/usr/local/bin:/usr/bin',
          XDG_CONFIG_HOME: '/Users/test/.config',
          DISABLE_AUTO_UPDATE: 'true',
        },
        timeout: 3000,
        signal: controller.signal,
        shell: false,
        encoding: 'utf8',
      }),
      expect.any(Function),
    )
    expect(process.env.DISABLE_AUTO_UPDATE).toBe('false')
  })

  it('falls back through default POSIX shell resolution order', async () => {
    mockExecFile.mockImplementation(
      (
        _shell: string,
        _args: string[],
        _options: Record<string, unknown>,
        callback: ExecFileCallback,
      ) => {
        callback(null, `${SHELL_ENV_DELIMITER}OK=1${SHELL_ENV_DELIMITER}`, '')
      },
    )

    // 1. userInfo() throws -> process.env.SHELL
    setPlatform('linux')
    mockUserInfo.mockImplementation(() => {
      throw new Error('no passwd entry')
    })
    process.env = { SHELL: '/usr/bin/fish' }
    await getShellEnv()
    expect(mockExecFile).toHaveBeenLastCalledWith(
      '/usr/bin/fish',
      expect.any(Array),
      expect.objectContaining({ timeout: DEFAULT_SHELL_ENV_TIMEOUT_MS }),
      expect.any(Function),
    )

    // 2. No userInfo shell and no SHELL on darwin -> /bin/zsh
    setPlatform('darwin')
    mockUserInfo.mockReturnValue({ shell: null })
    process.env = {}
    await getShellEnv()
    expect(mockExecFile).toHaveBeenLastCalledWith(
      '/bin/zsh',
      expect.any(Array),
      expect.any(Object),
      expect.any(Function),
    )

    // 3. No userInfo shell and no SHELL on linux -> /bin/sh
    setPlatform('linux')
    mockUserInfo.mockReturnValue({ shell: null })
    process.env = {}
    await getShellEnv()
    expect(mockExecFile).toHaveBeenLastCalledWith(
      '/bin/sh',
      expect.any(Array),
      expect.any(Object),
      expect.any(Function),
    )
  })

  it('falls back to normalized process.env on timeout error', async () => {
    setPlatform('linux')
    mockExecFile.mockImplementation(
      (
        _shell: string,
        _args: string[],
        _options: Record<string, unknown>,
        callback: ExecFileCallback,
      ) => {
        const timeoutError = Object.assign(new Error('Command timed out'), {
          killed: true,
          signal: 'SIGTERM',
        })
        callback(timeoutError, '', '')
      },
    )

    const result = await getShellEnv()

    expect(result).toEqual({
      PATH: '/usr/local/bin:/usr/bin',
      EXISTING: 'value',
    })
  })

  it('falls back to normalized process.env on shell spawn error', async () => {
    setPlatform('linux')
    mockExecFile.mockImplementation(
      (
        _shell: string,
        _args: string[],
        _options: Record<string, unknown>,
        callback: ExecFileCallback,
      ) => {
        const spawnError = Object.assign(new Error('spawn /bin/zsh ENOENT'), {
          code: 'ENOENT',
        })
        callback(spawnError, '', '')
      },
    )

    const result = await getShellEnv()

    expect(result).toEqual({
      PATH: '/usr/local/bin:/usr/bin',
      EXISTING: 'value',
    })
  })

  it('falls back to normalized process.env when delimiters are missing from stdout', async () => {
    setPlatform('darwin')
    mockExecFile.mockImplementation(
      (
        _shell: string,
        _args: string[],
        _options: Record<string, unknown>,
        callback: ExecFileCallback,
      ) => {
        callback(null, 'unexpected shell output without delimiters', '')
      },
    )

    const result = await getShellEnv()

    expect(result).toEqual({
      PATH: '/usr/local/bin:/usr/bin',
      EXISTING: 'value',
    })
  })

  it('returns normalized process.env immediately if signal is already aborted', async () => {
    setPlatform('darwin')
    const controller = new AbortController()
    controller.abort()

    const result = await getShellEnv({ signal: controller.signal })

    expect(result).toEqual({
      PATH: '/usr/local/bin:/usr/bin',
      EXISTING: 'value',
    })
    expect(mockExecFile).not.toHaveBeenCalled()
  })
})
