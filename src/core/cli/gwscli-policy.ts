// Pure read-only Google Workspace CLI commands verified against Google's
// official Workspace CLI/MCP tool references. Commands that write to local
// disk (e.g. drive download_file_content) are intentionally excluded.
const READ_ONLY_SERVICE_COMMANDS: Record<string, ReadonlySet<string>> = {
  calendar: new Set([
    'get_event',
    'list_calendars',
    'list_events',
    'search_events',
    'suggest_time',
  ]),
  chat: new Set([
    'get_notification_settings',
    'list_memberships',
    'list_messages',
    'search_conversations',
    'search_messages',
  ]),
  docs: new Set(['read_doc']),
  drive: new Set([
    'get_file_metadata',
    'get_file_permissions',
    'get_shared_drive_metadata',
    'list_file_revisions',
    'list_recent_files',
    'list_shared_drives',
    'read_file_content',
    'search_files',
  ]),
  gmail: new Set([
    'get_draft',
    'get_message',
    'get_thread',
    'list_drafts',
    'list_filters',
    'list_labels',
    'search_threads',
  ]),
  people: new Set([
    'get_user_profile',
    'search_contacts',
    'search_directory_people',
  ]),
  sheets: new Set(['get_spreadsheet', 'get_values']),
  slides: new Set([
    'read_presentation',
    'read_slide_page',
    'read_slide_page_thumbnail',
  ]),
  tasks: new Set(['get_task', 'list_task_lists', 'list_tasks']),
}

const UNSAFE_AUTH_FLAG = /^--?oauth[_-](token|client[_-]file)(=|$)/i
const UNSAFE_OUTPUT_FLAG =
  /^--?(output([_-]?file|[_-]?path)?|out|o|destination[_-]?path|dest|save([_-]?to)?|write([_-]?to)?|file[_-]?path)(=|$)/i

export function isGwscliReadOnly(args: string[], stdin?: string): boolean {
  if (stdin !== undefined || args.length === 0) return false
  if (args.some((arg) => arg.includes('\0') || arg === '--')) return false

  const [first, second, ...rest] = args
  if (
    args.length === 1 &&
    (first === '--help' || first === '-h' || first === 'version')
  ) {
    return true
  }
  if (first.startsWith('-')) return false

  const firstLower = first.toLowerCase()
  if (firstLower === 'help') {
    return (
      args.length <= 3 &&
      args.slice(1).every((arg) => /^[a-z][a-z0-9_-]*$/i.test(arg)) &&
      second?.toLowerCase() !== 'auth'
    )
  }
  if (firstLower === 'commands') {
    return args
      .slice(1)
      .every((service) =>
        Object.prototype.hasOwnProperty.call(
          READ_ONLY_SERVICE_COMMANDS,
          service.toLowerCase(),
        ),
      )
  }

  const allowedActions = Object.prototype.hasOwnProperty.call(
    READ_ONLY_SERVICE_COMMANDS,
    firstLower,
  )
    ? READ_ONLY_SERVICE_COMMANDS[firstLower]
    : undefined
  if (!allowedActions || second === undefined) return false

  if (args.length === 2 && (second === '--help' || second === '-h')) {
    return true
  }
  if (
    args.length === 3 &&
    /^[a-z][a-z0-9_]*$/i.test(second) &&
    (rest[0] === '--help' || rest[0] === '-h' || rest[0] === '--schema')
  ) {
    return true
  }

  if (!allowedActions.has(second.toLowerCase())) return false
  if (rest.length > 0 && !rest[0].startsWith('-')) return false
  if (
    rest.some(
      (arg) => UNSAFE_AUTH_FLAG.test(arg) || UNSAFE_OUTPUT_FLAG.test(arg),
    )
  ) {
    return false
  }
  return true
}
