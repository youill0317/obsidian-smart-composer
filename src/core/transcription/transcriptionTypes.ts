export const TRANSCRIPTION_MODELS = [
  {
    id: 'gemini-transcribe-1',
    label: 'Google Gemini Transcribe 1',
    providerType: 'gemini',
  },
  {
    id: 'MAI-Transcribe-2.5',
    label: 'Microsoft MAI-Transcribe 2.5',
    providerType: 'microsoft-ai',
  },
  {
    id: 'gpt-transcribe',
    label: 'OpenAI GPT Transcribe',
    providerType: 'openai',
  },
  {
    id: 'grok-voice-transcribe-2.0',
    label: 'xAI Grok Voice Transcribe 2.0',
    providerType: 'xai',
  },
] as const

export type TranscriptionProviderType =
  (typeof TRANSCRIPTION_MODELS)[number]['providerType']

export type AudioPayload = {
  data: ArrayBuffer
  mimeType: string
  fileName: string
}

export type TranscriptionRequest = {
  providerId: string
  apiKey: string
  baseUrl?: string
  model: string
  audio: AudioPayload
}

export type SpeakerSegment = {
  speaker?: string | number
  text: string
}

// Chinese and Japanese are written without spaces between words.
const UNSPACED_SCRIPT_PATTERN =
  /[\u3000-\u303f\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uff00-\uffef]/

function joinTranscriptText(left: string, right: string): string {
  const needsSpace =
    !UNSPACED_SCRIPT_PATTERN.test(left.slice(-1)) ||
    !UNSPACED_SCRIPT_PATTERN.test(right.charAt(0))
  return needsSpace ? `${left} ${right}` : `${left}${right}`
}

/**
 * Merges consecutive segments of the same speaker into 'Speaker N: text' lines,
 * numbering speakers in the order they first speak. Segments without a speaker
 * continue the previous line. Labels are omitted when there is only one speaker.
 */
export function mergeSpeakerSegments(segments: SpeakerSegment[]): string {
  const labels = new Map<string | number, string>()
  const lines: { label?: string; text: string }[] = []
  for (const { speaker, text } of segments) {
    if (speaker !== undefined && !labels.has(speaker)) {
      labels.set(speaker, `Speaker ${labels.size + 1}`)
    }
    const label = speaker === undefined ? undefined : labels.get(speaker)
    const last = lines[lines.length - 1]
    if (last && (!label || label === last.label)) {
      last.text = joinTranscriptText(last.text, text)
    } else {
      lines.push({ label, text })
    }
  }
  return lines
    .map(({ label, text }) =>
      label && labels.size > 1 ? `${label}: ${text}` : text,
    )
    .join('\n')
}
