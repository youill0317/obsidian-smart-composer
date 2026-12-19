import { requestUrl } from 'obsidian'

import {
  HistoryEntry,
  buildLiveVoiceInstructions,
  fitLiveHistory,
  formatLiveHistory,
} from '../../utils/chat/liveVoiceInstructions'
import { createRequestError } from '../../utils/request-url'
import { LLMAPIKeyInvalidException } from '../llm/exception'

import {
  DELEGATE_FUNCTION,
  LiveVoiceCallbacks,
  LiveVoiceNote,
  LiveVoiceSession,
  LiveVoiceSessionConfig,
  createSocketCloseError,
  getLiveVoiceContextWindow,
} from './liveVoiceTypes'
import { LiveSocketTarget, WebSocketLiveSession } from './webSocketLiveSession'

const DEFAULT_XAI_BASE_URL = 'https://api.x.ai/v1'
const XAI_SAMPLE_RATE = 24000

// Share of the context window the instructions may fill. The rest holds what
// is said during the session. The conversation so far takes half of it, and
// the rules with the open note the other half.
const INSTRUCTIONS_CONTEXT_SHARE = 0.7

type XaiRealtimeConfig = LiveVoiceSessionConfig & {
  systemPrompt: string
  note: LiveVoiceNote | undefined
  history: HistoryEntry[]
}

function buildXaiSessionUpdateMessage(
  { voice }: XaiRealtimeConfig,
  instructions: string,
): Record<string, unknown> {
  return {
    type: 'session.update',
    session: {
      voice,
      instructions,
      turn_detection: { type: 'server_vad' },
      tools: [{ type: 'function', ...DELEGATE_FUNCTION }],
      audio: {
        input: {
          format: { type: 'audio/pcm', rate: XAI_SAMPLE_RATE },
          transcription: { model: 'grok-transcribe' },
        },
        output: { format: { type: 'audio/pcm', rate: XAI_SAMPLE_RATE } },
      },
    },
  }
}

/** A function takes one output, so a later outcome is sent as a message. */
function buildXaiOutcomeMessage(text: string): Record<string, unknown> {
  return {
    type: 'conversation.item.create',
    item: {
      type: 'message',
      role: 'user',
      content: [
        { type: 'input_text', text: `<chat_outcome>${text}</chat_outcome>` },
      ],
    },
  }
}

// https://docs.x.ai/voice-realtime.ws.json
type XaiRealtimeEvent =
  | { type: 'session.updated' }
  | { type: 'input_audio_buffer.speech_started'; item_id: string }
  | {
      type:
        | 'conversation.item.input_audio_transcription.updated'
        | 'conversation.item.input_audio_transcription.completed'
      item_id: string
      transcript: string
    }
  | { type: 'conversation.item.truncated'; transcript: string }
  | { type: 'response.created'; response: { id: string } }
  | {
      type: 'response.output_audio.delta'
      response_id: string
      item_id: string
      content_index: number
      delta: string
    }
  | {
      type: 'response.output_audio_transcript.delta'
      response_id: string
      delta: string
    }
  | {
      type: 'response.function_call_arguments.done'
      response_id: string
      call_id: string
      arguments: string
    }
  | {
      type: 'response.done'
      response: { id: string; status: 'completed' | 'cancelled' | 'incomplete' }
    }
  | { type: 'error'; error: { message: string } }

type XaiFunctionCall = Extract<
  XaiRealtimeEvent,
  { type: 'response.function_call_arguments.done' }
>

function parseRequest({ arguments: args }: XaiFunctionCall): string {
  try {
    return (JSON.parse(args) as { request?: string }).request?.trim() ?? ''
  } catch {
    // The model writes the arguments, and not always as valid JSON.
    return ''
  }
}

export class XaiRealtimeSession
  extends WebSocketLiveSession<XaiRealtimeEvent>
  implements LiveVoiceSession
{
  // Tokens for each half of the instructions
  private readonly maxPartTokens: number
  // The conversation so far, built once and kept in the instructions
  private readonly history: string
  private instructions: string
  private sentInstructions: string

  /*
   * A turn goes through these events, and the fields below follow them:
   * 1. input_audio_buffer.speech_started: the user speaks. Sets userTurn and
   *    turnItemId, and cuts the reply being spoken where playback stopped.
   *    conversation.item.truncated then passes on what was heard of it.
   * 2. input_audio_transcription.updated / .completed: fill userBuffer and
   *    pass the transcript on, named by the user item.
   * 3. response.created: the reply begins. Sets responding, responseId and
   *    answeredItemId, the user item it answers.
   * 4. output_audio.delta / output_audio_transcript.delta: the reply is
   *    spoken. Sets spokeInResponse and spokenItem, and fills assistantBuffer.
   * 5. function_call_arguments.done: collected in calls.
   * 6. response.done: hands the calls on as a delegation made in
   *    answeredItemId, then ends the reply.
   * 7. handleIdle: once neither side speaks, passes the reply on, sends the
   *    waiting outcomes and asks for a reply when needsResponse is set.
   */
  private userBuffer = { itemId: '', text: '' }
  private assistantBuffer = ''
  // The reply item being played, and how much of its audio was queued
  private spokenItem: {
    id: string
    contentIndex: number
    queuedMs: number
  } | null = null
  // From the moment the user starts speaking until the reply begins.
  private userTurn = false
  private turnItemId = ''

  private responding = false
  // Null once the user interrupted the response; what is left of it is ignored.
  private responseId: string | null = null
  private answeredItemId = ''
  private spokeInResponse = false
  private needsResponse = false
  private calls: XaiFunctionCall[] = []
  private outcomes: { id: string; text: string; isFinal: boolean }[] = []

  constructor(
    private readonly config: XaiRealtimeConfig,
    callbacks: LiveVoiceCallbacks,
  ) {
    super(callbacks, { input: XAI_SAMPLE_RATE, output: XAI_SAMPLE_RATE })
    this.maxPartTokens =
      (getLiveVoiceContextWindow(config.model) * INSTRUCTIONS_CONTEXT_SHARE) / 2
    this.history = formatLiveHistory(
      fitLiveHistory(config.history, this.maxPartTokens),
    )
    this.instructions = this.buildInstructions(config.note)
    this.sentInstructions = this.instructions
  }

  // Sent when the user starts speaking, so edits between turns cost one update.
  updateNote(note: LiveVoiceNote | undefined): void {
    this.instructions = this.buildInstructions(note)
  }

  answerDelegation(delegationId: string, text: string, isFinal: boolean): void {
    this.outcomes = this.outcomes.filter(({ id }) => id !== delegationId)
    this.outcomes.push({ id: delegationId, text, isFinal })
    this.handleIdle()
  }

  protected async getSocketTarget(): Promise<LiveSocketTarget> {
    const baseUrl = (
      this.config.baseUrl ? this.config.baseUrl : DEFAULT_XAI_BASE_URL
    ).replace(/\/+$/, '')
    const token = await this.requestToken(baseUrl)
    return {
      url: `${baseUrl.replace(/^http/, 'ws')}/realtime?model=${this.config.model}`,
      protocols: [`xai-client-secret.${token}`],
    }
  }

  protected buildSetupMessage(): Record<string, unknown> {
    return buildXaiSessionUpdateMessage(this.config, this.sentInstructions)
  }

  protected buildAudioMessage(audio: string): Record<string, unknown> {
    return { type: 'input_audio_buffer.append', audio }
  }

  protected createCloseError(event: CloseEvent): Error {
    return createSocketCloseError('xAI Realtime', event)
  }

  protected handleStarted(): void {
    this.callbacks.onStatusChange('listening')
  }

  protected flushTranscripts(): void {
    this.flushUserBuffer()
    this.flushAssistantBuffer()
  }

  protected handlePlaybackIdle(): void {
    this.handleIdle()
  }

  private buildInstructions(note: LiveVoiceNote | undefined): string {
    return [
      buildLiveVoiceInstructions({
        systemPrompt: this.config.systemPrompt,
        note,
        maxTokens: this.maxPartTokens,
      }),
      this.history,
    ]
      .filter(Boolean)
      .join('\n\n')
  }

  private async requestToken(baseUrl: string): Promise<string> {
    const response = await requestUrl({
      url: `${baseUrl}/realtime/client_secrets`,
      method: 'POST',
      contentType: 'application/json',
      headers: { Authorization: `Bearer ${this.config.apiKey}` },
      body: JSON.stringify({}),
      throw: false,
    })
    if (response.status >= 400) {
      const error = createRequestError('xAI Realtime token', response)
      // xAI answers a wrong key with HTTP 400.
      const isInvalidApiKey =
        response.status === 401 ||
        error.message.includes('Incorrect API key provided')
      throw isInvalidApiKey
        ? new LLMAPIKeyInvalidException(
            `Provider ${this.config.providerId} API key is invalid.`,
            error,
          )
        : error
    }
    return (JSON.parse(response.text) as { value: string }).value
  }

  private sendPendingInstructions(): void {
    if (this.instructions === this.sentInstructions) return
    this.sentInstructions = this.instructions
    this.send({
      type: 'session.update',
      session: { instructions: this.instructions },
    })
  }

  // Outcomes wait until neither side is speaking, or they would overlap.
  private handleIdle(): void {
    if (this.responding || this.userTurn || this.playback?.isPlaying) return
    // The reply was heard to the end. It is passed on after its function calls
    // were handed on, because a reply that delegated is a relay and stays out
    // of the chat.
    this.flushAssistantBuffer()
    this.callbacks.onStatusChange('listening')
    if (this.outcomes.length === 0 && !this.needsResponse) return
    for (const { text } of this.outcomes) {
      this.send(buildXaiOutcomeMessage(text))
    }
    this.outcomes = []
    this.needsResponse = false
    this.responding = true
    this.send({ type: 'response.create' })
  }

  private handleFunctionCalls(calls: XaiFunctionCall[]): void {
    // The user may already be speaking again, so the buffer can hold newer
    // speech. Flush it only when it holds the request these calls answer.
    if (this.userBuffer.itemId === this.answeredItemId) this.flushUserBuffer()

    for (const { call_id } of calls) {
      this.send({
        type: 'conversation.item.create',
        item: {
          type: 'function_call_output',
          call_id,
          output: JSON.stringify({
            status: 'started',
            outcome: 'Arrives later from the app in <chat_outcome> tags.',
          }),
        },
      })
    }
    // Ask for a reply so the model says it is on the request, unless it already
    // said something in this response.
    if (!this.spokeInResponse) this.needsResponse = true
    // This request replaces one that still waits for the user.
    this.outcomes = this.outcomes.filter(({ isFinal }) => isFinal)
    this.callbacks.onDelegation({
      id: calls[calls.length - 1].call_id,
      utteranceId: this.answeredItemId,
      request: calls.map(parseRequest).filter(Boolean).join('\n'),
    })
  }

  private flushUserBuffer(): void {
    const { itemId, text } = this.userBuffer
    this.userBuffer.text = ''
    if (text) this.callbacks.onUserTranscript(itemId, text, true)
  }

  private flushAssistantBuffer(): void {
    const text = this.assistantBuffer.trim()
    this.assistantBuffer = ''
    this.spokenItem = null
    if (text) this.callbacks.onAssistantTranscript(text, true)
  }

  /**
   * Stops the reply being spoken. The server keeps the part that was played
   * and sends its transcript, which takes the place of the reply's.
   */
  private interruptReply(): void {
    const unplayedMs = this.playback?.clear() ?? 0
    const item = this.spokenItem
    const shown = this.assistantBuffer.trim()
    this.spokenItem = null
    this.assistantBuffer = ''
    if (!item) {
      // Its transcript came before any of its audio, so none of it was heard.
      if (shown) this.callbacks.onAssistantTranscript('', true)
      return
    }
    this.send({
      type: 'conversation.item.truncate',
      item_id: item.id,
      content_index: item.contentIndex,
      // Whole ms, within what was played
      audio_end_ms: Math.max(0, Math.floor(item.queuedMs - unplayedMs)),
    })
  }

  protected handleMessage(event: XaiRealtimeEvent): void {
    switch (event.type) {
      case 'session.updated':
        // Later updates of the instructions are confirmed the same way.
        this.handleSetupComplete()
        break
      case 'input_audio_buffer.speech_started':
        this.sendPendingInstructions()
        this.userTurn = true
        this.turnItemId = event.item_id
        this.responding = false
        this.responseId = null
        this.interruptReply()
        this.callbacks.onStatusChange('listening')
        break
      case 'conversation.item.input_audio_transcription.updated':
      case 'conversation.item.input_audio_transcription.completed': {
        const text = event.transcript.trim()
        if (
          event.type === 'conversation.item.input_audio_transcription.completed'
        ) {
          if (event.item_id === this.userBuffer.itemId) {
            this.userBuffer.text = ''
          }
          if (text) this.callbacks.onUserTranscript(event.item_id, text, true)
        } else {
          // Each update carries the whole transcript so far.
          this.userBuffer = { itemId: event.item_id, text }
          if (text) this.callbacks.onUserTranscript(event.item_id, text, false)
        }
        break
      }
      case 'response.created':
        this.userTurn = false
        this.responding = true
        this.responseId = event.response.id
        this.answeredItemId = this.turnItemId
        this.spokeInResponse = false
        this.needsResponse = false
        break
      case 'response.output_audio.delta':
        if (event.response_id !== this.responseId) break
        this.callbacks.onStatusChange('speaking')
        this.spokeInResponse = true
        if (this.spokenItem?.id !== event.item_id) {
          this.spokenItem = {
            id: event.item_id,
            contentIndex: event.content_index,
            queuedMs: 0,
          }
        }
        this.spokenItem.queuedMs += this.playback?.enqueue(event.delta) ?? 0
        break
      case 'response.output_audio_transcript.delta':
        if (event.response_id !== this.responseId) break
        this.callbacks.onStatusChange('speaking')
        this.assistantBuffer += event.delta
        this.callbacks.onAssistantTranscript(this.assistantBuffer.trim(), false)
        break
      case 'conversation.item.truncated':
        // What was heard of the interrupted reply. Passed on even when empty,
        // as it ends the reply.
        this.callbacks.onAssistantTranscript(event.transcript.trim(), true)
        break
      case 'response.function_call_arguments.done':
        this.calls.push(event)
        break
      case 'response.done': {
        const { id, status } = event.response
        const calls = this.calls.filter((call) => call.response_id === id)
        this.calls = []
        if (status === 'completed' && calls.length > 0) {
          this.handleFunctionCalls(calls)
        }
        if (id !== this.responseId) break
        this.responding = false
        this.handleIdle()
        break
      }
      case 'error': {
        const error = new Error(event.error.message)
        if (this.connecting) this.fail(error)
        else this.callbacks.onError(error)
        break
      }
    }
  }
}
