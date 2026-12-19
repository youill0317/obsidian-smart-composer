import { arrayBufferToBase64, requestUrl } from 'obsidian'

import { createRequestError } from '../../utils/request-url'
import { LLMAPIKeyInvalidException } from '../llm/exception'

import {
  TranscriptionRequest,
  mergeSpeakerSegments,
} from './transcriptionTypes'

type GeminiInteraction = {
  status: string
  errors?: { message?: string }[]
  steps?: {
    content?: {
      text?: string
      annotations?: { type: string; text?: string; speaker?: string }[]
    }[]
  }[]
}

export function parseGeminiTranscription({
  status,
  errors,
  steps = [],
}: GeminiInteraction): string {
  if (status !== 'completed') {
    throw new Error(
      errors?.[0]?.message ?? `Gemini transcription ended as "${status}".`,
    )
  }
  const contents = steps.flatMap((step) => step.content ?? [])
  // Without timestamps, each word_info annotation spans a whole segment.
  const segments = contents
    .flatMap((content) => content.annotations ?? [])
    .filter((annotation) => annotation.type === 'word_info')
    .map(({ speaker, text = '' }) => ({ speaker, text }))
  return segments.some((segment) => segment.speaker)
    ? mergeSpeakerSegments(segments)
    : contents.map((content) => content.text ?? '').join('\n')
}

export async function transcribeWithGemini({
  providerId,
  apiKey,
  baseUrl,
  model,
  audio,
  diarization,
}: TranscriptionRequest & { diarization: boolean }): Promise<string> {
  const response = await requestUrl({
    url: `${baseUrl ? baseUrl.replace(/\/+$/, '') : 'https://generativelanguage.googleapis.com'}/v1beta/interactions`,
    method: 'POST',
    contentType: 'application/json',
    headers: { 'x-goog-api-key': apiKey },
    body: JSON.stringify({
      model,
      store: false,
      input: [
        {
          type: 'audio',
          data: arrayBufferToBase64(audio.data),
          mime_type: audio.mimeType,
        },
      ],
      generation_config: {
        transcription_config: {
          // Smart mode follows spoken editing commands, so a recording stays
          // verbatim.
          mode: {
            type: 'verbatim',
            ...(diarization && { diarization_mode: 'speaker' }),
          },
        },
      },
    }),
    throw: false,
  })
  if (response.status >= 400) {
    const error = createRequestError('Gemini transcription', response)
    const isInvalidApiKey =
      error.message.includes('API_KEY_INVALID') ||
      error.message.includes('API key not valid')
    if (isInvalidApiKey) {
      throw new LLMAPIKeyInvalidException(
        `Provider ${providerId} API key is invalid.`,
        error,
      )
    }
    throw error
  }
  return parseGeminiTranscription(response.json as GeminiInteraction)
}
