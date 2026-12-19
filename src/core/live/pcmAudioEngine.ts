import { arrayBufferToBase64, base64ToArrayBuffer } from 'obsidian'

import { openMicrophone } from '../../utils/microphone'

export const MIC_CONSTRAINTS: MediaStreamConstraints = {
  audio: {
    echoCancellation: true,
    noiseSuppression: true,
    autoGainControl: true,
    channelCount: 1,
  },
}

const WORKLET_PROCESSOR_NAME = 'smtcmp-pcm-capture'
// A multiple of the 128 samples a worklet gets at a time, and within the 20 to
// 40 ms that Gemini recommends.
const WORKLET_CHUNK_SAMPLES = 512
const WORKLET_CODE = `
class SmtcmpPcmCaptureProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.chunk = new Int16Array(${WORKLET_CHUNK_SAMPLES});
    this.offset = 0;
  }
  process([[channel]]) {
    // A source that is not running has no channel.
    if (!channel) return true;
    for (const sample of channel) {
      this.chunk[this.offset++] = Math.max(-1, Math.min(1, sample)) * 0x7fff;
    }
    if (this.offset === this.chunk.length) {
      this.port.postMessage(this.chunk.buffer);
      this.offset = 0;
    }
    return true;
  }
}
registerProcessor('${WORKLET_PROCESSOR_NAME}', SmtcmpPcmCaptureProcessor);
`

/** Captures the microphone as base64 PCM16 chunks. */
export class PcmMicCapture {
  private audioContext: AudioContext | null = null
  private track: MediaStreamTrack | null = null
  private stopped = false

  constructor(
    private readonly sampleRate: number,
    private readonly onChunk: (base64: string) => void,
    private readonly onEnded: () => void,
  ) {}

  setMuted(muted: boolean): void {
    if (this.track) this.track.enabled = !muted
  }

  async start(): Promise<void> {
    const stream = await openMicrophone(MIC_CONSTRAINTS, () => this.stopped)
    if (!stream) return
    const [track] = stream.getAudioTracks()
    this.track = track
    track.onended = this.onEnded

    const audioContext = new AudioContext({ sampleRate: this.sampleRate })
    this.audioContext = audioContext
    // iOS suspends a context that was not created in a click.
    await audioContext.resume()
    const moduleUrl = URL.createObjectURL(
      new Blob([WORKLET_CODE], { type: 'application/javascript' }),
    )
    await audioContext.audioWorklet.addModule(moduleUrl)
    URL.revokeObjectURL(moduleUrl)
    if (this.stopped) return

    const worklet = new AudioWorkletNode(audioContext, WORKLET_PROCESSOR_NAME)
    worklet.port.onmessage = (event: MessageEvent<ArrayBuffer>) =>
      this.onChunk(arrayBufferToBase64(event.data))
    // The worklet writes no output, so nothing of this is heard.
    audioContext
      .createMediaStreamSource(stream)
      .connect(worklet)
      .connect(audioContext.destination)
  }

  stop(): void {
    this.stopped = true
    if (this.track) {
      this.track.onended = null
      this.track.stop()
    }
    void this.audioContext?.close()
  }
}

/** Plays base64 PCM16 chunks one after another. */
export class PcmPlaybackQueue {
  private readonly audioContext: AudioContext
  private readonly activeNodes = new Set<AudioBufferSourceNode>()
  private nextStartTime = 0

  constructor(
    sampleRate: number,
    private readonly onIdle: () => void,
  ) {
    this.audioContext = new AudioContext({ sampleRate })
  }

  get isPlaying(): boolean {
    return this.activeNodes.size > 0
  }

  /** Queues a chunk. Returns its length in ms. */
  enqueue(base64: string): number {
    const ctx = this.audioContext
    // iOS suspends a context that was not created in a click.
    if (ctx.state === 'suspended') void ctx.resume()

    const samples = new Int16Array(base64ToArrayBuffer(base64))
    const buffer = ctx.createBuffer(1, samples.length, ctx.sampleRate)
    const channel = buffer.getChannelData(0)
    samples.forEach((sample, i) => {
      channel[i] = sample / 0x8000
    })

    const source = ctx.createBufferSource()
    source.buffer = buffer
    source.connect(ctx.destination)
    this.activeNodes.add(source)
    source.onended = () => {
      this.activeNodes.delete(source)
      if (!this.isPlaying) this.onIdle()
    }
    const startAt = Math.max(ctx.currentTime, this.nextStartTime)
    this.nextStartTime = startAt + buffer.duration
    source.start(startAt)
    return buffer.duration * 1000
  }

  /** Stops playback. Returns how many ms of the queued audio were not played. */
  clear(): number {
    // Chunks are scheduled back to back from the last gap, so what is left to
    // play ends at nextStartTime.
    const unplayedMs =
      Math.max(0, this.nextStartTime - this.audioContext.currentTime) * 1000
    for (const node of this.activeNodes) {
      node.onended = null
      node.stop()
    }
    this.activeNodes.clear()
    this.nextStartTime = 0
    return unplayedMs
  }

  close(): void {
    this.clear()
    void this.audioContext.close()
  }
}
