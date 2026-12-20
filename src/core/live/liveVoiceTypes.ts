export type LiveVoiceProviderType = 'gemini' | 'openai' | 'xai'

export type LiveVoiceModelInfo = {
  id: string
  label: string
  providerType: LiveVoiceProviderType
  voices: readonly string[]
  // Input token limit, where the provider documents it
  contextWindow?: number
}

export const LIVE_VOICE_MODELS: readonly LiveVoiceModelInfo[] = [
  {
    id: 'gemini-live-1',
    label: 'Google Gemini Live 1',
    providerType: 'gemini',
    voices: ['Puck', 'Charon', 'Kore', 'Fenrir', 'Aoede'],
    contextWindow: 131_072,
  },
  {
    id: 'gpt-live-1.2',
    label: 'OpenAI GPT Live 1.2',
    providerType: 'openai',
    voices: [
      'marin',
      'aabha',
      'alloy',
      'ash',
      'bailin',
      'ballad',
      'beacon',
      'bossa',
      'cedar',
      'cinder',
      'coral',
      'delta',
      'echo',
      'gleam',
      'lino',
      'meridian',
      'nader',
      'noeul',
      'orkun',
      'quartz',
      'ripple',
      'sage',
      'sandeul',
      'senda',
      'shida',
      'shimmer',
      'stone',
      'tanyang',
      'tempo',
      'verse',
      'vesper',
      'willow',
      'yaz',
      'yomna',
    ],
  },
  {
    id: 'grok-voice-latest',
    label: 'xAI Grok Voice',
    providerType: 'xai',
    voices: ['eve', 'ara', 'rex', 'sal', 'leo'],
  },
] as const

export function getLiveVoiceModelInfo(
  modelId: string,
): LiveVoiceModelInfo | undefined {
  return LIVE_VOICE_MODELS.find((m) => m.id === modelId)
}

// For a model whose provider documents no context window. Kept small, because
// a window that is too large can make a session fail, while one that is too
// small only shortens the note and the history it starts with.
const DEFAULT_LIVE_VOICE_CONTEXT_WINDOW = 32_768

export function getLiveVoiceContextWindow(modelId: string): number {
  return (
    getLiveVoiceModelInfo(modelId)?.contextWindow ??
    DEFAULT_LIVE_VOICE_CONTEXT_WINDOW
  )
}

export function getDefaultVoiceForLiveModel(modelId: string): string {
  return getLiveVoiceModelInfo(modelId)?.voices[0] ?? ''
}

export type LiveVoiceStatus = 'idle' | 'connecting' | 'listening' | 'speaking'

export type LiveVoiceCallbacks = {
  onStatusChange: (status: LiveVoiceStatus) => void
  /**
   * What the user says in an utterance, which a session names with an id of
   * its own. A transcript can be final more than once, when the rest of the
   * utterance comes later.
   */
  onUserTranscript: (
    utteranceId: string,
    text: string,
    isFinal: boolean,
  ) => void
  /** The final transcript of a reply is empty when none of it was heard. */
  onAssistantTranscript: (text: string, isFinal: boolean) => void
  onError: (error: Error) => void
  onClose: () => void
  onDelegation: (delegation: LiveVoiceDelegation) => void
}

export type LiveVoiceDelegation = {
  id: string
  /** The utterance the request was made in */
  utteranceId: string
  /** The request in the model's words. Without it, what was said. */
  request?: string
}

/** The note the user has open */
export type LiveVoiceNote = {
  path: string
  content: string
}

export type LiveVoiceSessionConfig = {
  apiKey: string
  baseUrl?: string
  providerId: string
  model: string
  voice: string
}

export type LiveVoiceSession = {
  connect(): Promise<void>
  setMuted(muted: boolean): void
  /** For a model that reads the open note: the note has changed. */
  updateNote?(note: LiveVoiceNote | undefined): void
  /** Gives the model news of a delegation to say aloud, up to the last one. */
  answerDelegation(delegationId: string, text: string, isFinal: boolean): void
  disconnect(): void
}

// The function Gemini and Grok call to delegate a request. GPT-Live does not
// need it, because it has delegation built in.
export const DELEGATE_FUNCTION = {
  name: 'delegate_to_chat',
  description:
    "Hands a request to the chat assistant, which can search and edit the user's notes and use their tools. Also use it to correct, continue or cancel such a request.",
  parameters: {
    type: 'object',
    properties: {
      request: {
        type: 'string',
        description:
          "The user's full request in their language, understandable on its own. Keep names, quotes and conditions exactly as said.",
      },
    },
    required: ['request'],
  },
} as const

export function isNormalSocketClose(code: number): boolean {
  return code === 1000 || code === 1001
}

export function createSocketCloseError(
  label: string,
  { code, reason }: CloseEvent,
): Error {
  return new Error(
    `${label} connection closed (code ${code})${reason ? `: ${reason}` : ''}`,
  )
}
