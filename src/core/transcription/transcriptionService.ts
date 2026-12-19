import { SmartComposerSettings } from '../../settings/schema/setting.types'
import { LLMProvider } from '../../types/provider.types'
import { getVoiceProvider } from '../../utils/llm/voice-provider'
import { LLMAPIKeyNotSetException } from '../llm/exception'

import { SegmentLimit, toAudioPayload } from './audioUtils'
import { transcribeWithAzureSpeech } from './azureSpeechTranscribeClient'
import { transcribeWithGemini } from './geminiTranscribeClient'
import { transcribeWithOpenAI } from './openaiTranscribeClient'
import {
  TRANSCRIPTION_MODELS,
  TranscriptionProviderType,
} from './transcriptionTypes'
import { transcribeWithXai } from './xaiTranscribeClient'

export type TranscriptionTarget = { providerId: string; model: string }

type Recording = { segments: number; durationMs: number }

type TranscriptionProvider = Extract<
  LLMProvider,
  { type: TranscriptionProviderType }
>

// A longer recording is recorded in segments, sent one by one. The limit is
// the strictest of all providers, so a segment can be retried with any of
// them: OpenAI accepts 25 MB, which the recorder overshoots by up to a chunk.
// Google advises against synchronous requests for longer recordings, and
// converting an hour to WAV for Microsoft already takes about 0.5 GB of memory.
export const SEGMENT_LIMIT: SegmentLimit = {
  maxBytes: 24_000_000,
  maxMinutes: 60,
}

// Gemini rejects speaker diarization for longer audio.
const MAX_GEMINI_DIARIZATION_MS = 15 * 60 * 1000

/**
 * Speaker numbers restart in every segment, so speakers are told apart only
 * in a recording of one segment.
 */
export function shouldDiarize(
  type: TranscriptionProviderType,
  { segments, durationMs }: Recording,
): boolean {
  return (
    segments === 1 &&
    (type !== 'gemini' || durationMs <= MAX_GEMINI_DIARIZATION_MS)
  )
}

function resolveProvider(
  providers: LLMProvider[],
  { providerId, model }: TranscriptionTarget,
): TranscriptionProvider & { apiKey: string } {
  const type = TRANSCRIPTION_MODELS.find(
    (transcriptionModel) => transcriptionModel.id === model,
  )?.providerType
  if (!type) {
    throw new Error(`Transcription model ${model} not found`)
  }
  const provider = getVoiceProvider(providers, providerId, type)
  if (!provider.apiKey) {
    throw new LLMAPIKeyNotSetException(
      `Provider ${provider.id} API key is missing.`,
    )
  }
  return { ...provider, apiKey: provider.apiKey }
}

export class TranscriptionService {
  constructor(private readonly getSettings: () => SmartComposerSettings) {}

  /** The provider and model selected now. Throws when they cannot be used. */
  getTarget(): TranscriptionTarget {
    const { providers, transcription } = this.getSettings()
    const target = {
      providerId: transcription.providerId,
      model: transcription.model,
    }
    resolveProvider(providers, target)
    return target
  }

  /** Transcribes one segment of a recording. */
  async transcribe(
    target: TranscriptionTarget,
    segment: Blob,
    recording: Recording,
  ): Promise<string> {
    const provider = resolveProvider(this.getSettings().providers, target)
    const request = {
      providerId: provider.id,
      apiKey: provider.apiKey,
      baseUrl: provider.baseUrl,
      model: target.model,
      audio: await toAudioPayload(segment, provider.type === 'microsoft-ai'),
    }
    const diarization = shouldDiarize(provider.type, recording)
    switch (provider.type) {
      case 'gemini':
        return transcribeWithGemini({ ...request, diarization })
      case 'openai':
        return transcribeWithOpenAI(request)
      case 'xai':
        return transcribeWithXai({ ...request, diarization })
      case 'microsoft-ai':
        return transcribeWithAzureSpeech({
          ...request,
          region: provider.additionalSettings?.region,
          diarization,
        })
    }
  }
}
