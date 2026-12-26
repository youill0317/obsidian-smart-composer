import { DataAdapter, normalizePath } from 'obsidian'
import { z } from 'zod'

import { ROOT_DIR } from '../../database/json/constants'
import {
  clampConcurrency,
  mapWithConcurrency,
} from '../../utils/common/bounded-concurrency'

const VOICE_NOTE_DIR = `${ROOT_DIR}/voice_notes`
const NOTE_FILE_NAME = 'voice_note.json'
// Audio parts are named `${segment}-${part}`.
const PART_FILE_PATTERN = /\/(\d+)-(\d+)$/

export const DEFAULT_STORE_READ_CONCURRENCY = 16
export const MAX_STORE_READ_CONCURRENCY = 16

// Device and recording ids each name a single folder.
export const voiceNoteIdSchema = z.string().regex(/^[\w-]+$/)

/** What a voice note needs to go on after a reload. */
const storedVoiceNoteSchema = z.object({
  id: voiceNoteIdSchema,
  path: z.string(), // of the note it is inserted into
  offset: z.number().int().nonnegative(),
  startedAt: z.number(),
  mimeType: z.string(),
  durationMs: z.number(), // recorded so far
  transcripts: z.array(z.string()), // one for each transcribed segment
  transcript: z.string().nullable(),
  note: z.string().nullable(),
})

export type StoredVoiceNote = z.infer<typeof storedVoiceNoteSchema>

/** Orders the audio part files of a voice note into its segments. */
function groupAudioParts(paths: string[]): string[][] {
  const segments: { part: number; path: string }[][] = []
  for (const path of paths) {
    const match = PART_FILE_PATTERN.exec(path)
    if (!match) continue
    const parts = (segments[Number(match[1])] ??= [])
    parts.push({ part: Number(match[2]), path })
  }
  return segments.map((parts) =>
    parts.sort((a, b) => a.part - b.part).map(({ path }) => path),
  )
}

/**
 * Keeps each voice note with its audio in a folder of the plugin's data until
 * it is inserted or discarded, so it survives a reload or a closed app. Each
 * device keeps its own, as the vault can be synced while one is recorded.
 */
export class VoiceNoteStore {
  private readonly dir: string
  private readonly readConcurrency: number

  constructor(
    private readonly adapter: DataAdapter,
    deviceId: string,
    options?: { readConcurrency?: number },
  ) {
    this.dir = normalizePath(
      `${VOICE_NOTE_DIR}/${voiceNoteIdSchema.parse(deviceId)}`,
    )
    this.readConcurrency = clampConcurrency(
      options?.readConcurrency ?? DEFAULT_STORE_READ_CONCURRENCY,
      1,
      MAX_STORE_READ_CONCURRENCY,
      DEFAULT_STORE_READ_CONCURRENCY,
    )
  }

  async list(): Promise<StoredVoiceNote[]> {
    if (!(await this.adapter.exists(this.dir))) return []
    const { folders } = await this.adapter.list(this.dir)
    const entries = await mapWithConcurrency(
      folders,
      this.readConcurrency,
      async (dir): Promise<StoredVoiceNote | null> => {
        try {
          const content = await this.adapter.read(`${dir}/${NOTE_FILE_NAME}`)
          const note = storedVoiceNoteSchema.parse(JSON.parse(content))
          // A restored run will eventually remove its own folder, including audio.
          if (this.getDir(note.id) !== dir) {
            throw new Error('Voice note id does not match its folder.')
          }
          return note
        } catch (error) {
          console.error(`Failed to read the voice note in ${dir}`, error)
          return null
        }
      },
    )
    return entries.filter((note): note is StoredVoiceNote => note !== null)
  }

  async save(note: StoredVoiceNote): Promise<void> {
    const dir = this.getDir(note.id)
    if (!(await this.adapter.exists(dir))) {
      await this.adapter.mkdir(dir)
    }
    await this.adapter.write(
      `${dir}/${NOTE_FILE_NAME}`,
      JSON.stringify(note, null, 2),
    )
  }

  async savePart(
    id: string,
    segment: number,
    part: number,
    data: Blob,
  ): Promise<void> {
    await this.adapter.writeBinary(
      `${this.getDir(id)}/${segment}-${part}`,
      await data.arrayBuffer(),
    )
  }

  /** Reads the recording back, one Blob for each segment. */
  async readSegments(id: string, mimeType: string): Promise<Blob[]> {
    const { files } = await this.adapter.list(this.getDir(id))
    const segments: Blob[] = []
    for (const parts of groupAudioParts(files)) {
      const data = await mapWithConcurrency(
        parts,
        this.readConcurrency,
        (part) => this.adapter.readBinary(part),
      )
      segments.push(new Blob(data, { type: mimeType }))
    }
    return segments
  }

  async delete(id: string): Promise<void> {
    const dir = this.getDir(id)
    if (await this.adapter.exists(dir)) {
      await this.adapter.rmdir(dir, true)
    }
  }

  private getDir(id: string): string {
    return `${this.dir}/${voiceNoteIdSchema.parse(id)}`
  }
}
