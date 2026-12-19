import { requestUrl } from 'obsidian'

import { createRequestError } from '../../utils/request-url'
import { LLMAPIKeyInvalidException } from '../llm/exception'

import { multipartRequest } from './transcriptionRequest'
import {
  TranscriptionRequest,
  mergeSpeakerSegments,
} from './transcriptionTypes'

const DEFAULT_AZURE_SPEECH_REGION = 'eastus'
const API_VERSION = '2025-10-15'

type AzureTranscription = {
  combinedPhrases: { text: string }[]
  phrases: { speaker?: number; text: string }[]
}

export function parseAzureTranscription({
  combinedPhrases,
  phrases,
}: AzureTranscription): string {
  return phrases.some((phrase) => phrase.speaker !== undefined)
    ? mergeSpeakerSegments(phrases)
    : combinedPhrases.map((phrase) => phrase.text).join('\n')
}

/** Microsoft MAI-Transcribe over the Azure Speech fast transcription API. */
export async function transcribeWithAzureSpeech({
  providerId,
  apiKey,
  baseUrl,
  region,
  model,
  audio,
  diarization,
}: TranscriptionRequest & {
  region?: string
  diarization: boolean
}): Promise<string> {
  const endpoint = baseUrl
    ? baseUrl.replace(/\/+$/, '')
    : `https://${region ? region.trim() : DEFAULT_AZURE_SPEECH_REGION}.api.cognitive.microsoft.com`
  const response = await requestUrl({
    url: `${endpoint}/speechtotext/transcriptions:transcribe?api-version=${API_VERSION}`,
    method: 'POST',
    headers: { 'Ocp-Apim-Subscription-Key': apiKey },
    ...multipartRequest(
      [
        {
          name: 'definition',
          value: JSON.stringify({
            enhancedMode: {
              enabled: true,
              model,
              modelOptions: { transcribeStyle: 'clean' },
            },
            diarization: { enabled: diarization },
          }),
        },
      ],
      'audio',
      audio,
    ),
    throw: false,
  })
  if (response.status === 401) {
    throw new LLMAPIKeyInvalidException(
      `Provider ${providerId} API key is invalid.`,
      createRequestError('Microsoft transcription', response),
    )
  }
  if (response.status >= 400) {
    throw createRequestError('Microsoft transcription', response)
  }
  return parseAzureTranscription(response.json as AzureTranscription)
}
