import { openMicrophone } from '../../utils/microphone'
import { SystemAudioResult, openSystemAudio } from '../../utils/systemAudio'

import { AudioPayload } from './transcriptionTypes'

const WAV_SAMPLE_RATE = 16000
const RECORDER_AUDIO_BITS_PER_SECOND = 32000
const RECORDER_CHUNK_MS = 250
// The recording is handed out in parts of about this length while it goes on.
const RECORDER_PART_MS = 5000

const RECORDING_MIC_CONSTRAINTS: MediaStreamConstraints = {
  audio: {
    echoCancellation: true,
    noiseSuppression: true,
    autoGainControl: true,
  },
}

export function formatDurationMs(durationMs: number): string {
  const totalSeconds = Math.floor(durationMs / 1000)
  const minutes = Math.floor(totalSeconds / 60)
  const seconds = totalSeconds % 60
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`
}

/**
 * Encodes mono Float32 PCM samples (-1..1) into a 16-bit PCM WAV ArrayBuffer.
 */
function encodePcmToWav(samples: Float32Array): ArrayBuffer {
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

function getStreamAudioTracks(stream: MediaStream): MediaStreamTrack[] {
  return typeof stream.getAudioTracks === 'function'
    ? stream.getAudioTracks()
    : stream.getTracks()
}

function stopStreamTracks(stream: MediaStream | null): void {
  if (!stream) return
  stream.getTracks().forEach((track) => track.stop())
}

export type SegmentLimit = { maxBytes?: number; maxMinutes?: number }

export type ActiveAudioSources = {
  microphone: boolean
  systemAudio: boolean
}

type ActiveSegment = { recorder: MediaRecorder; recorded: Promise<Blob> }

/**
 * Records the microphone and, on desktop, mixes in system audio loopback.
 * A recording that reaches the segment limit goes on in a new MediaRecorder
 * on the same stream, as only whole recordings can be decoded. The new
 * recorder starts first and overlaps the previous one until the previous one
 * is stopped on the new one's first chunk.
 */
export class AudioRecorder {
  private micStream: MediaStream | null = null
  private systemStream: MediaStream | null = null
  private outputStream: MediaStream | null = null
  private audioContext: AudioContext | null = null
  private sourceNodes: MediaStreamAudioSourceNode[] = []
  private trackCleanupFns: (() => void)[] = []
  private micAlive = false
  private systemAlive = false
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
       * Called when the recording ends by itself, e.g. because the last live
       * audio source was disconnected. `stop()` still returns what was
       * recorded.
       */
      onUnexpectedStop: () => void
      /** Receives non-fatal warnings about fallback or dropped sources. */
      onWarning?: (message: string) => void
      /** Called when the set of live capture sources is initialized or changes. */
      onSourcesChanged?: (sources: ActiveAudioSources) => void
    },
  ) {}

  get activeSources(): ActiveAudioSources {
    return {
      microphone: this.micAlive,
      systemAudio: this.systemAlive,
    }
  }

  async start(): Promise<void> {
    // Initiate system audio first in the same synchronous turn so
    // getDisplayMedia runs while transient user activation is still active.
    const systemPromise = openSystemAudio(() => this.canceled)
    const micPromise = openMicrophone(
      RECORDING_MIC_CONSTRAINTS,
      () => this.canceled,
    )

    const [micSettled, systemSettled] = await Promise.allSettled([
      micPromise,
      systemPromise,
    ])

    const micStream: MediaStream | null =
      micSettled.status === 'fulfilled' ? micSettled.value : null
    const micError =
      micSettled.status === 'rejected' ? micSettled.reason : undefined
    const systemResult: SystemAudioResult =
      systemSettled.status === 'fulfilled'
        ? systemSettled.value
        : {
            status: 'unavailable',
            reason: 'System audio loopback is unavailable on this device.',
          }
    let systemStream: MediaStream | null =
      systemResult.status === 'live' ? systemResult.stream : null

    if (this.canceled) {
      stopStreamTracks(micStream)
      stopStreamTracks(systemStream)
      return
    }

    let recordingStream: MediaStream
    let warning: string | undefined

    if (micStream && systemStream) {
      const mixedStream = await this.createMixedStream(micStream, systemStream)
      if (this.canceled) {
        stopStreamTracks(micStream)
        stopStreamTracks(systemStream)
        stopStreamTracks(mixedStream)
        this.releaseResources()
        return
      }
      if (mixedStream) {
        recordingStream = mixedStream
      } else {
        stopStreamTracks(systemStream)
        systemStream = null
        recordingStream = micStream
        warning = 'Failed to mix system audio — recording microphone only.'
      }
    } else if (micStream) {
      recordingStream = micStream
      if (systemResult.status === 'unavailable') {
        warning = `Recording microphone only. ${systemResult.reason}`
      }
    } else if (systemStream) {
      recordingStream = systemStream
      warning = 'Microphone unavailable — recording system audio only.'
    } else {
      if (micError !== undefined) throw micError
      if (systemResult.status === 'unavailable') {
        throw new Error(systemResult.reason)
      }
      return
    }

    this.micStream = micStream
    this.systemStream = systemStream
    this.micAlive = Boolean(micStream)
    this.systemAlive = Boolean(systemStream)
    this.outputStream = recordingStream

    this.attachSourceEndedListeners()

    try {
      this.startSegment(recordingStream)
    } catch (error) {
      this.releaseResources()
      throw error
    }

    this.callbacks.onSourcesChanged?.(this.activeSources)
    if (warning) {
      this.callbacks.onWarning?.(warning)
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
    this.releaseResources()
    return Promise.all(segments.map(({ recorded }) => recorded))
  }

  cancel(): void {
    this.canceled = true
    this.segments = []
    this.releaseResources()
  }

  private async createMixedStream(
    micStream: MediaStream,
    systemStream: MediaStream,
  ): Promise<MediaStream | null> {
    let audioContext: AudioContext | null = null
    const sourceNodes: MediaStreamAudioSourceNode[] = []
    try {
      audioContext = new AudioContext()
      const destination = audioContext.createMediaStreamDestination()
      try {
        destination.channelCount = 1
      } catch {
        // Leave default channel count if the runtime disallows overriding it.
      }

      const micSource = audioContext.createMediaStreamSource(micStream)
      const systemSource = audioContext.createMediaStreamSource(systemStream)
      // Connect only to the recording destination, never audioContext.destination,
      // to avoid playing the microphone or system audio back through speakers.
      micSource.connect(destination)
      systemSource.connect(destination)
      sourceNodes.push(micSource, systemSource)

      this.audioContext = audioContext
      this.sourceNodes = sourceNodes
      audioContext.onstatechange = () => {
        if (
          audioContext &&
          audioContext.state === 'suspended' &&
          !this.canceled &&
          this.audioContext === audioContext
        ) {
          void Promise.resolve(audioContext.resume()).catch(() => {})
        }
      }

      if (audioContext.state === 'suspended') {
        await audioContext.resume()
      }

      return destination.stream
    } catch {
      for (const node of sourceNodes) {
        try {
          node.disconnect()
        } catch {
          // Ignore disconnect errors during fallback cleanup.
        }
      }
      if (audioContext) {
        audioContext.onstatechange = null
        void Promise.resolve(audioContext.close()).catch(() => {})
      }
      if (this.audioContext === audioContext) {
        this.audioContext = null
        this.sourceNodes = []
      }
      return null
    }
  }

  private attachSourceEndedListeners(): void {
    if (this.micStream) {
      const stream = this.micStream
      for (const track of getStreamAudioTracks(stream)) {
        if (typeof track.addEventListener !== 'function') continue
        const onEnded = () => this.handleMicrophoneEnded()
        track.addEventListener('ended', onEnded)
        this.trackCleanupFns.push(() => {
          if (typeof track.removeEventListener === 'function') {
            track.removeEventListener('ended', onEnded)
          }
        })
      }
    }

    if (this.systemStream) {
      const stream = this.systemStream
      for (const track of getStreamAudioTracks(stream)) {
        if (typeof track.addEventListener !== 'function') continue
        const onEnded = () => this.handleSystemAudioEnded()
        track.addEventListener('ended', onEnded)
        this.trackCleanupFns.push(() => {
          if (typeof track.removeEventListener === 'function') {
            track.removeEventListener('ended', onEnded)
          }
        })
      }
    }
  }

  private handleMicrophoneEnded(): void {
    if (!this.micAlive || this.canceled) return
    this.micAlive = false
    stopStreamTracks(this.micStream)
    this.micStream = null

    if (this.systemAlive) {
      this.callbacks.onSourcesChanged?.(this.activeSources)
      this.callbacks.onWarning?.(
        'Microphone disconnected. Continuing with system audio only.',
      )
      return
    }

    this.stopActiveSegmentUnexpectedly()
  }

  private handleSystemAudioEnded(): void {
    if (!this.systemAlive || this.canceled) return
    this.systemAlive = false
    stopStreamTracks(this.systemStream)
    this.systemStream = null

    if (this.micAlive) {
      this.callbacks.onSourcesChanged?.(this.activeSources)
      this.callbacks.onWarning?.(
        'System audio capture stopped. Continuing with microphone only.',
      )
      return
    }

    this.stopActiveSegmentUnexpectedly()
  }

  private stopActiveSegmentUnexpectedly(): void {
    const current = this.segments[this.segments.length - 1]?.recorder
    if (current?.state === 'recording') {
      current.stop()
    }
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
          this.releaseResources()
          this.callbacks.onUnexpectedStop()
        }
      }
    })
    recorder.start(RECORDER_CHUNK_MS)
    this.segments.push({ recorder, recorded })
  }

  private releaseResources(): void {
    // Remove ended listeners before stopping tracks so intentional stop/cancel
    // never triggers fallback warnings or unexpected-stop handling.
    const cleanups = this.trackCleanupFns
    this.trackCleanupFns = []
    for (const cleanup of cleanups) {
      cleanup()
    }

    this.micAlive = false
    this.systemAlive = false

    const tracks = new Set<MediaStreamTrack>()
    for (const stream of [
      this.micStream,
      this.systemStream,
      this.outputStream,
    ]) {
      if (!stream) continue
      for (const track of stream.getTracks()) {
        tracks.add(track)
      }
    }
    this.micStream = null
    this.systemStream = null
    this.outputStream = null
    for (const track of tracks) {
      track.stop()
    }

    for (const node of this.sourceNodes) {
      try {
        node.disconnect()
      } catch {
        // Ignore disconnect errors on shutdown.
      }
    }
    this.sourceNodes = []

    if (this.audioContext) {
      this.audioContext.onstatechange = null
      void Promise.resolve(this.audioContext.close()).catch(() => {})
      this.audioContext = null
    }
  }
}
