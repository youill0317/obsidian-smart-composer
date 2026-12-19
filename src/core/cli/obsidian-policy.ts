// These commands can otherwise act on whichever note is open at execution time.
const fileCommands = new Set([
  'file',
  'read',
  'append',
  'prepend',
  'move',
  'rename',
  'delete',
  'open',
  'property:set',
  'property:remove',
  'property:read',
  'links',
  'backlinks',
  'outline',
  'diff',
  'history',
  'history:read',
  'history:restore',
  'sync:history',
  'sync:read',
  'sync:restore',
  'sync:open',
  'publish:remove',
  'publish:add',
  'task',
])

export function validateObsidianArgs(args: string[], fixedArgs: string[]) {
  if (!args.length) {
    throw new Error(
      'Use an Obsidian subcommand, such as help. Interactive mode is unsupported.',
    )
  }

  const [command, ...parameters] = args
  if (fileCommands.has(command)) {
    const explicitTarget = parameters.some((arg) => /^(path|file)=.+/.test(arg))
    const taskTarget =
      command === 'task' &&
      parameters.some((arg) => arg === 'daily' || /^ref=.+:[1-9]\d*$/.test(arg))
    const publishChanged =
      command === 'publish:add' && parameters.includes('changed')
    if (!explicitTarget && !taskTarget && !publishChanged) {
      throw new Error(
        'Specify an explicit path= or file= target; the active file may change before execution.',
      )
    }
  }

  if (command === 'template:insert') {
    throw new Error(
      'template:insert targets the active editor. Use template:read followed by append with an explicit path= target instead.',
    )
  }
  if (fixedArgs.length) {
    throw new Error('The Obsidian preset does not accept fixed arguments.')
  }
  if (
    args.some((arg) => /^-*(vault|vault-id)=/i.test(arg)) ||
    command === 'vault:open'
  ) {
    throw new Error('The Obsidian preset is restricted to the current vault.')
  }
}

// Only documented read-only forms are eligible for automatic execution.
const readParameters: Record<string, string[]> = {
  files: ['folder', 'ext', 'total'],
  folders: ['folder', 'total'],
  file: ['path', 'file'],
  read: ['path', 'file'],
  search: ['query', 'path', 'limit', 'format', 'total', 'case'],
  'search:context': ['query', 'path', 'limit', 'format', 'case'],
  tags: ['path', 'file', 'sort', 'total', 'counts', 'format'],
  properties: ['path', 'file', 'name', 'sort', 'format', 'total', 'counts'],
  'property:read': ['path', 'file', 'name'],
  links: ['path', 'file', 'total'],
  backlinks: ['path', 'file', 'counts', 'total', 'format'],
  unresolved: ['total', 'counts', 'verbose', 'format'],
  outline: ['path', 'file', 'format', 'total'],
}
const flags = new Set(['total', 'case', 'counts', 'verbose'])

export function isObsidianReadOnly(args: string[], stdin?: string): boolean {
  if (stdin !== undefined) return false
  const [command, ...parameters] = args
  if (command === 'help') {
    return (
      parameters.length <= 1 &&
      parameters.every((p) => /^[a-z][a-z:-]*$/.test(p))
    )
  }
  if (command === 'version') {
    return parameters.length === 0
  }
  if (command === 'vault') {
    return parameters.length === 1 && parameters[0] === 'info=path'
  }

  const allowed = readParameters[command]
  if (!allowed) return false

  const seen = new Set<string>()
  for (const parameter of parameters) {
    const equals = parameter.indexOf('=')
    const key = equals < 0 ? parameter : parameter.slice(0, equals)
    const value = equals < 0 ? undefined : parameter.slice(equals + 1)
    if (!allowed.includes(key) || seen.has(key)) return false
    if (flags.has(key) ? value !== undefined : !value) return false
    seen.add(key)
  }
  if (seen.has('path') && seen.has('file') && command !== 'search') return false
  if (fileCommands.has(command) && !seen.has('path') && !seen.has('file')) {
    return false
  }
  if (command.startsWith('search') && !seen.has('query')) return false
  if (command === 'property:read' && !seen.has('name')) return false
  return true
}
