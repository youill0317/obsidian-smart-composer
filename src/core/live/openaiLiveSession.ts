import { requestUrl } from 'obsidian'

import {
  HistoryEntry,
  REQUEST_NOT_HEARD,
  fitLiveHistory,
  truncateToBytes,
} from '../../utils/chat/liveVoiceInstructions'
import { openMicrophone } from '../../utils/microphone'
import { createRequestError } from '../../utils/request-url'
import { LLMAPIKeyInvalidException } from '../llm/exception'

import {
  LiveVoiceCallbacks,
  LiveVoiceSession,
  LiveVoiceSessionConfig,
} from './liveVoiceTypes'
import { MIC_CONSTRAINTS } from './pcmAudioEngine'

const DEFAULT_OPENAI_BASE_URL = 'https://api.openai.com/v1'

// Limits of the history a session starts with
const MAX_HISTORY_MESSAGES = 128
const MAX_HISTORY_TOKENS = 8_192

// Transcripts carry no end-of-turn event, so a pause this long ends a message.
const TRANSCRIPT_PAUSE_MS = 1500

// An append holds up to 500 tokens, counted as one token per three UTF-8 bytes.
const MAX_APPEND_BYTES = 1500
// Where an append may end, from most to least preferred: the last line end,
// sentence end or space.
const APPEND_BOUNDARY_PATTERNS = [/[\s\S]*\n/, /[\s\S]*[.!?。]\s/, /[\s\S]*\s/]

const CLOSE_TIMEOUT_MS = 5000
const ICE_GATHERING_TIMEOUT_MS = 2000

// A delegation can arrive before its request is fully transcribed, so it waits
// for the transcript to go quiet.
const DELEGATION_MIN_WAIT_MS = 300
const DELEGATION_QUIET_MS = 700
const DELEGATION_NO_SPEECH_WAIT_MS = 3000

type OpenAILiveConfig = LiveVoiceSessionConfig & {
  instructions: string
  history: HistoryEntry[]
}

function resolveOpenAILiveSessionsUrl(baseUrl?: string): string {
  return `${(baseUrl ? baseUrl : DEFAULT_OPENAI_BASE_URL).replace(/\/+$/, '')}/live/sessions`
}

function buildOpenAILiveSessionBody({
  model,
  voice,
  instructions,
  history,
  sdp,
}: OpenAILiveConfig & { sdp: string | undefined }): Record<string, unknown> {
  const input = fitLiveHistory(
    history.slice(-MAX_HISTORY_MESSAGES),
    MAX_HISTORY_TOKENS,
  )
  return {
    session: {
      model,
      instructions,
      input: input.map(({ role, text }) => ({
        type: 'message',
        role,
        content: [
          { type: role === 'user' ? 'input_text' : 'output_text', text },
        ],
      })),
      audio: { output: { voice } },
      delegation: { type: 'client' },
      wake_policy: { type: 'speech' },
    },
    transport: { type: 'webrtc', sdp },
  }
}

/** Splits text into appends, at a line, sentence or word end when possible. */
export function splitForAppend(
  text: string,
  maxBytes = MAX_APPEND_BYTES,
): string[] {
  const encoder = new TextEncoder()
  const chunks: string[] = []
  let rest = text.trim()
  while (encoder.encode(rest).length > maxBytes) {
    const head = truncateToBytes(rest, maxBytes)
    const end = head.length
    // A boundary is used only if it keeps more than half of the chunk.
    // Otherwise the chunk is cut at the byte limit.
    const boundary = APPEND_BOUNDARY_PATTERNS.map(
      (pattern) => pattern.exec(head)?.[0].length ?? 0,
    ).find((length) => length > end / 2)
    const cut = boundary ?? end
    chunks.push(rest.slice(0, cut).trim())
    rest = rest.slice(cut).trim()
  }
  if (rest) chunks.push(rest)
  return chunks
}

type OpenAILiveEvent =
  | {
      type: 'session.input_transcript.delta' | 'session.output_transcript.delta'
      delta: string
      start_ms: number
      end_ms: number
    }
  | {
      type: 'session.delegation.created'
      offset_ms: number
      delegation: { id: string }
    }
  | { type: 'session.closed'; reason: string }
  | { type: 'error'; error: { message: string } }

type TranscriptEntry = {
  role: 'user' | 'assistant'
  startMs: number
  endMs: number
  lastDeltaAt: number
  text: string
  done: boolean
  timer: ReturnType<typeof setTimeout> | null
}

/**
 * Groups transcript fragments into messages. Both sides can speak at once, so
 * each keeps its own open message until it pauses. Messages are committed in
 * the order they were started. A user message is named by its start.
 */
export class OpenAILiveTranscriptTracker {
  private entries: TranscriptEntry[] = []
  private lastCommittedUser: TranscriptEntry | null = null
  // The user message the last delegation covered, and the end of the speech
  // it covered on the session timeline
  private delegated: { entry: TranscriptEntry; untilMs: number } | null = null
  // Set while a delegation waits for its request. What is said meanwhile can be
  // about the request, so it is committed once the delegation is known.
  private holdingUntilMs: number | null = null

  constructor(private readonly callbacks: LiveVoiceCallbacks) {}

  add(
    role: TranscriptEntry['role'],
    delta: string,
    startMs: number,
    endMs = startMs,
  ): void {
    const entry = this.getEntry(role, startMs)
    entry.text += delta
    entry.endMs = Math.max(entry.endMs, endMs)
    entry.lastDeltaAt = Date.now()
    this.emit(entry, false)

    if (entry.timer) clearTimeout(entry.timer)
    entry.timer = setTimeout(() => {
      this.finish(entry)
      if (this.holdingUntilMs === null) this.drain()
      if (role === 'assistant') this.callbacks.onStatusChange('listening')
    }, TRANSCRIPT_PAUSE_MS)
  }

  hold(untilMs: number): void {
    this.holdingUntilMs = untilMs
  }

  release(): void {
    this.holdingUntilMs = null
    this.drain()
  }

  private userBefore(untilMs: number): TranscriptEntry | undefined {
    let user = this.lastCommittedUser
    for (const entry of this.entries) {
      if (entry.startMs >= untilMs) break
      if (entry.role === 'user' && entry !== this.delegated?.entry) user = entry
    }
    if (
      !user?.text.trim() ||
      user.startMs >= untilMs ||
      user.startMs < (this.delegated?.untilMs ?? 0)
    ) {
      return
    }
    return user
  }

  lastRequestDeltaAt(untilMs: number): number | undefined {
    const user = this.userBefore(untilMs)
    if (user && user.endMs + TRANSCRIPT_PAUSE_MS >= untilMs) {
      return user.lastDeltaAt
    }
  }

  /**
   * Commits what the user said and everything before it, for a delegation of
   * the speech until untilMs. Returns the id of the user's message. What the
   * voice said after it is committed by release() once the delegation is
   * known, as it can be about the request.
   */
  flushUser(untilMs: number): string | undefined {
    const user = this.userBefore(untilMs)
    if (!user) return
    // A spoken acknowledgement can span the gap before delegation. An
    // earlier exchange, already committed or separated by a pause, cannot.
    if (
      user.endMs + TRANSCRIPT_PAUSE_MS < untilMs &&
      !this.entries.some(
        (entry) =>
          entry.role === 'assistant' &&
          entry.startMs >= user.startMs &&
          entry.startMs < untilMs &&
          entry.startMs <= user.endMs + TRANSCRIPT_PAUSE_MS &&
          entry.endMs + TRANSCRIPT_PAUSE_MS >= untilMs,
      )
    ) {
      return
    }
    const last = this.entries.indexOf(user)
    for (const entry of this.entries.splice(0, last + 1)) {
      this.finish(entry)
      this.emit(entry, true)
    }
    this.delegated = { entry: user, untilMs: Math.max(untilMs, user.endMs) }
    return String(user.startMs)
  }

  flushAll(): void {
    for (const entry of this.entries) this.finish(entry)
    this.drain()
  }

  private getEntry(
    role: TranscriptEntry['role'],
    startMs: number,
  ): TranscriptEntry {
    // Speech from before a delegation can be transcribed after it. It belongs
    // to the message that was delegated, and later speech does not.
    const { delegated } = this
    if (role === 'user' && delegated && startMs < delegated.untilMs) {
      delegated.entry.done = false
      if (!this.entries.includes(delegated.entry)) this.insert(delegated.entry)
      return delegated.entry
    }
    const boundary = this.holdingUntilMs
    const open = this.entries.find((e) => {
      if (e.role !== role || e.done || e === delegated?.entry) return false
      if (startMs > e.endMs + TRANSCRIPT_PAUSE_MS) return false
      // Speech after a pending delegation is a separate request.
      if (role !== 'user' || boundary === null) return true
      return startMs < boundary ? e.startMs < boundary : e.startMs >= boundary
    })
    if (open) return open
    const entry: TranscriptEntry = {
      role,
      startMs,
      endMs: startMs,
      lastDeltaAt: 0,
      text: '',
      done: false,
      timer: null,
    }
    this.insert(entry)
    return entry
  }

  private insert(entry: TranscriptEntry): void {
    this.entries.push(entry)
    this.entries.sort((a, b) => a.startMs - b.startMs)
  }

  private finish(entry: TranscriptEntry): void {
    if (entry.timer) clearTimeout(entry.timer)
    entry.timer = null
    entry.done = true
  }

  private drain(): void {
    while (this.entries[0]?.done) {
      const entry = this.entries.shift()
      if (entry) this.emit(entry, true)
    }
  }

  private emit(entry: TranscriptEntry, isFinal: boolean): void {
    const text = entry.text.trim()
    if (!text) return
    if (entry.role === 'user') {
      if (isFinal && entry !== this.delegated?.entry) {
        this.lastCommittedUser = entry
      }
      this.callbacks.onUserTranscript(String(entry.startMs), text, isFinal)
    } else {
      this.callbacks.onAssistantTranscript(text, isFinal)
    }
  }
}

/**
 * GPT-Live session over WebRTC. The model holds the conversation and hands
 * work to the app through `onDelegation`.
 */
export class OpenAILiveSession implements LiveVoiceSession {
  private pc: RTCPeerConnection | null = null
  private dataChannel: RTCDataChannel | null = null
  private micTrack: MediaStreamTrack | null = null
  private readonly remoteAudio = new Audio()
  private closed = false
  private serverClosed = false
  private pendingDelegation: {
    id: string
    offsetMs: number
    receivedAt: number
  } | null = null
  private delegationTimer: ReturnType<typeof setTimeout> | null = null
  private readonly transcripts: OpenAILiveTranscriptTracker

  constructor(
    private readonly config: OpenAILiveConfig,
    private readonly callbacks: LiveVoiceCallbacks,
  ) {
    this.transcripts = new OpenAILiveTranscriptTracker(callbacks)
  }

  async connect(): Promise<void> {
    try {
      const stream = await openMicrophone(MIC_CONSTRAINTS, () => this.closed)
      if (!stream) return
      const [track] = stream.getAudioTracks()
      this.micTrack = track
      track.onended = () => this.fail('The microphone was disconnected.')

      const pc = new RTCPeerConnection()
      this.pc = pc
      this.remoteAudio.autoplay = true
      pc.ontrack = (event) => {
        this.remoteAudio.srcObject = new MediaStream([event.track])
      }
      pc.onconnectionstatechange = () => {
        if (pc.connectionState === 'failed') {
          this.fail('OpenAI Live WebRTC connection failed.')
        }
      }
      pc.addTrack(track, stream)

      const dc = pc.createDataChannel('oai-events')
      this.dataChannel = dc
      // The session itself only starts once the user speaks.
      dc.onopen = () => this.callbacks.onStatusChange('listening')
      dc.onmessage = (event: MessageEvent<string>) =>
        this.handleEvent(JSON.parse(event.data) as OpenAILiveEvent)
      dc.onclose = () => this.fail('OpenAI Live data channel closed.')

      await pc.setLocalDescription(await pc.createOffer())
      await this.waitForIceGathering(pc)
      if (this.closed) return

      const response = await requestUrl({
        url: resolveOpenAILiveSessionsUrl(this.config.baseUrl),
        method: 'POST',
        contentType: 'application/json',
        headers: { Authorization: `Bearer ${this.config.apiKey}` },
        body: JSON.stringify(
          buildOpenAILiveSessionBody({
            ...this.config,
            sdp: pc.localDescription?.sdp,
          }),
        ),
        throw: false,
      })
      if (response.status >= 400) {
        const error = createRequestError('OpenAI Live session', response)
        throw response.status === 401
          ? new LLMAPIKeyInvalidException(
              `Provider ${this.config.providerId} API key is invalid.`,
              error,
            )
          : error
      }
      const { transport } = JSON.parse(response.text) as {
        transport: { sdp: string }
      }
      await pc.setRemoteDescription({ type: 'answer', sdp: transport.sdp })
    } catch (error) {
      // Stopping while connecting makes the pending step fail.
      if (this.closed) return
      this.closed = true
      this.cleanup()
      throw error
    }
  }

  setMuted(muted: boolean): void {
    if (this.micTrack) this.micTrack.enabled = !muted
  }

  answerDelegation(delegationId: string, text: string): void {
    for (const content of splitForAppend(text)) {
      this.send({
        type: 'session.commentary.append',
        delegation_id: delegationId,
        content,
      })
    }
  }

  disconnect(): void {
    if (this.closed) return
    this.closed = true
    this.transcripts.flushAll()
    this.cleanup()
    this.callbacks.onClose()
  }

  private send(event: Record<string, unknown>): void {
    this.dataChannel?.send(JSON.stringify(event))
  }

  private scheduleDelegation(): void {
    if (!this.pendingDelegation) return
    const { id, offsetMs, receivedAt } = this.pendingDelegation
    const lastDeltaAt = this.transcripts.lastRequestDeltaAt(offsetMs)
    const dueAt =
      lastDeltaAt === undefined
        ? receivedAt + DELEGATION_NO_SPEECH_WAIT_MS
        : Math.max(
            receivedAt + DELEGATION_MIN_WAIT_MS,
            lastDeltaAt + DELEGATION_QUIET_MS,
          )
    if (this.delegationTimer) clearTimeout(this.delegationTimer)
    this.delegationTimer = setTimeout(() => {
      this.pendingDelegation = null
      const utteranceId = this.transcripts.flushUser(offsetMs)
      if (!utteranceId) {
        this.answerDelegation(id, REQUEST_NOT_HEARD)
        this.transcripts.release()
        return
      }
      this.callbacks.onDelegation({ id, utteranceId })
      this.transcripts.release()
    }, dueAt - Date.now())
  }

  private fail(message: string): void {
    // The connection still reports its end after the session was stopped.
    if (this.closed) return
    this.callbacks.onError(new Error(message))
    this.disconnect()
  }

  private async waitForIceGathering(pc: RTCPeerConnection): Promise<void> {
    if (pc.iceGatheringState === 'complete') return
    // Stopping closes the connection without another event, so the wait ends by
    // itself as well.
    await Promise.race([
      new Promise<void>((resolve) => {
        pc.onicegatheringstatechange = () => {
          if (pc.iceGatheringState === 'complete') resolve()
        }
      }),
      sleep(ICE_GATHERING_TIMEOUT_MS),
    ])
  }

  private handleEvent(event: OpenAILiveEvent): void {
    switch (event.type) {
      case 'session.input_transcript.delta':
        this.transcripts.add('user', event.delta, event.start_ms, event.end_ms)
        this.scheduleDelegation()
        break
      case 'session.output_transcript.delta':
        this.callbacks.onStatusChange('speaking')
        this.transcripts.add(
          'assistant',
          event.delta,
          event.start_ms,
          event.end_ms,
        )
        break
      case 'session.delegation.created':
        // The event carries no text: the request is what was just said.
        this.pendingDelegation = {
          id: event.delegation.id,
          offsetMs: event.offset_ms,
          receivedAt: Date.now(),
        }
        this.transcripts.hold(event.offset_ms)
        this.scheduleDelegation()
        break
      case 'session.closed':
        this.serverClosed = true
        this.fail(`OpenAI Live session ended (${event.reason}).`)
        break
      case 'error':
        this.callbacks.onError(new Error(event.error.message))
        break
    }
  }

  private cleanup(): void {
    if (this.delegationTimer) clearTimeout(this.delegationTimer)
    if (this.micTrack) {
      this.micTrack.onended = null
      this.micTrack.stop()
    }
    this.remoteAudio.srcObject = null

    const { pc, dataChannel } = this
    this.dataChannel = null
    if (this.serverClosed || dataChannel?.readyState !== 'open') {
      pc?.close()
      return
    }

    // The session ends on the server once session.closed arrives.
    const timer = setTimeout(() => pc?.close(), CLOSE_TIMEOUT_MS)
    dataChannel.onmessage = (event: MessageEvent<string>) => {
      const { type } = JSON.parse(event.data) as OpenAILiveEvent
      if (type !== 'session.closed') return
      clearTimeout(timer)
      pc?.close()
    }
    dataChannel.send(JSON.stringify({ type: 'session.close' }))
  }
}
