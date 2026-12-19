import { requestUrl } from 'obsidian'

import { createRequestError } from '../../utils/request-url'
import { LLMAPIKeyInvalidException } from '../llm/exception'

import { multipartRequest } from './transcriptionRequest'
import {
  SpeakerSegment,
  TranscriptionRequest,
  mergeSpeakerSegments,
} from './transcriptionTypes'

type XaiTranscription = {
  text: string
  words?: { text: string; speaker?: number }[]
}

// Searches the original text instead of a lowercased copy, whose length can
// differ from it.
function findWord(text: string, word: string, from: number): number {
  const pattern = new RegExp(word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi')
  pattern.lastIndex = from
  return pattern.exec(text)?.index ?? -1
}

/**
 * Cuts the transcript where the speaker changes. Words are located in the full
 * text, which keeps its spacing and punctuation.
 */
export function parseXaiTranscription({
  text,
  words = [],
}: XaiTranscription): string {
  const segments: SpeakerSegment[] = []
  let speaker: number | undefined
  let start = 0
  let cursor = 0
  const pushSegment = (end: number) => {
    const part = text.slice(start, end).trim()
    if (part) segments.push({ speaker, text: part })
    start = end
  }

  for (const word of words) {
    const index = findWord(text, word.text, cursor)
    if (word.speaker !== speaker) {
      if (speaker !== undefined) pushSegment(index === -1 ? cursor : index)
      speaker = word.speaker
    }
    if (index !== -1) cursor = index + word.text.length
  }
  pushSegment(text.length)
  return mergeSpeakerSegments(segments)
}

export async function transcribeWithXai({
  providerId,
  apiKey,
  baseUrl,
  model,
  audio,
  diarization,
}: TranscriptionRequest & { diarization: boolean }): Promise<string> {
  const response = await requestUrl({
    url: `${baseUrl ? baseUrl.replace(/\/+$/, '') : 'https://api.x.ai/v1'}/stt`,
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}` },
    // xAI ignores fields sent after the file.
    ...multipartRequest(
      [
        { name: 'model', value: model },
        { name: 'diarize', value: String(diarization) },
      ],
      'file',
      audio,
    ),
    throw: false,
  })
  if (response.status >= 400) {
    const error = createRequestError('xAI transcription', response)
    // xAI answers a wrong key with HTTP 400.
    const isInvalidApiKey =
      response.status === 401 ||
      error.message.includes('Incorrect API key provided')
    throw isInvalidApiKey
      ? new LLMAPIKeyInvalidException(
          `Provider ${providerId} API key is invalid.`,
          error,
        )
      : error
  }
  return parseXaiTranscription(response.json as XaiTranscription)
}
