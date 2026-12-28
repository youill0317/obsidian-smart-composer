import { Platform } from 'obsidian'

export const SHELL_ENV_DELIMITER = '_SHELL_ENV_DELIMITER_'
export const DEFAULT_SHELL_ENV_TIMEOUT_MS = 5000

const SHELL_ENV_ARGS = [
  '-ilc',
  `echo -n "${SHELL_ENV_DELIMITER}"; env; echo -n "${SHELL_ENV_DELIMITER}"; exit`,
]

const SHELL_ENV_EXEC_ENV = {
  // Disables Oh My Zsh auto-update prompts that can block non-interactive shells.
  DISABLE_AUTO_UPDATE: 'true',
}

// Build ANSI escape sequence matcher using character codes to avoid control-char regex lint rules.
const ESC = String.fromCharCode(0x1b)
const CSI = String.fromCharCode(0x9b)
const BEL = String.fromCharCode(0x07)
const ANSI_ESCAPE_REGEX = new RegExp(
  [
    `[${ESC}${CSI}][[\\]()#;?]*(?:(?:(?:(?:;[-a-zA-Z\\d\\/#&.:=?%@~_]+)*|[a-zA-Z\\d]+(?:;[-a-zA-Z\\d\\/#&.:=?%@~_]*)*)?${BEL})`,
    `(?:(?:\\d{1,4}(?:;\\d{0,4})*)?[\\dA-PR-TZcf-ntqry=><~]))`,
  ].join('|'),
  'g',
)

const ENV_KEY_PATTERN = /^[A-Za-z_][A-Za-z0-9_%-]*$/

export type GetShellEnvOptions = {
  timeoutMs?: number
  signal?: AbortSignal
}

function normalizeProcessEnv(): Record<string, string> {
  if (typeof process === 'undefined' || !process.env) {
    return {}
  }

  const normalized: Record<string, string> = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (typeof value === 'string') {
      normalized[key] = value
    }
  }
  return normalized
}

function stripAnsi(input: string): string {
  return input.replace(ANSI_ESCAPE_REGEX, '')
}

export function parseShellEnv(stdout: string): Record<string, string> | null {
  const parts = stdout.split(SHELL_ENV_DELIMITER)
  if (parts.length < 3) {
    return null
  }

  const rawEnv = stripAnsi(parts[1]).replace(/\r\n/g, '\n')
  const result: Record<string, string> = {}
  let lastKey: string | null = null

  for (const line of rawEnv.split('\n')) {
    if (line.length === 0) {
      continue
    }

    const eqIndex = line.indexOf('=')
    if (eqIndex > 0) {
      const candidateKey = line.slice(0, eqIndex)
      if (ENV_KEY_PATTERN.test(candidateKey)) {
        result[candidateKey] = line.slice(eqIndex + 1)
        lastKey = candidateKey
        continue
      }
    }

    if (lastKey !== null) {
      result[lastKey] = `${result[lastKey]}\n${line}`
    }
  }

  return result
}

async function resolveDefaultPosixShell(
  osModule: typeof import('os'),
): Promise<string> {
  try {
    const { shell } = osModule.userInfo()
    if (shell) {
      return shell
    }
  } catch {
    // Fall back to SHELL environment variable or platform default
  }

  if (process.env.SHELL) {
    return process.env.SHELL
  }

  return process.platform === 'darwin' ? '/bin/zsh' : '/bin/sh'
}

export async function getShellEnv(
  options?: GetShellEnvOptions,
): Promise<Record<string, string>> {
  if (!Platform.isDesktop) {
    return {}
  }

  if (process.platform === 'win32' || options?.signal?.aborted) {
    return normalizeProcessEnv()
  }

  try {
    const [childProcess, osModule] = await Promise.all([
      import('child_process'),
      import('os'),
    ])

    if (options?.signal?.aborted) {
      return normalizeProcessEnv()
    }

    const shell = await resolveDefaultPosixShell(osModule)
    const timeout = options?.timeoutMs ?? DEFAULT_SHELL_ENV_TIMEOUT_MS
    const execEnv = {
      ...normalizeProcessEnv(),
      ...SHELL_ENV_EXEC_ENV,
    }

    const stdout = await new Promise<string | null>((resolve) => {
      childProcess.execFile(
        shell,
        SHELL_ENV_ARGS,
        {
          env: execEnv,
          timeout,
          signal: options?.signal,
          shell: false,
          encoding: 'utf8',
          maxBuffer: 4 * 1024 * 1024,
        },
        (error, output) => {
          if (error) {
            resolve(null)
            return
          }
          resolve(typeof output === 'string' ? output : String(output))
        },
      )
    })

    return (
      (stdout !== null ? parseShellEnv(stdout) : null) ?? normalizeProcessEnv()
    )
  } catch {
    return normalizeProcessEnv()
  }
}
