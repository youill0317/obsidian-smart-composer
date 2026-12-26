import { APIError } from './openaiClient'

export const fetchWithOpenAIError: typeof fetch = async (input, init) => {
  const response = await fetch(input, init)
  if (!response.ok) {
    throw APIError.generate(
      response.status,
      undefined,
      await response.text(),
      response.headers,
    )
  }
  return response
}
