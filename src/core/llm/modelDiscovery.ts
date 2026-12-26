import { RequestUrlParam, RequestUrlResponse, requestUrl } from 'obsidian'

import { createRequestError } from '../../utils/request-url'

import { ProviderModelInfo } from './base'

export const DEFAULT_MODEL_DISCOVERY_TIMEOUT_MS = 5000

export function buildAuthHeaders(apiKey?: string): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: 'application/json',
  }
  const trimmedKey = apiKey?.trim()
  if (trimmedKey) {
    headers.Authorization = `Bearer ${trimmedKey}`
  }
  return headers
}

export function toPositiveInteger(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) && value > 0
    ? value
    : undefined
}

export async function requestJsonWithTimeout<T>(
  action: string,
  params: Omit<RequestUrlParam, 'throw'>,
  timeoutMs: number = DEFAULT_MODEL_DISCOVERY_TIMEOUT_MS,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const requestPromise = requestUrl({ ...params, throw: false })
  // Prevent unhandled rejection if requestUrl rejects after timeout wins.
  void requestPromise.catch(() => undefined)

  const timeoutPromise = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(
        new Error(
          `${action} timed out after ${Math.round(timeoutMs / 1000)} seconds.`,
        ),
      )
    }, timeoutMs)
  })

  let response: RequestUrlResponse
  try {
    response = await Promise.race([requestPromise, timeoutPromise])
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer)
    }
  }

  if (response.status < 200 || response.status >= 300) {
    throw createRequestError(action, response)
  }

  try {
    if (typeof response.text === 'string' && response.text.length > 0) {
      return JSON.parse(response.text) as T
    }
    return response.json as T
  } catch {
    throw new Error(`${action} returned an invalid JSON response.`)
  }
}

type OpenAIModelEntry = {
  id?: unknown
  context_length?: unknown
  context_window?: unknown
  max_context_length?: unknown
}

type OpenAIModelListResponse =
  | {
      data?: unknown
    }
  | OpenAIModelEntry[]

export async function fetchOpenAICompatibleModels({
  action,
  baseUrl,
  apiKey,
  timeoutMs = DEFAULT_MODEL_DISCOVERY_TIMEOUT_MS,
}: {
  action: string
  baseUrl: string
  apiKey?: string
  timeoutMs?: number
}): Promise<ProviderModelInfo[]> {
  const normalizedBaseUrl = baseUrl.replace(/\/+$/, '')
  const payload = await requestJsonWithTimeout<OpenAIModelListResponse>(
    action,
    {
      url: `${normalizedBaseUrl}/models`,
      method: 'GET',
      headers: buildAuthHeaders(apiKey),
    },
    timeoutMs,
  )

  const rawEntries = Array.isArray(payload)
    ? payload
    : Array.isArray(payload?.data)
      ? payload.data
      : []

  const seen = new Set<string>()
  const models: ProviderModelInfo[] = []

  for (const item of rawEntries) {
    if (!item || typeof item !== 'object') continue
    const entry = item as OpenAIModelEntry
    const id = typeof entry.id === 'string' ? entry.id.trim() : ''
    if (!id || seen.has(id)) continue
    seen.add(id)

    const contextWindow =
      toPositiveInteger(entry.context_length) ??
      toPositiveInteger(entry.context_window) ??
      toPositiveInteger(entry.max_context_length)

    models.push(contextWindow !== undefined ? { id, contextWindow } : { id })
  }

  return models
}
