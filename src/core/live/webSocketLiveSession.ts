import {
  LiveVoiceCallbacks,
  LiveVoiceSession,
  isNormalSocketClose,
} from './liveVoiceTypes'
import { PcmMicCapture, PcmPlaybackQueue } from './pcmAudioEngine'

export type LiveSocketTarget = { url: string; protocols?: string[] }

/**
 * A Live voice session that streams PCM audio both ways over a WebSocket.
 * Each subclass implements its provider's messages.
 */
export abstract class WebSocketLiveSession<M> implements LiveVoiceSession {
  protected playback: PcmPlaybackQueue | null = null
  private target: LiveSocketTarget | null = null
  private ws: WebSocket | null = null
  private mic: PcmMicCapture | null = null
  private closed = false
  // Set from connect() until the microphone is on
  private pendingConnect: {
    resolve: () => void
    reject: (error: Error) => void
  } | null = null
  // Messages sent while the session moves to a new connection. They go out once
  // the server has set it up.
  private waiting: string[] | null = null

  constructor(
    protected readonly callbacks: LiveVoiceCallbacks,
    private readonly sampleRates: { input: number; output: number },
  ) {}

  // Each subclass implements where its server is and how to sign in to it.
  protected abstract getSocketTarget(): Promise<LiveSocketTarget>

  // The first message on a connection, which sets up the session
  protected abstract buildSetupMessage(): Record<string, unknown>

  protected abstract buildAudioMessage(base64: string): Record<string, unknown>

  protected abstract handleMessage(message: M): void

  protected abstract createCloseError(event: CloseEvent): Error

  // Called once the microphone is on
  protected abstract handleStarted(): void

  // Passes on what was said so far, as the session ends
  protected abstract flushTranscripts(): void

  abstract answerDelegation(
    delegationId: string,
    text: string,
    isFinal: boolean,
  ): void

  async connect(): Promise<void> {
    const target = await this.getSocketTarget()
    if (this.closed) return
    this.target = target

    this.playback = new PcmPlaybackQueue(this.sampleRates.output, () =>
      this.handlePlaybackIdle(),
    )

    await new Promise<void>((resolve, reject) => {
      this.pendingConnect = { resolve, reject }
      // The URL is refused right away when it is not a WebSocket URL.
      try {
        this.openSocket(target)
      } catch (error) {
        this.fail(error as Error)
      }
    })
  }

  setMuted(muted: boolean): void {
    this.mic?.setMuted(muted)
  }

  disconnect(): void {
    if (this.closed) return
    this.closed = true
    this.flushTranscripts()
    this.cleanup()
    this.pendingConnect?.resolve()
    this.callbacks.onClose()
  }

  protected get connecting(): boolean {
    return this.pendingConnect !== null
  }

  // Called once everything queued has been played
  protected handlePlaybackIdle(): void {}

  protected fail(error: Error): void {
    // The microphone prompt can be refused after the session was stopped.
    if (this.closed) return
    if (this.pendingConnect) {
      this.closed = true
      this.cleanup()
      this.pendingConnect.reject(error)
      return
    }
    this.callbacks.onError(error)
    this.disconnect()
  }

  protected send(message: Record<string, unknown>): void {
    const data = JSON.stringify(message)
    if (this.waiting) this.waiting.push(data)
    else this.ws?.send(data)
  }

  /** Called once the server has set up the session on the connection. */
  protected handleSetupComplete(): void {
    this.waiting?.forEach((data) => this.ws?.send(data))
    this.waiting = null
    if (!this.mic) void this.startMic()
  }

  /**
   * Moves the session to a new connection, which buildSetupMessage sets up.
   * The microphone and playback go on.
   */
  protected reconnect(): void {
    const { ws, target } = this
    if (!ws || !target) return
    this.waiting = []
    ws.onmessage = null
    // A session takes one connection at a time, so the new one opens once the
    // old one is closed.
    ws.onclose = () => this.openSocket(target)
    ws.close()
  }

  private openSocket({ url, protocols }: LiveSocketTarget): void {
    const ws = new WebSocket(url, protocols)
    ws.binaryType = 'arraybuffer'
    this.ws = ws
    ws.onopen = () => ws.send(JSON.stringify(this.buildSetupMessage()))
    ws.onmessage = ({ data }: MessageEvent<string | ArrayBuffer>) => {
      // Gemini documents both text frames and JSON in binary ones.
      const json =
        typeof data === 'string' ? data : new TextDecoder().decode(data)
      this.handleMessage(JSON.parse(json) as M)
    }
    // Errors are reported from the close event that always follows, which
    // carries the code and reason.
    ws.onclose = (event) => {
      if (isNormalSocketClose(event.code) && !this.pendingConnect) {
        this.disconnect()
      } else {
        this.fail(this.createCloseError(event))
      }
    }
  }

  private async startMic(): Promise<void> {
    const mic = new PcmMicCapture(
      this.sampleRates.input,
      (audio) => this.send(this.buildAudioMessage(audio)),
      () => this.fail(new Error('The microphone was disconnected.')),
    )
    this.mic = mic
    try {
      await mic.start()
    } catch (error) {
      this.fail(error as Error)
      return
    }
    if (this.closed) return
    this.pendingConnect?.resolve()
    this.pendingConnect = null
    this.handleStarted()
  }

  private cleanup(): void {
    this.mic?.stop()
    this.playback?.close()
    if (this.ws) {
      // Both can still arrive while the socket closes.
      this.ws.onmessage = null
      this.ws.onclose = null
      this.ws.close()
      this.ws = null
    }
  }
}
