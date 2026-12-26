import { z } from 'zod'

import { WebSearchProvider } from '../settings/schema/setting.types'

export const WEB_SEARCH_TOOL_NAME = 'web_search'

export const webSearchRequestSchema = z.object({
  query: z.string().trim().min(1, 'Search query must not be empty.'),
  maxResults: z.number().int().min(1).max(10).optional(),
})

export type WebSearchRequest = z.infer<typeof webSearchRequestSchema>

export type WebSearchResult = {
  title: string
  url: string
  snippet: string
  publishedDate?: string
}

export type WebSearchPayload = {
  query: string
  provider: WebSearchProvider
  results: WebSearchResult[]
}
