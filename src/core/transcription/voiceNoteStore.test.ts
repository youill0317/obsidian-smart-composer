import { DataAdapter } from 'obsidian'

import { VoiceNoteStore } from './voiceNoteStore'

it('restores only recordings whose metadata points to their own folder', async () => {
  const note = {
    id: 'recording',
    path: 'note.md',
    offset: 0,
    startedAt: 0,
    mimeType: 'audio/webm',
    durationMs: 5000,
    transcripts: [],
    transcript: null,
    note: null,
  }
  const adapter = {
    exists: async () => true,
    list: async (dir: string) => ({
      folders: [`${dir}/copy`, `${dir}/recording`],
    }),
    read: async () => JSON.stringify(note),
  } as unknown as DataAdapter
  const store = new VoiceNoteStore(adapter, 'device')
  const log = jest.spyOn(console, 'error').mockImplementation(() => {})
  try {
    expect(await store.list()).toEqual([note])
  } finally {
    log.mockRestore()
  }
})
