import { openMicrophone } from '../../utils/microphone'

import { AudioPayload } from './transcriptionTypes'

const WAV_SAMPLE_RATE = 16000
const RECORDER_AUDIO_BITS_PER_SECOND = 32000
const RECORDER_CHUNK_MS = 250
// The recording is handed out in parts of about this length while it goes on.
const RECORDER_PART_MS = 5000

export function formatDurationMs(durationMs: number): string {
  const totalSeconds = Math.floor(durationMs / 1000)
  const minutes = Math.floor(totalSeconds / 60)
  const seconds = totalSeconds % 60
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`
}

/**
 * Encodes mono Float32 PCM samples (-1..1) into a 16-bit PCM WAV ArrayBuffer.
 */
export function encodePcmToWav(samples: Float32Array): ArrayBuffer {
  const sampleRate = WAV_SAMPLE_RATE
  const numChannels = 1
  const bitsPerSample = 16
  const byteRate = (sampleRate * numChannels * bitsPerSample) / 8
  const blockAlign = (numChannels * bitsPerSample) / 8
  const dataSize = samples.length * 2
  const buffer = new ArrayBuffer(44 + dataSize)
  const view = new DataView(buffer)

  writeAscii(view, 0, 'RIFF')
  view.setUint32(4, 36 + dataSize, true)
  writeAscii(view, 8, 'WAVE')
  writeAscii(view, 12, 'fmt ')
  view.setUint32(16, 16, true) // PCM chunk size
  view.setUint16(20, 1, true) // PCM format
  view.setUint16(22, numChannels, true)
  view.setUint32(24, sampleRate, true)
  view.setUint32(28, byteRate, true)
  view.setUint16(32, blockAlign, true)
  view.setUint16(34, bitsPerSample, true)
  writeAscii(view, 36, 'data')
  view.setUint32(40, dataSize, true)

  let offset = 44
  for (const sample of samples) {
    const clamped = Math.max(-1, Math.min(1, sample))
    const int16 = clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff
    view.setInt16(offset, Math.round(int16), true)
    offset += 2
  }

  return buffer
}

function writeAscii(view: DataView, offset: number, text: string) {
  for (let i = 0; i < text.length; i++) {
    view.setUint8(offset + i, text.charCodeAt(i))
  }
}

function mixToMono(audioBuffer: AudioBuffer): Float32Array {
  const channels = audioBuffer.numberOfChannels
  if (channels === 1) return audioBuffer.getChannelData(0)
  const mono = new Float32Array(audioBuffer.length)
  for (let ch = 0; ch < channels; ch++) {
    const channelData = audioBuffer.getChannelData(ch)
    for (let i = 0; i < mono.length; i++) {
      mono[i] += channelData[i] / channels
    }
  }
  return mono
}

/** Prepares a recording for upload, as it was recorded or as 16 kHz mono WAV. */
export async function toAudioPayload(
  recording: Blob,
  asWav: boolean,
): Promise<AudioPayload> {
  const data = await recording.arrayBuffer()
  if (asWav) {
    const decoded = await new OfflineAudioContext(
      1,
      1,
      WAV_SAMPLE_RATE,
    ).decodeAudioData(data)
    return {
      data: encodePcmToWav(mixToMono(decoded)),
      mimeType: 'audio/wav',
      fileName: 'voice-note.wav',
    }
  }
  // MediaRecorder records WebM in Electron and on Android, and MP4 on iOS.
  return recording.type.startsWith('audio/mp4')
    ? { data, mimeType: 'audio/m4a', fileName: 'voice-note.m4a' }
    : { data, mimeType: 'audio/webm', fileName: 'voice-note.webm' }
}

export type SegmentLimit = { maxBytes?: number; maxMinutes?: number }

type ActiveSegment = { recorder: MediaRecorder; recorded: Promise<Blob> }

/**
 * Records the microphone. A recording that reaches the segment limit goes on
 * in a new MediaRecorder on the same stream, as only whole recordings can be
 * decoded. The new recorder starts first and overlaps the previous one until
 * the previous one is stopped on the new one's first chunk.
 */
export class AudioRecorder {
  private stream: MediaStream | null = null
  private segments: ActiveSegment[] = []
  private canceled = false

  constructor(
    private readonly limit: SegmentLimit,
    private readonly callbacks: {
      /**
       * Receives the recording while it goes on, in numbered parts. The parts
       * of a segment, joined in order, give the segment. Nothing comes after
       * `cancel()`.
       */
      onPart: (segment: number, part: number, data: Blob) => void
      /**
       * Called when the recording ends by itself, e.g. because the microphone
       * was disconnected. `stop()` still returns what was recorded.
       */
      onUnexpectedStop: () => void
    },
  ) {}

  async start(): Promise<void> {
    this.stream = await openMicrophone({ audio: true }, () => this.canceled)
    if (!this.stream) return
    if (this.canceled) return this.releaseMicrophone()
    try {
      this.startSegment(this.stream)
    } catch (error) {
      this.releaseMicrophone()
      throw error
    }
  }

  async stop(): Promise<Blob[]> {
    const { segments } = this
    this.segments = []
    // A new segment only repeats the previous one until that one is stopped,
    // and has not handed out anything yet.
    const last = segments[segments.length - 1]
    if (segments[segments.length - 2]?.recorder.state === 'recording') {
      segments.pop()
      last.recorder.ondataavailable = null
      last.recorder.stop()
    }
    segments.forEach(({ recorder }) => {
      if (recorder.state === 'recording') recorder.stop()
    })
    this.releaseMicrophone()
    return Promise.all(segments.map(({ recorded }) => recorded))
  }

  cancel(): void {
    this.canceled = true
    this.segments = []
    this.releaseMicrophone()
  }

  private startSegment(stream: MediaStream): void {
    const recorder = new MediaRecorder(stream, {
      audioBitsPerSecond: RECORDER_AUDIO_BITS_PER_SECOND,
    })
    const segment = this.segments.length
    const previous = this.segments[segment - 1]?.recorder
    const isCurrent = () =>
      this.segments[this.segments.length - 1]?.recorder === recorder
    const { maxBytes = Infinity, maxMinutes = Infinity } = this.limit
    const endsAt = Date.now() + maxMinutes * 60 * 1000
    const chunks: Blob[] = []
    let bytes = 0
    let parts = 0
    let handedOut = 0 // chunks
    let handedOutAt = Date.now()
    const handOut = () => {
      if (this.canceled || handedOut === chunks.length) return
      this.callbacks.onPart(
        segment,
        parts++,
        new Blob(chunks.slice(handedOut), { type: recorder.mimeType }),
      )
      handedOut = chunks.length
      handedOutAt = Date.now()
    }

    const recorded = new Promise<Blob>((resolve) => {
      recorder.ondataavailable = ({ data }) => {
        chunks.push(data)
        bytes += data.size
        if (Date.now() - handedOutAt >= RECORDER_PART_MS) handOut()
        // Both recorders run until now, so no speech is lost in between.
        if (previous?.state === 'recording') previous.stop()
        if (
          isCurrent() &&
          recorder.state === 'recording' &&
          (bytes >= maxBytes || Date.now() >= endsAt)
        ) {
          try {
            this.startSegment(stream)
          } catch {
            // Finish what we have through the usual unexpected stop path.
            recorder.stop()
          }
        }
      }
      recorder.onstop = () => {
        handOut()
        resolve(new Blob(chunks, { type: recorder.mimeType }))
        if (isCurrent()) {
          this.releaseMicrophone()
          this.callbacks.onUnexpectedStop()
        }
      }
    })
    recorder.start(RECORDER_CHUNK_MS)
    this.segments.push({ recorder, recorded })
  }

  private releaseMicrophone(): void {
    this.stream?.getTracks().forEach((track) => track.stop())
    this.stream = null
  }
}
