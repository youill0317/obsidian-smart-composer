import { DataAdapter } from 'obsidian'

import {
  DEFAULT_STORE_READ_CONCURRENCY,
  StoredVoiceNote,
  VoiceNoteStore,
} from './voiceNoteStore'

function makeStoredNote(id: string): StoredVoiceNote {
  return {
    id,
    path: `${id}.md`,
    offset: 0,
    startedAt: 0,
    mimeType: 'audio/webm',
    durationMs: 5000,
    transcripts: [],
    transcript: null,
    note: null,
  }
}

it('restores only recordings whose metadata points to their own folder', async () => {
  const note = makeStoredNote('recording')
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

it('caps concurrent adapter.read calls at 16 in list() and skips corrupt or mismatched folders', async () => {
  const totalFolders = 40
  let inFlight = 0
  let maxInFlight = 0
  const validIds = new Set<string>()

  const adapter = {
    exists: async () => true,
    list: async (dir: string) => ({
      folders: Array.from(
        { length: totalFolders },
        (_, i) => `${dir}/note-${i}`,
      ),
    }),
    read: async (filePath: string) => {
      inFlight += 1
      maxInFlight = Math.max(maxInFlight, inFlight)
      try {
        const match = /note-(\d+)\/voice_note\.json$/.exec(filePath)
        const index = Number(match?.[1] ?? -1)
        await new Promise((resolve) =>
          setTimeout(resolve, ((totalFolders - index) % 5) + 1),
        )
        if (index === 5) {
          return '{invalid json'
        }
        if (index === 12) {
          return JSON.stringify(makeStoredNote('mismatched-id'))
        }
        if (index === 25) {
          throw new Error('disk read error')
        }
        const id = `note-${index}`
        validIds.add(id)
        return JSON.stringify(makeStoredNote(id))
      } finally {
        inFlight -= 1
      }
    },
  } as unknown as DataAdapter

  const store = new VoiceNoteStore(adapter, 'device')
  const log = jest.spyOn(console, 'error').mockImplementation(() => {})
  try {
    const notes = await store.list()
    expect(maxInFlight).toBe(DEFAULT_STORE_READ_CONCURRENCY)
    expect(notes).toHaveLength(totalFolders - 3)
    expect(notes.map((n) => n.id)).toEqual(
      Array.from({ length: totalFolders }, (_, i) => `note-${i}`).filter((id) =>
        validIds.has(id),
      ),
    )
    expect(log).toHaveBeenCalledTimes(3)
  } finally {
    log.mockRestore()
  }
})

it('caps concurrent adapter.readBinary calls at 16 in readSegments() and preserves part order when parts resolve out of order', async () => {
  const partCount = 48
  const expectedChunks = Array.from(
    { length: partCount },
    (_, i) => new Uint8Array([i, (i * 7) % 256, (i * 13) % 256, 255 - i]),
  )
  let inFlight = 0
  let maxInFlight = 0

  const adapter = {
    list: async (dir: string) => ({
      files: Array.from({ length: partCount }, (_, i) => `${dir}/0-${i}`),
    }),
    readBinary: async (filePath: string) => {
      inFlight += 1
      maxInFlight = Math.max(maxInFlight, inFlight)
      try {
        const match = /\/0-(\d+)$/.exec(filePath)
        const partIndex = Number(match?.[1] ?? -1)
        // Make later parts resolve faster than earlier parts.
        const delayMs = ((partCount - partIndex) % 8) + 1
        await new Promise((resolve) => setTimeout(resolve, delayMs))
        return expectedChunks[partIndex].buffer.slice(0)
      } finally {
        inFlight -= 1
      }
    },
  } as unknown as DataAdapter

  const store = new VoiceNoteStore(adapter, 'device')
  const segments = await store.readSegments('rec-1', 'audio/webm')

  expect(maxInFlight).toBe(DEFAULT_STORE_READ_CONCURRENCY)
  expect(segments).toHaveLength(1)
  expect(segments[0].type).toBe('audio/webm')

  const actualBytes = new Uint8Array(await segments[0].arrayBuffer())
  const expectedBlob = new Blob(expectedChunks, { type: 'audio/webm' })
  const expectedBytes = new Uint8Array(await expectedBlob.arrayBuffer())
  expect(actualBytes).toEqual(expectedBytes)
})

it('propagates readBinary errors cleanly in readSegments()', async () => {
  const startedParts: number[] = []
  const adapter = {
    list: async (dir: string) => ({
      files: Array.from({ length: 40 }, (_, i) => `${dir}/0-${i}`),
    }),
    readBinary: async (filePath: string) => {
      const match = /\/0-(\d+)$/.exec(filePath)
      const partIndex = Number(match?.[1] ?? -1)
      startedParts.push(partIndex)
      await new Promise((resolve) => setTimeout(resolve, 2))
      if (partIndex === 3) {
        throw new Error('corrupt audio part 3')
      }
      return new Uint8Array([partIndex]).buffer
    },
  } as unknown as DataAdapter

  const store = new VoiceNoteStore(adapter, 'device')
  await expect(store.readSegments('rec-err', 'audio/webm')).rejects.toThrow(
    'corrupt audio part 3',
  )
  // Should stop dispatching remaining queued parts after the failure.
  expect(startedParts.length).toBeLessThan(40)
})
