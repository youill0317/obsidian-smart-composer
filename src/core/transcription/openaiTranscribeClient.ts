import { requestUrl } from 'obsidian'

import { createRequestError } from '../../utils/request-url'
import { LLMAPIKeyInvalidException } from '../llm/exception'

import { multipartRequest } from './transcriptionRequest'
import { TranscriptionRequest } from './transcriptionTypes'

export async function transcribeWithOpenAI({
  providerId,
  apiKey,
  baseUrl,
  model,
  audio,
}: TranscriptionRequest): Promise<string> {
  const response = await requestUrl({
    url: `${baseUrl ? baseUrl.replace(/\/+$/, '') : 'https://api.openai.com/v1'}/audio/transcriptions`,
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}` },
    ...multipartRequest([{ name: 'model', value: model }], 'file', audio),
    throw: false,
  })
  if (response.status === 401) {
    throw new LLMAPIKeyInvalidException(
      `Provider ${providerId} API key is invalid.`,
      createRequestError('OpenAI transcription', response),
    )
  }
  if (response.status >= 400) {
    throw createRequestError('OpenAI transcription', response)
  }
  return (response.json as { text: string }).text
}
