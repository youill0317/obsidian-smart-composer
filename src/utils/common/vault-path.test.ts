import { getVaultBasename, joinVaultPath } from './vault-path'

describe('joinVaultPath', () => {
  it('joins nested POSIX vault segments', () => {
    expect(joinVaultPath('.smtcmp_json_db/chats', 'v1_chat_123.json')).toBe(
      '.smtcmp_json_db/chats/v1_chat_123.json',
    )
    expect(joinVaultPath('notes', 'projects', 'plan.md')).toBe(
      'notes/projects/plan.md',
    )
  })

  it('handles vault-root files with empty or dot dataDir values', () => {
    expect(joinVaultPath('', 'note.md')).toBe('note.md')
    expect(joinVaultPath('.', 'note.md')).toBe('note.md')
    expect(joinVaultPath('./', 'note.md')).toBe('note.md')
    expect(joinVaultPath('/', 'note.md')).toBe('note.md')
  })

  it('strips trailing, leading, and duplicate slashes without stray separators', () => {
    expect(joinVaultPath('.smtcmp_json_db/chats/', 'v1_chat.json')).toBe(
      '.smtcmp_json_db/chats/v1_chat.json',
    )
    expect(joinVaultPath('folder///', '/sub/', '/note.md')).toBe(
      'folder/sub/note.md',
    )
    expect(joinVaultPath('./folder/', '', './note.md')).toBe('folder/note.md')
  })

  it('returns an empty string when all segments are empty or dot', () => {
    expect(joinVaultPath()).toBe('')
    expect(joinVaultPath('', '')).toBe('')
    expect(joinVaultPath('.', './', '/')).toBe('')
  })
})

describe('getVaultBasename', () => {
  it('returns the filename for nested and vault-root paths', () => {
    expect(getVaultBasename('folder/sub/note.md')).toBe('note.md')
    expect(getVaultBasename('note.md')).toBe('note.md')
    expect(getVaultBasename('/note.md')).toBe('note.md')
    expect(getVaultBasename('.smtcmp_json_db/chats/v1_chat.json')).toBe(
      'v1_chat.json',
    )
  })

  it('strips trailing slashes before extracting the basename', () => {
    expect(getVaultBasename('folder/sub/')).toBe('sub')
    expect(getVaultBasename('folder/sub///')).toBe('sub')
    expect(getVaultBasename('/folder/note.md/')).toBe('note.md')
  })

  it('returns an empty string for empty or root-only paths', () => {
    expect(getVaultBasename('')).toBe('')
    expect(getVaultBasename('/')).toBe('')
    expect(getVaultBasename('///')).toBe('')
  })
})
