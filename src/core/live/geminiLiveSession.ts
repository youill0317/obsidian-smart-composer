import {
  HistoryEntry,
  buildLiveVoiceInstructions,
  fitLiveHistory,
  formatLiveHistory,
} from '../../utils/chat/liveVoiceInstructions'
import { generateUuid } from '../../utils/common/uuid'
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

const DEFAULT_GEMINI_BASE_URL = 'https://generativelanguage.googleapis.com'
const GEMINI_INPUT_SAMPLE_RATE = 16000
const GEMINI_OUTPUT_SAMPLE_RATE = 24000

// By default the sliding window compresses the context once it reaches 80% of
// the context window, down to half of that, and keeps the instructions.
const COMPRESSION_TRIGGER_SHARE = 0.8
const COMPRESSION_TARGET_SHARE = COMPRESSION_TRIGGER_SHARE / 2
// How long before its end a closing connection is left anyway
const GO_AWAY_MARGIN_MS = 5000

function resolveGeminiLiveWsUrl(apiKey: string, baseUrl?: string): string {
  const wsBase = (baseUrl ? baseUrl : DEFAULT_GEMINI_BASE_URL)
    .replace(/\/+$/, '')
    .replace(/^http/, 'ws')
  return `${wsBase}/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent?key=${encodeURIComponent(apiKey)}`
}

type GeminiLiveConfig = LiveVoiceSessionConfig & {
  systemPrompt: string
  note: LiveVoiceNote | undefined
  history: HistoryEntry[]
}

function buildGeminiLiveSetupMessage(
  { model, voice }: GeminiLiveConfig,
  systemInstruction: string,
  resumeHandle: string | null,
): Record<string, unknown> {
  const { parameters, ...declaration } = DELEGATE_FUNCTION
  return {
    setup: {
      model: `models/${model}`,
      generationConfig: {
        responseModalities: ['AUDIO'],
        speechConfig: {
          voiceConfig: { prebuiltVoiceConfig: { voiceName: voice } },
        },
      },
      inputAudioTranscription: {},
      outputAudioTranscription: {},
      contextWindowCompression: { slidingWindow: {} },
      // The server ends a connection after a while. The session goes on in a
      // new one, resumed from a handle.
      sessionResumption: resumeHandle ? { handle: resumeHandle } : {},
      tools: [
        {
          functionDeclarations: [
            { ...declaration, parametersJsonSchema: parameters },
          ],
        },
      ],
      systemInstruction: { parts: [{ text: systemInstruction }] },
    },
  }
}

type GeminiLiveFunctionCall = { id: string; args?: { request?: string } }

type Utterance = { id: string; text: string; isFinal: boolean }

type GeminiLiveMessage = {
  setupComplete?: unknown
  serverContent?: {
    interrupted?: boolean
    turnComplete?: boolean
    inputTranscription?: { text?: string }
    outputTranscription?: { text?: string }
    modelTurn?: { parts?: { inlineData?: { data: string } }[] }
  }
  toolCall?: { functionCalls: GeminiLiveFunctionCall[] }
  sessionResumptionUpdate?: { newHandle?: string; resumable?: boolean }
  goAway?: { timeLeft: string }
}

export class GeminiLiveSession
  extends WebSocketLiveSession<GeminiLiveMessage>
  implements LiveVoiceSession
{
  // Tokens that the instructions and the conversation so far may take each:
  // half of what compression keeps. The instructions always stay, so the other
  // half is left to what is said in the session.
  private readonly maxStartTokens: number
  // The conversation so far, sent when the session is first set up. A resumed
  // session keeps it.
  private history: string
  // The user's turn. A call made from it does not end it, and its transcript
  // can go on after the call.
  private utterance: Utterance | null = null
  private assistantBuffer = ''
  private assistantStarted = false
  private instructions: string
  private sentInstructions: string
  private openCallId: string | null = null
  // The handle to resume the session from. Null while a reply or function call
  // runs, which a resumed session would lose.
  private resumeHandle: string | null = null
  // The connection closes soon, so the session moves to a new one once it can
  // be resumed between turns.
  private goingAway = false
  private goAwayTimer: ReturnType<typeof setTimeout> | null = null

  constructor(
    private readonly config: GeminiLiveConfig,
    callbacks: LiveVoiceCallbacks,
  ) {
    super(callbacks, {
      input: GEMINI_INPUT_SAMPLE_RATE,
      output: GEMINI_OUTPUT_SAMPLE_RATE,
    })
    this.maxStartTokens =
      (getLiveVoiceContextWindow(config.model) * COMPRESSION_TARGET_SHARE) / 2
    this.history = formatLiveHistory(
      fitLiveHistory(config.history, this.maxStartTokens),
    )
    this.instructions = this.buildInstructions(config.note)
    this.sentInstructions = this.instructions
  }

  setMuted(muted: boolean): void {
    super.setMuted(muted)
    if (muted) this.send({ realtimeInput: { audioStreamEnd: true } })
  }

  disconnect(): void {
    if (this.goAwayTimer) clearTimeout(this.goAwayTimer)
    super.disconnect()
  }

  updateNote(note: LiveVoiceNote | undefined): void {
    this.instructions = this.buildInstructions(note)
    this.sendPendingInstructions()
  }

  answerDelegation(delegationId: string, text: string, isFinal: boolean): void {
    if (this.openCallId !== delegationId) return
    if (isFinal) this.openCallId = null
    this.sendFunctionResponse({
      id: delegationId,
      response: { status: isFinal ? 'finished' : 'waiting', outcome: text },
      willContinue: !isFinal,
      scheduling: 'WHEN_IDLE',
    })
  }

  protected async getSocketTarget(): Promise<LiveSocketTarget> {
    return {
      url: resolveGeminiLiveWsUrl(this.config.apiKey, this.config.baseUrl),
    }
  }

  protected buildSetupMessage(): Record<string, unknown> {
    return buildGeminiLiveSetupMessage(
      this.config,
      this.sentInstructions,
      this.resumeHandle,
    )
  }

  protected buildAudioMessage(data: string): Record<string, unknown> {
    return {
      realtimeInput: {
        audio: { data, mimeType: `audio/pcm;rate=${GEMINI_INPUT_SAMPLE_RATE}` },
      },
    }
  }

  protected createCloseError(event: CloseEvent): Error {
    const error = createSocketCloseError('Gemini Live', event)
    // The close code of an invalid key covers other errors as well.
    const isInvalidApiKey =
      event.reason.includes('API_KEY_INVALID') ||
      event.reason.includes('API key not valid')
    return isInvalidApiKey
      ? new LLMAPIKeyInvalidException(
          `Provider ${this.config.providerId} API key is invalid.`,
          error,
        )
      : error
  }

  protected handleStarted(): void {
    this.sendPendingInstructions()
    this.callbacks.onStatusChange('listening')
  }

  protected flushTranscripts(): void {
    this.flushAll()
  }

  private buildInstructions(note: LiveVoiceNote | undefined): string {
    return buildLiveVoiceInstructions({
      systemPrompt: this.config.systemPrompt,
      note,
      maxTokens: this.maxStartTokens,
    })
  }

  /** A call takes any number of responses, until one that does not continue. */
  private sendFunctionResponse(response: {
    id: string
    response: Record<string, string>
    willContinue: boolean
    scheduling: 'SILENT' | 'WHEN_IDLE'
  }): void {
    this.send({
      toolResponse: {
        functionResponses: [{ ...response, name: DELEGATE_FUNCTION.name }],
      },
    })
  }

  // The conversation so far goes into the context, where compression drops it
  // before what is said in the session, and not into the instructions, which
  // compression keeps. gemini-live-1 takes only user turns here, and a turn
  // that is not complete asks for no reply.
  private sendHistory(): void {
    if (!this.history) return
    this.send({
      clientContent: {
        turns: [{ role: 'user', parts: [{ text: this.history }] }],
        turnComplete: false,
      },
    })
    this.history = ''
  }

  // Instructions are sent right away, or after the current reply if the model
  // is speaking.
  private sendPendingInstructions(): void {
    if (
      this.connecting ||
      this.assistantStarted ||
      this.instructions === this.sentInstructions
    ) {
      return
    }
    this.sentInstructions = this.instructions
    this.send({
      contextUpdate: {
        systemInstruction: { parts: [{ text: this.instructions }] },
      },
    })
  }

  private handleFunctionCalls(calls: GeminiLiveFunctionCall[]): void {
    // A call can come before the transcript of its turn, which then joins it.
    const utterance = this.getUtterance()
    this.finishUtterance()

    // One request runs at a time. A new one carries the earlier ones along.
    const { id: lastId } = calls[calls.length - 1]
    const replaced = calls.slice(0, -1).map(({ id }) => id)
    if (this.openCallId) replaced.unshift(this.openCallId)
    for (const id of replaced) {
      this.sendFunctionResponse({
        id,
        response: { status: 'replaced by a later request' },
        willContinue: false,
        scheduling: 'SILENT',
      })
    }
    this.openCallId = lastId
    this.sendFunctionResponse({
      id: lastId,
      response: { status: 'started' },
      willContinue: true,
      scheduling: 'SILENT',
    })
    this.callbacks.onDelegation({
      id: lastId,
      utteranceId: utterance.id,
      request: calls
        .map(({ args }) => args?.request?.trim())
        .filter(Boolean)
        .join('\n'),
    })
  }

  protected handleMessage({
    setupComplete,
    serverContent,
    toolCall,
    sessionResumptionUpdate,
    goAway,
  }: GeminiLiveMessage): void {
    if (setupComplete) {
      this.sendHistory()
      this.handleSetupComplete()
    }

    if (serverContent?.interrupted) {
      this.playback?.clear()
      // Without reply output the speech being transcribed is the interrupting
      // utterance itself, so keep it open.
      if (this.assistantStarted) this.flushAll()
      this.callbacks.onStatusChange('listening')
    }

    const heard = serverContent?.inputTranscription?.text
    if (heard) {
      const utterance = this.getUtterance()
      utterance.text += heard
      utterance.isFinal = false
      const text = utterance.text.trim()
      if (text) this.callbacks.onUserTranscript(utterance.id, text, false)
    }

    for (const { inlineData } of serverContent?.modelTurn?.parts ?? []) {
      if (!inlineData) continue
      this.assistantStarted = true
      this.callbacks.onStatusChange('speaking')
      this.playback?.enqueue(inlineData.data)
    }

    const said = serverContent?.outputTranscription?.text
    if (said) {
      this.assistantStarted = true
      this.callbacks.onStatusChange('speaking')
      this.assistantBuffer += said
      this.callbacks.onAssistantTranscript(this.assistantBuffer.trim(), false)
    }

    if (toolCall) this.handleFunctionCalls(toolCall.functionCalls)

    if (serverContent?.turnComplete) {
      this.flushAll()
      this.sendPendingInstructions()
      this.callbacks.onStatusChange('listening')
    }

    if (sessionResumptionUpdate) {
      const { resumable, newHandle } = sessionResumptionUpdate
      this.resumeHandle = resumable && newHandle ? newHandle : null
    }
    if (goAway) {
      this.goingAway = true
      // A transcript that comes late can make a turn look open until the
      // connection ends.
      if (this.goAwayTimer) clearTimeout(this.goAwayTimer)
      this.goAwayTimer = setTimeout(
        () => this.moveConnection(),
        parseFloat(goAway.timeLeft) * 1000 - GO_AWAY_MARGIN_MS,
      )
    }
    // What the old connection still sends is dropped, so a turn in progress
    // finishes there first.
    if (!this.utterance && !this.assistantStarted) this.moveConnection()
  }

  private moveConnection(): void {
    if (!this.goingAway || !this.resumeHandle) return
    this.goingAway = false
    this.reconnect()
  }

  private getUtterance(): Utterance {
    return (this.utterance ??= { id: generateUuid(), text: '', isFinal: false })
  }

  /** Passes on what the user said in the turn so far as final. */
  private finishUtterance(): void {
    const { utterance } = this
    if (!utterance || utterance.isFinal) return
    utterance.isFinal = true
    const text = utterance.text.trim()
    if (text) this.callbacks.onUserTranscript(utterance.id, text, true)
  }

  private flushAll(): void {
    this.assistantStarted = false
    this.finishUtterance()
    this.utterance = null
    const text = this.assistantBuffer.trim()
    this.assistantBuffer = ''
    if (text) this.callbacks.onAssistantTranscript(text, true)
  }
}
