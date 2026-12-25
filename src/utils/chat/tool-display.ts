import { InvalidToolNameException } from '../../core/mcp/exception'
import { parseToolName } from '../../core/mcp/tool-name-utils'
import { CLI_TOOL_NAME, CliExecution } from '../../types/cli.types'
import { ToolCallRequest } from '../../types/tool-call.types'

export type ToolDisplayTitle = {
  title: string
  source: string | null
  action: string
  isCli: boolean
}

export type ToolParameterRow = {
  label: string
  value: string
}

export type ToolParameterSummary =
  | {
      kind: 'cli'
      commandPreview: string
      rows: ToolParameterRow[]
      rawPayload: string
    }
  | {
      kind: 'fields'
      rows: ToolParameterRow[]
      rawPayload: string
    }

function humanizeIdentifier(value: string): string {
  const spaced = value
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[_-]+/g, ' ')
    .trim()
  if (!spaced) return value
  return spaced.charAt(0).toUpperCase() + spaced.slice(1)
}

function formatServerLabel(serverName: string): string {
  const known: Record<string, string> = {
    github: 'GitHub',
    gitlab: 'GitLab',
    obsidian: 'Obsidian',
    filesystem: 'Filesystem',
    postgres: 'Postgres',
    sqlite: 'SQLite',
  }
  const lower = serverName.toLowerCase()
  if (known[lower]) return known[lower]
  return humanizeIdentifier(serverName)
}

function parseArgumentsObject(
  rawArgs?: string,
): Record<string, unknown> | null {
  if (!rawArgs) return null
  try {
    const parsed: unknown = JSON.parse(rawArgs)
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>
    }
    return null
  } catch {
    return null
  }
}

export function extractCliId(
  request: ToolCallRequest,
  execution?: CliExecution,
): string | undefined {
  if (execution?.cliId) return execution.cliId
  if (request.name !== CLI_TOOL_NAME) return undefined
  const parsed = parseArgumentsObject(request.arguments)
  return typeof parsed?.cliId === 'string' && parsed.cliId.trim()
    ? parsed.cliId
    : undefined
}

export function formatToolDisplayTitle(
  name: string,
  options?: {
    args?: string
    execution?: CliExecution
  },
): ToolDisplayTitle {
  if (name === CLI_TOOL_NAME) {
    const parsed = parseArgumentsObject(options?.args)
    const description =
      typeof parsed?.description === 'string' && parsed.description.trim()
        ? parsed.description.trim()
        : null
    const trimmedSource = options?.execution?.name?.trim()
    const source =
      trimmedSource && trimmedSource.length > 0 ? trimmedSource : 'CLI'
    const fallbackAction =
      Array.isArray(parsed?.args) && typeof parsed.args[0] === 'string'
        ? humanizeIdentifier(parsed.args[0])
        : 'Run command'
    const action = description ?? fallbackAction
    return {
      title: `${source} · ${action}`,
      source,
      action,
      isCli: true,
    }
  }

  try {
    const { serverName, toolName } = parseToolName(name)
    const source = formatServerLabel(serverName)
    const action = humanizeIdentifier(toolName)
    return {
      title: `${source} · ${action}`,
      source,
      action,
      isCli: false,
    }
  } catch (error) {
    if (error instanceof InvalidToolNameException) {
      const action = humanizeIdentifier(name)
      return {
        title: action,
        source: null,
        action,
        isCli: false,
      }
    }
    throw error
  }
}

function quoteCommandArg(arg: string): string {
  if (arg === '') return '""'
  if (/[\s"']/u.test(arg)) {
    return `"${arg.replace(/"/g, '\\"')}"`
  }
  return arg
}

function getExecutableDisplayName(command: string): string {
  const normalized = command.replace(/\\/g, '/')
  const base = normalized.split('/').pop() ?? command
  return base.replace(/\.(exe|com|cmd|bat)$/i, '')
}

export function formatCliCommandPreview(
  command: string,
  args: string[],
): string {
  const executable = getExecutableDisplayName(command)
  return [executable, ...args.map(quoteCommandArg)].join(' ').trim()
}

function formatSummaryValue(value: unknown): string {
  if (value === null) return 'null'
  if (value === undefined) return ''
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean') {
    return String(value)
  }
  if (Array.isArray(value)) {
    const allPrimitive = value.every(
      (item) =>
        typeof item === 'string' ||
        typeof item === 'number' ||
        typeof item === 'boolean',
    )
    if (allPrimitive) {
      return value.map(String).join(', ')
    }
  }
  try {
    return JSON.stringify(value)
  } catch {
    return String(value)
  }
}

export function extractToolParameterSummary(
  request: ToolCallRequest,
  execution?: CliExecution,
): ToolParameterSummary {
  const rawPayload = execution
    ? JSON.stringify(
        execution,
        (key, value: unknown) =>
          key === 'configuration' || key === 'automatic' ? undefined : value,
        2,
      )
    : (() => {
        if (!request.arguments) return 'No parameters'
        try {
          return JSON.stringify(JSON.parse(request.arguments), null, 2)
        } catch {
          return request.arguments
        }
      })()

  if (request.name === CLI_TOOL_NAME) {
    if (execution) {
      const rows: ToolParameterRow[] = []
      if (execution.cwd) {
        rows.push({ label: 'Working folder', value: execution.cwd })
      }
      if (execution.stdin) {
        rows.push({ label: 'Stdin', value: execution.stdin })
      }
      return {
        kind: 'cli',
        commandPreview: formatCliCommandPreview(
          execution.command,
          execution.args,
        ),
        rows,
        rawPayload,
      }
    }

    const parsed = parseArgumentsObject(request.arguments)
    const args = Array.isArray(parsed?.args)
      ? parsed.args.filter((item): item is string => typeof item === 'string')
      : []
    const cliName = typeof parsed?.cliId === 'string' ? parsed.cliId : 'cli'
    const rows: ToolParameterRow[] = []
    if (typeof parsed?.stdin === 'string' && parsed.stdin.length > 0) {
      rows.push({ label: 'Stdin', value: parsed.stdin })
    }
    return {
      kind: 'cli',
      commandPreview: formatCliCommandPreview(cliName, args),
      rows,
      rawPayload,
    }
  }

  const parsed = parseArgumentsObject(request.arguments)
  if (!parsed) {
    return {
      kind: 'fields',
      rows:
        request.arguments && request.arguments.trim().length > 0
          ? [{ label: 'Input', value: request.arguments }]
          : [],
      rawPayload,
    }
  }

  const rows: ToolParameterRow[] = Object.entries(parsed)
    .filter(([, value]) => value !== undefined)
    .map(([key, value]) => ({
      label: humanizeIdentifier(key),
      value: formatSummaryValue(value),
    }))

  return {
    kind: 'fields',
    rows,
    rawPayload,
  }
}
