import { isGwscliReadOnly } from './gwscli-policy'

describe('isGwscliReadOnly', () => {
  it.each([
    [['version']],
    [['--help']],
    [['-h']],
    [['help']],
    [['help', 'gmail', 'search_threads']],
    [['commands']],
    [['commands', 'gmail', 'drive']],
    [['calendar', '--help']],
    [['calendar', 'create_event', '--help']],
    [['drive', 'search_files', '--schema']],
    [['calendar', 'list_events', '--maxResults=10']],
    [['gmail', 'search_threads', '--query=is:unread']],
    [['drive', 'read_file_content', '--fileId=abc']],
    [['drive', 'search_files', '--orderBy=modifiedTime']],
    [['docs', 'read_doc', '--documentId=1']],
    [['sheets', 'get_values', '--spreadsheetId=1']],
    [['slides', 'read_slide_page_thumbnail', '--presentationId=1']],
    [['tasks', 'list_tasks']],
    [['chat', 'search_messages', '--query=hi']],
    [['people', 'search_contacts', '--query=kim']],
  ])('auto-allows pure read-only args: %j', (args) => {
    expect(isGwscliReadOnly(args)).toBe(true)
  })

  it.each([
    [[]],
    [
      [
        'drive',
        'download_file_content',
        '--fileId=1',
        '--destinationPath=./out.pdf',
      ],
    ],
    [['calendar', 'create_event', '--summary=Meeting']],
    [['gmail', 'send_message']],
    [['drive', 'trash_file']],
    [['docs', 'update_doc']],
    [['chat', 'send_message']],
    [['tasks', 'delete_task']],
    [['sheets', 'append_values']],
    [['slides', 'update_presentation']],
    [['skills', 'install', '--dir', '.']],
    [['auth', 'status']],
    [['help', 'auth']],
    [['--verbose', 'calendar', 'list_events']],
    [['calendar', 'list_events', '--', 'extra']],
    [['calendar', 'list_events', '--output=events.json']],
    [['drive', 'search_files', '-o', 'out.json']],
    [['drive', 'search_files', '--destinationPath=./out.json']],
    [['drive', 'search_files', '--filePath=./in.pdf']],
    [['drive', 'search_files', 'positional']],
    [['drive', 'search_files', '--oauth-token=secret']],
    [['drive', 'unknown_tool']],
    [['classroom', 'list_courses']],
  ])('requires approval for unsafe or write args: %j', (args) => {
    expect(isGwscliReadOnly(args)).toBe(false)
  })

  it('requires approval when stdin is provided', () => {
    expect(isGwscliReadOnly(['drive', 'search_files'], 'x')).toBe(false)
  })

  it('requires approval for NUL bytes', () => {
    expect(isGwscliReadOnly(['drive', 'search_files', '--query=a\0b'])).toBe(
      false,
    )
  })
})
