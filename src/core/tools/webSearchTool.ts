import { RequestUrlParam, RequestUrlResponse, requestUrl } from 'obsidian'

import {
  SmartComposerSettings,
  WebSearchProvider,
  WebSearchSettings,
} from '../../settings/schema/setting.types'
import { Annotation } from '../../types/llm/response'
import { McpTool } from '../../types/mcp.types'
import {
  ToolCallResponseStatus as Status,
  ToolCallResponse,
} from '../../types/tool-call.types'
import {
  WEB_SEARCH_TOOL_NAME,
  WebSearchPayload,
  WebSearchResult,
  webSearchRequestSchema,
} from '../../types/web-search.types'
import { redactText } from '../../utils/diagnostics/diagnostics'
import { toSafeHttpUrl } from '../../utils/fetch-utils'

export const DEFAULT_WEB_SEARCH_TIMEOUT_MS = 15_000
export const MAX_WEB_SEARCH_TITLE_CHARS = 200
export const MAX_WEB_SEARCH_SNIPPET_CHARS = 500
export const MAX_WEB_SEARCH_OUTPUT_CHARS = 8_000

const PROVIDER_LABELS: Record<WebSearchProvider, string> = {
  tavily: 'Tavily',
  exa: 'Exa',
  brave: 'Brave Search',
  perplexity: 'Perplexity Sonar',
}

type RawResult = {
  title?: unknown
  url?: unknown
  snippet?: unknown
  publishedDate?: unknown
}

function truncateText(value: string, maxChars: number): string {
  const normalized = value.replace(/\s+/g, ' ').trim()
  if (normalized.length <= maxChars) return normalized
  return `${normalized.slice(0, Math.max(0, maxChars - 1)).trimEnd()}…`
}

function clampMaxResults(value: number | undefined, fallback: number): number {
  const candidate =
    typeof value === 'number' && Number.isFinite(value)
      ? Math.trunc(value)
      : fallback
  return Math.min(10, Math.max(1, candidate))
}

function asNonEmptyString(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  return trimmed.length > 0 ? trimmed : undefined
}

function normalizeResults(
  rawResults: RawResult[],
  maxResults: number,
): WebSearchResult[] {
  const normalized: WebSearchResult[] = []
  const seenUrls = new Set<string>()

  for (const item of rawResults) {
    if (normalized.length >= maxResults) break
    const rawUrl = asNonEmptyString(item.url)
    if (!rawUrl) continue
    const safeUrl = toSafeHttpUrl(rawUrl)
    if (!safeUrl || seenUrls.has(safeUrl)) continue
    seenUrls.add(safeUrl)

    const rawTitle = asNonEmptyString(item.title) ?? safeUrl
    const rawSnippet = asNonEmptyString(item.snippet) ?? ''
    const publishedDate = asNonEmptyString(item.publishedDate)

    normalized.push({
      title: truncateText(rawTitle, MAX_WEB_SEARCH_TITLE_CHARS),
      url: safeUrl,
      snippet: truncateText(rawSnippet, MAX_WEB_SEARCH_SNIPPET_CHARS),
      ...(publishedDate ? { publishedDate } : {}),
    })
  }

  return normalized
}

export function buildWebSearchRequest(
  provider: WebSearchProvider,
  apiKey: string,
  query: string,
  maxResults: number,
): RequestUrlParam {
  switch (provider) {
    case 'tavily':
      return {
        url: 'https://api.tavily.com/search',
        method: 'POST',
        contentType: 'application/json',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          Accept: 'application/json',
        },
        body: JSON.stringify({
          query,
          max_results: maxResults,
          search_depth: 'basic',
          include_answer: false,
        }),
        throw: false,
      }
    case 'exa':
      return {
        url: 'https://api.exa.ai/search',
        method: 'POST',
        contentType: 'application/json',
        headers: {
          'x-api-key': apiKey,
          Accept: 'application/json',
        },
        body: JSON.stringify({
          query,
          numResults: maxResults,
          contents: {
            highlights: {
              maxCharacters: MAX_WEB_SEARCH_SNIPPET_CHARS,
            },
            text: {
              maxCharacters: MAX_WEB_SEARCH_SNIPPET_CHARS,
            },
          },
        }),
        throw: false,
      }
    case 'brave': {
      const params = new URLSearchParams({
        q: query,
        count: String(maxResults),
      })
      return {
        url: `https://api.search.brave.com/res/v1/web/search?${params.toString()}`,
        method: 'GET',
        headers: {
          Accept: 'application/json',
          'X-Subscription-Token': apiKey,
        },
        throw: false,
      }
    }
    case 'perplexity':
      return {
        url: 'https://api.perplexity.ai/search',
        method: 'POST',
        contentType: 'application/json',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          Accept: 'application/json',
        },
        body: JSON.stringify({
          query,
          max_results: maxResults,
        }),
        throw: false,
      }
  }
}

export function parseWebSearchResponse(
  provider: WebSearchProvider,
  data: unknown,
  maxResults: number,
): WebSearchResult[] {
  if (!data || typeof data !== 'object') {
    return []
  }
  const record = data as Record<string, unknown>

  switch (provider) {
    case 'tavily': {
      const results = Array.isArray(record.results) ? record.results : []
      return normalizeResults(
        results.map((entry) => {
          const item = (entry ?? {}) as Record<string, unknown>
          return {
            title: item.title,
            url: item.url,
            snippet: item.content ?? item.snippet,
            publishedDate: item.published_date ?? item.publishedDate,
          }
        }),
        maxResults,
      )
    }
    case 'exa': {
      const results = Array.isArray(record.results) ? record.results : []
      return normalizeResults(
        results.map((entry) => {
          const item = (entry ?? {}) as Record<string, unknown>
          const highlights = Array.isArray(item.highlights)
            ? item.highlights
                .filter((h): h is string => typeof h === 'string')
                .join(' ... ')
            : undefined
          return {
            title: item.title,
            url: item.url,
            snippet:
              asNonEmptyString(highlights) ??
              asNonEmptyString(item.summary) ??
              item.text,
            publishedDate: item.publishedDate ?? item.published_date,
          }
        }),
        maxResults,
      )
    }
    case 'brave': {
      const web =
        record.web && typeof record.web === 'object'
          ? (record.web as Record<string, unknown>)
          : undefined
      const results = Array.isArray(web?.results) ? web.results : []
      return normalizeResults(
        results.map((entry) => {
          const item = (entry ?? {}) as Record<string, unknown>
          const extraSnippets = Array.isArray(item.extra_snippets)
            ? item.extra_snippets
                .filter((s): s is string => typeof s === 'string')
                .join(' ... ')
            : undefined
          return {
            title: item.title,
            url: item.url,
            snippet: asNonEmptyString(item.description) ?? extraSnippets,
            publishedDate: item.page_age ?? item.age,
          }
        }),
        maxResults,
      )
    }
    case 'perplexity': {
      const results = Array.isArray(record.results)
        ? record.results
        : Array.isArray(record.search_results)
          ? record.search_results
          : []
      return normalizeResults(
        results.map((entry) => {
          const item = (entry ?? {}) as Record<string, unknown>
          return {
            title: item.title,
            url: item.url,
            snippet: item.snippet ?? item.content,
            publishedDate: item.date ?? item.last_updated ?? item.publishedDate,
          }
        }),
        maxResults,
      )
    }
  }
}

export function serializeWebSearchPayload(payload: WebSearchPayload): string {
  const results = [...payload.results]
  let serialized = JSON.stringify({ ...payload, results })
  if (serialized.length <= MAX_WEB_SEARCH_OUTPUT_CHARS) {
    return serialized
  }

  // First trim snippets proportionally, then drop trailing results if still over cap.
  const trimmedResults = results.map((item) => ({
    ...item,
    snippet: truncateText(item.snippet, 240),
  }))
  serialized = JSON.stringify({ ...payload, results: trimmedResults })
  if (serialized.length <= MAX_WEB_SEARCH_OUTPUT_CHARS) {
    return serialized
  }

  while (trimmedResults.length > 0) {
    trimmedResults.pop()
    serialized = JSON.stringify({ ...payload, results: trimmedResults })
    if (serialized.length <= MAX_WEB_SEARCH_OUTPUT_CHARS) {
      return serialized
    }
  }

  return JSON.stringify({
    query: truncateText(payload.query, 200),
    provider: payload.provider,
    results: [],
  })
}

export function parseWebSearchToolAnnotations(text: string): Annotation[] {
  try {
    const parsed = JSON.parse(text) as {
      results?: { url?: unknown; title?: unknown }[]
    }
    if (!parsed || !Array.isArray(parsed.results)) {
      return []
    }
    const annotations: Annotation[] = []
    const seenUrls = new Set<string>()
    for (const item of parsed.results) {
      if (!item || typeof item.url !== 'string') continue
      const safeUrl = toSafeHttpUrl(item.url)
      if (!safeUrl || seenUrls.has(safeUrl)) continue
      seenUrls.add(safeUrl)
      const title = asNonEmptyString(item.title)
      annotations.push({
        type: 'url_citation',
        url_citation: {
          url: safeUrl,
          ...(title ? { title } : {}),
        },
      })
    }
    return annotations
  } catch {
    return []
  }
}

function stripTrailingUrlPunctuation(rawUrl: string): string {
  let candidate = rawUrl
  let prev = ''
  while (candidate !== prev) {
    prev = candidate
    candidate = candidate.replace(/[.,;:!?'"`]+$/, '')
    while (candidate.endsWith(')')) {
      const opens = (candidate.match(/\(/g) ?? []).length
      const closes = (candidate.match(/\)/g) ?? []).length
      if (closes > opens) {
        candidate = candidate.slice(0, -1)
      } else {
        break
      }
    }
    while (candidate.endsWith(']')) {
      const opens = (candidate.match(/\[/g) ?? []).length
      const closes = (candidate.match(/\]/g) ?? []).length
      if (closes > opens) {
        candidate = candidate.slice(0, -1)
      } else {
        break
      }
    }
  }
  return candidate
}

function normalizeUrlForCitationMatch(
  safeUrl: string,
  stripHash: boolean,
): string {
  const parsed = new URL(safeUrl)
  const pathname = parsed.pathname.replace(/\/+$/, '')
  const hash = stripHash ? '' : parsed.hash
  return `${parsed.origin}${pathname}${parsed.search}${hash}`
}

function extractCitedUrlsFromAnswer(answerContent: string): string[] {
  if (!answerContent) return []
  const matches = answerContent.match(/https?:\/\/[^\s<>"'`]+/gi)
  if (!matches) return []
  const urls: string[] = []
  for (const rawMatch of matches) {
    const cleaned = stripTrailingUrlPunctuation(rawMatch)
    const safeUrl = toSafeHttpUrl(cleaned)
    if (safeUrl) {
      urls.push(safeUrl)
    }
  }
  return urls
}

export function filterCitedWebSearchAnnotations(
  answerContent: string,
  candidateAnnotations: Annotation[],
): Annotation[] {
  if (!answerContent.trim() || candidateAnnotations.length === 0) {
    return []
  }

  const byExactKey = new Map<string, Annotation>()
  const byNoHashKey = new Map<string, Annotation>()
  for (const annotation of candidateAnnotations) {
    if (annotation.type !== 'url_citation') continue
    const safeUrl = toSafeHttpUrl(annotation.url_citation.url)
    if (!safeUrl) continue
    const exactKey = normalizeUrlForCitationMatch(safeUrl, false)
    if (!byExactKey.has(exactKey)) {
      byExactKey.set(exactKey, annotation)
    }
    const noHashKey = normalizeUrlForCitationMatch(safeUrl, true)
    if (!byNoHashKey.has(noHashKey)) {
      byNoHashKey.set(noHashKey, annotation)
    }
  }

  const cited: Annotation[] = []
  const seenUrls = new Set<string>()
  for (const answerUrl of extractCitedUrlsFromAnswer(answerContent)) {
    const matched =
      byExactKey.get(normalizeUrlForCitationMatch(answerUrl, false)) ??
      byNoHashKey.get(normalizeUrlForCitationMatch(answerUrl, true))
    if (!matched) continue
    if (seenUrls.has(matched.url_citation.url)) continue
    seenUrls.add(matched.url_citation.url)
    cited.push(matched)
  }

  return cited
}

class WebSearchAbortedError extends Error {
  constructor() {
    super('Web search aborted')
    this.name = 'AbortError'
  }
}

function parseJsonBody(response: RequestUrlResponse): unknown {
  if (response.text) {
    try {
      return JSON.parse(response.text) as unknown
    } catch {
      return null
    }
  }
  try {
    return response.json as unknown
  } catch {
    return null
  }
}

function extractHttpErrorDetail(response: RequestUrlResponse): string {
  const parsed = parseJsonBody(response)
  if (parsed && typeof parsed === 'object') {
    const record = parsed as Record<string, unknown>
    const detail =
      asNonEmptyString(record.detail) ??
      asNonEmptyString(record.message) ??
      asNonEmptyString(record.error) ??
      (record.error && typeof record.error === 'object'
        ? asNonEmptyString((record.error as Record<string, unknown>).message)
        : undefined)
    if (detail) return truncateText(detail, 200)
  }
  const text = asNonEmptyString(response.text)
  return text ? truncateText(text, 200) : ''
}

async function performRequestWithAbortAndTimeout(
  param: RequestUrlParam,
  signal: AbortSignal,
  timeoutMs: number,
  httpClient: (param: RequestUrlParam) => Promise<RequestUrlResponse>,
): Promise<RequestUrlResponse> {
  if (signal.aborted) {
    throw new WebSearchAbortedError()
  }

  let timeoutId: ReturnType<typeof setTimeout> | undefined
  let onAbort: (() => void) | undefined

  try {
    const requestPromise = httpClient(param)
    const abortPromise = new Promise<never>((_, reject) => {
      onAbort = () => reject(new WebSearchAbortedError())
      signal.addEventListener('abort', onAbort, { once: true })
    })
    const timeoutPromise = new Promise<never>((_, reject) => {
      timeoutId = setTimeout(
        () =>
          reject(
            new Error(
              `Web search request timed out after ${Math.round(timeoutMs / 1000)}s.`,
            ),
          ),
        Math.max(1, timeoutMs),
      )
    })

    const response = await Promise.race([
      requestPromise,
      abortPromise,
      timeoutPromise,
    ])
    if (signal.aborted) {
      throw new WebSearchAbortedError()
    }
    return response
  } finally {
    if (timeoutId !== undefined) clearTimeout(timeoutId)
    if (onAbort) signal.removeEventListener('abort', onAbort)
  }
}

export async function runWebSearchQuery(params: {
  config: WebSearchSettings
  query: string
  maxResults?: number
  signal?: AbortSignal
  timeoutMs?: number
  httpClient?: (param: RequestUrlParam) => Promise<RequestUrlResponse>
}): Promise<WebSearchPayload> {
  const apiKey = params.config.apiKey.trim()
  if (!apiKey) {
    throw new Error(
      'Web search API key is not configured. Add an API key in Chat settings.',
    )
  }

  const maxResults = clampMaxResults(
    params.maxResults,
    params.config.maxResults,
  )
  const requestParam = buildWebSearchRequest(
    params.config.provider,
    apiKey,
    params.query,
    maxResults,
  )

  const controller = new AbortController()
  const externalSignal = params.signal
  const onExternalAbort = () => controller.abort()
  if (externalSignal) {
    if (externalSignal.aborted) {
      throw new WebSearchAbortedError()
    }
    externalSignal.addEventListener('abort', onExternalAbort, { once: true })
  }

  try {
    const response = await performRequestWithAbortAndTimeout(
      requestParam,
      controller.signal,
      params.timeoutMs ?? DEFAULT_WEB_SEARCH_TIMEOUT_MS,
      params.httpClient ?? requestUrl,
    )

    if (response.status >= 400) {
      const detail = extractHttpErrorDetail(response)
      const providerLabel = PROVIDER_LABELS[params.config.provider]
      const rawMessage = detail
        ? `${providerLabel} web search failed (HTTP ${response.status}): ${detail}`
        : `${providerLabel} web search failed (HTTP ${response.status}).`
      throw new Error(redactText(rawMessage, [apiKey]))
    }

    const parsedBody = parseJsonBody(response)
    const results = parseWebSearchResponse(
      params.config.provider,
      parsedBody,
      maxResults,
    )
    return {
      query: params.query,
      provider: params.config.provider,
      results,
    }
  } catch (error) {
    if (
      error instanceof WebSearchAbortedError ||
      (error instanceof Error && error.name === 'AbortError')
    ) {
      throw new WebSearchAbortedError()
    }
    const rawMessage = error instanceof Error ? error.message : String(error)
    throw new Error(redactText(rawMessage, [apiKey]))
  } finally {
    if (externalSignal) {
      externalSignal.removeEventListener('abort', onExternalAbort)
    }
  }
}

export async function testWebSearchConnection(
  config: WebSearchSettings,
  options?: {
    signal?: AbortSignal
    timeoutMs?: number
    httpClient?: (param: RequestUrlParam) => Promise<RequestUrlResponse>
  },
): Promise<{ ok: true; resultCount: number } | { ok: false; error: string }> {
  try {
    const payload = await runWebSearchQuery({
      config,
      query: 'Obsidian markdown notes',
      maxResults: 1,
      signal: options?.signal,
      timeoutMs: options?.timeoutMs,
      httpClient: options?.httpClient,
    })
    return { ok: true, resultCount: payload.results.length }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return { ok: false, error: message }
  }
}

export class WebSearchTool {
  private readonly activeCalls = new Map<string, AbortController>()

  constructor(
    private readonly getSettings: () => SmartComposerSettings,
    private readonly options?: {
      timeoutMs?: number
      httpClient?: (param: RequestUrlParam) => Promise<RequestUrlResponse>
    },
  ) {}

  isConfigured(): boolean {
    const webSearch = this.getSettings().webSearch
    return Boolean(webSearch && webSearch.apiKey.trim().length > 0)
  }

  listAvailableTools(): McpTool[] {
    if (!this.isConfigured()) return []
    return [
      {
        name: WEB_SEARCH_TOOL_NAME,
        description:
          'Search the live web for current information, news, documentation, and facts. Returns JSON results with title, url, snippet, and optional publishedDate. Cite the exact URLs you use in your answer.',
        inputSchema: {
          type: 'object',
          properties: {
            query: {
              type: 'string',
              description: 'The search query to look up on the web.',
            },
            maxResults: {
              type: 'number',
              description:
                'Optional maximum number of search results to return (1-10).',
            },
          },
          required: ['query'],
          additionalProperties: false,
        },
      },
    ]
  }

  async execute(params: {
    id: string
    args?: string
    signal?: AbortSignal
  }): Promise<ToolCallResponse> {
    if (params.signal?.aborted) {
      return { status: Status.Aborted }
    }

    const webSearchConfig = this.getSettings().webSearch
    if (!webSearchConfig || !webSearchConfig.apiKey.trim()) {
      return {
        status: Status.Error,
        error:
          'Web search API key is not configured. Add an API key in Chat settings.',
      }
    }

    let parsedArgs: { query: string; maxResults?: number }
    try {
      const rawArgs: unknown =
        typeof params.args === 'string'
          ? JSON.parse(params.args)
          : (params.args ?? {})
      parsedArgs = webSearchRequestSchema.parse(rawArgs)
    } catch (error) {
      return {
        status: Status.Error,
        error:
          error instanceof Error
            ? `Invalid web_search arguments: ${error.message}`
            : 'Invalid web_search arguments.',
      }
    }

    const controller = new AbortController()
    this.activeCalls.set(params.id, controller)
    const onExternalAbort = () => controller.abort()
    if (params.signal) {
      params.signal.addEventListener('abort', onExternalAbort, { once: true })
    }

    try {
      const payload = await runWebSearchQuery({
        config: webSearchConfig,
        query: parsedArgs.query,
        maxResults: parsedArgs.maxResults,
        signal: controller.signal,
        timeoutMs: this.options?.timeoutMs,
        httpClient: this.options?.httpClient,
      })

      if (controller.signal.aborted) {
        return { status: Status.Aborted }
      }

      return {
        status: Status.Success,
        data: {
          type: 'text',
          text: serializeWebSearchPayload(payload),
        },
      }
    } catch (error) {
      if (
        controller.signal.aborted ||
        error instanceof WebSearchAbortedError ||
        (error instanceof Error && error.name === 'AbortError')
      ) {
        return { status: Status.Aborted }
      }
      return {
        status: Status.Error,
        error: error instanceof Error ? error.message : String(error),
      }
    } finally {
      this.activeCalls.delete(params.id)
      if (params.signal) {
        params.signal.removeEventListener('abort', onExternalAbort)
      }
    }
  }

  abortToolCall(id: string): boolean {
    const controller = this.activeCalls.get(id)
    if (!controller) return false
    controller.abort()
    this.activeCalls.delete(id)
    return true
  }
}
