import { RequestUrlParam, RequestUrlResponse } from 'obsidian'

import { smartComposerSettingsSchema } from '../../settings/schema/setting.types'
import { ToolCallResponseStatus } from '../../types/tool-call.types'
import { WEB_SEARCH_TOOL_NAME } from '../../types/web-search.types'

import {
  MAX_WEB_SEARCH_OUTPUT_CHARS,
  MAX_WEB_SEARCH_SNIPPET_CHARS,
  WebSearchTool,
  buildWebSearchRequest,
  filterCitedWebSearchAnnotations,
  parseWebSearchResponse,
  parseWebSearchToolAnnotations,
  serializeWebSearchPayload,
  testWebSearchConnection,
} from './webSearchTool'

function makeResponse(status: number, body: unknown): RequestUrlResponse {
  const text = typeof body === 'string' ? body : JSON.stringify(body)
  return {
    status,
    headers: { 'content-type': 'application/json' },
    arrayBuffer: new ArrayBuffer(0),
    text,
    get json(): unknown {
      return JSON.parse(text) as unknown
    },
  }
}

describe('WebSearchTool adapters and parsers', () => {
  it('builds and parses Tavily search requests and responses', () => {
    const req = buildWebSearchRequest(
      'tavily',
      'tvly-secret-1234',
      'obsidian',
      3,
    )
    expect(req.url).toBe('https://api.tavily.com/search')
    expect(req.method).toBe('POST')
    expect(req.headers?.Authorization).toBe('Bearer tvly-secret-1234')
    expect(JSON.parse(req.body as string)).toMatchObject({
      query: 'obsidian',
      max_results: 3,
    })

    const results = parseWebSearchResponse(
      'tavily',
      {
        results: [
          {
            title: 'Obsidian Home',
            url: 'https://obsidian.md/',
            content: 'Sharpen your thinking.',
            published_date: '2026-01-15',
          },
          {
            title: 'Evil JS',
            url: 'javascript:alert(1)',
            content: 'Should be dropped',
          },
        ],
      },
      5,
    )
    expect(results).toEqual([
      {
        title: 'Obsidian Home',
        url: 'https://obsidian.md/',
        snippet: 'Sharpen your thinking.',
        publishedDate: '2026-01-15',
      },
    ])
  })

  it('builds and parses Exa search requests and responses', () => {
    const req = buildWebSearchRequest(
      'exa',
      'exa-key-9999',
      'smart composer',
      4,
    )
    expect(req.url).toBe('https://api.exa.ai/search')
    expect(req.method).toBe('POST')
    expect(req.headers?.['x-api-key']).toBe('exa-key-9999')

    const results = parseWebSearchResponse(
      'exa',
      {
        results: [
          {
            title: 'Exa Result',
            url: 'https://exa.ai/docs',
            highlights: ['First highlight', 'Second highlight'],
            publishedDate: '2026-02-01T00:00:00Z',
          },
          {
            title: 'Local File',
            url: 'file:///etc/passwd',
            text: 'Should be dropped',
          },
        ],
      },
      5,
    )
    expect(results).toEqual([
      {
        title: 'Exa Result',
        url: 'https://exa.ai/docs',
        snippet: 'First highlight ... Second highlight',
        publishedDate: '2026-02-01T00:00:00Z',
      },
    ])
  })

  it('builds and parses Brave Search requests and responses', () => {
    const req = buildWebSearchRequest('brave', 'BSA-brave-key', 'local llm', 2)
    expect(req.url).toBe(
      'https://api.search.brave.com/res/v1/web/search?q=local+llm&count=2',
    )
    expect(req.method).toBe('GET')
    expect(req.headers?.['X-Subscription-Token']).toBe('BSA-brave-key')

    const results = parseWebSearchResponse(
      'brave',
      {
        web: {
          results: [
            {
              title: 'Brave Hit',
              url: 'https://brave.com/search',
              description: 'Independent search engine.',
              page_age: '2026-03-10T12:00:00',
            },
            {
              title: 'Data URL',
              url: 'data:text/html,<h1>x</h1>',
              description: 'Dropped',
            },
          ],
        },
      },
      5,
    )
    expect(results).toEqual([
      {
        title: 'Brave Hit',
        url: 'https://brave.com/search',
        snippet: 'Independent search engine.',
        publishedDate: '2026-03-10T12:00:00',
      },
    ])
  })

  it('builds and parses Perplexity Sonar Search requests and responses', () => {
    const req = buildWebSearchRequest(
      'perplexity',
      'pplx-key-5678',
      'obsidian mobile',
      5,
    )
    expect(req.url).toBe('https://api.perplexity.ai/search')
    expect(req.method).toBe('POST')
    expect(req.headers?.Authorization).toBe('Bearer pplx-key-5678')

    const results = parseWebSearchResponse(
      'perplexity',
      {
        results: [
          {
            title: 'Perplexity Result',
            url: 'https://docs.perplexity.ai/search',
            snippet: 'Live web search API.',
            date: '2026-04-01',
          },
          {
            title: 'Obsidian URI',
            url: 'obsidian://open?vault=notes',
            snippet: 'Dropped',
          },
        ],
      },
      5,
    )
    expect(results).toEqual([
      {
        title: 'Perplexity Result',
        url: 'https://docs.perplexity.ai/search',
        snippet: 'Live web search API.',
        publishedDate: '2026-04-01',
      },
    ])
  })

  it('truncates long snippets and enforces total serialized payload cap', () => {
    const hugeSnippet = 'a'.repeat(MAX_WEB_SEARCH_SNIPPET_CHARS + 300)
    const results = parseWebSearchResponse(
      'tavily',
      {
        results: Array.from({ length: 10 }, (_, idx) => ({
          title: `Result ${idx}`,
          url: `https://example.com/item-${idx}`,
          content: hugeSnippet,
        })),
      },
      10,
    )
    expect(results).toHaveLength(10)
    expect(results[0].snippet.length).toBeLessThanOrEqual(
      MAX_WEB_SEARCH_SNIPPET_CHARS,
    )

    const largePayload = serializeWebSearchPayload({
      query: 'test',
      provider: 'tavily',
      results: Array.from({ length: 50 }, (_, idx) => ({
        title: `Title ${idx} ${'x'.repeat(150)}`,
        url: `https://example.com/page-${idx}`,
        snippet: 'y'.repeat(500),
      })),
    })
    expect(largePayload.length).toBeLessThanOrEqual(MAX_WEB_SEARCH_OUTPUT_CHARS)
  })

  it('extracts only valid http/https annotations from serialized tool results', () => {
    const annotations = parseWebSearchToolAnnotations(
      JSON.stringify({
        query: 'test',
        provider: 'tavily',
        results: [
          { title: 'Good', url: 'https://example.com/a' },
          { title: 'Duplicate', url: 'https://example.com/a' },
          { title: 'Bad JS', url: 'javascript:alert(1)' },
          { title: 'Bad File', url: 'file:///tmp/secret' },
        ],
      }),
    )
    expect(annotations).toEqual([
      {
        type: 'url_citation',
        url_citation: {
          url: 'https://example.com/a',
          title: 'Good',
        },
      },
    ])
  })

  it('filters web search annotations to only URLs actually cited in the final answer', () => {
    const candidates = parseWebSearchToolAnnotations(
      JSON.stringify({
        query: 'obsidian',
        provider: 'tavily',
        results: [
          {
            title: 'Obsidian Changelog',
            url: 'https://obsidian.md/changelog/',
          },
          {
            title: 'Uncited Blog',
            url: 'https://blog.example.com/unrelated',
          },
          {
            title: 'Obsidian Wikipedia',
            url: 'https://en.wikipedia.org/wiki/Obsidian_(software)',
          },
          {
            title: 'Obsidian Help',
            url: 'https://help.obsidian.md/Home',
          },
        ],
      }),
    )

    const cited = filterCitedWebSearchAnnotations(
      [
        'According to [Wikipedia](https://en.wikipedia.org/wiki/Obsidian_(software)) and the changelog (https://obsidian.md/changelog).',
        'Also see https://help.obsidian.md/Home#getting-started and https://other.example.com/not-from-search.',
      ].join(' '),
      candidates,
    )

    expect(cited).toEqual([
      {
        type: 'url_citation',
        url_citation: {
          url: 'https://en.wikipedia.org/wiki/Obsidian_(software)',
          title: 'Obsidian Wikipedia',
        },
      },
      {
        type: 'url_citation',
        url_citation: {
          url: 'https://obsidian.md/changelog/',
          title: 'Obsidian Changelog',
        },
      },
      {
        type: 'url_citation',
        url_citation: {
          url: 'https://help.obsidian.md/Home',
          title: 'Obsidian Help',
        },
      },
    ])

    expect(
      filterCitedWebSearchAnnotations(
        'No external sources were needed for this answer.',
        candidates,
      ),
    ).toEqual([])
  })
})

describe('WebSearchTool execution, timeout, abort, and redaction', () => {
  const createSettings = (overrides?: {
    provider?: 'tavily' | 'exa' | 'brave' | 'perplexity'
    apiKey?: string
    maxResults?: number
  }) => {
    const base = smartComposerSettingsSchema.parse({})
    return {
      ...base,
      webSearch: {
        ...base.webSearch,
        provider: overrides?.provider ?? 'tavily',
        apiKey: overrides?.apiKey ?? 'tvly-live-secret-key-9999',
        maxResults: overrides?.maxResults ?? 5,
      },
    }
  }

  it('returns tool definition only when API key is configured', () => {
    const unconfigured = new WebSearchTool(() => createSettings({ apiKey: '' }))
    expect(unconfigured.isConfigured()).toBe(false)
    expect(unconfigured.listAvailableTools()).toEqual([])

    const configured = new WebSearchTool(() => createSettings())
    expect(configured.isConfigured()).toBe(true)
    const tools = configured.listAvailableTools()
    expect(tools).toHaveLength(1)
    expect(tools[0].name).toBe(WEB_SEARCH_TOOL_NAME)
  })

  it('executes search and returns normalized JSON', async () => {
    const httpClient = jest.fn<Promise<RequestUrlResponse>, [RequestUrlParam]>(
      async () =>
        makeResponse(200, {
          results: [
            {
              title: 'Obsidian Release Notes',
              url: 'https://obsidian.md/changelog/',
              content: 'Latest release notes.',
            },
          ],
        }),
    )
    const tool = new WebSearchTool(() => createSettings(), { httpClient })

    const response = await tool.execute({
      id: 'call-1',
      args: JSON.stringify({ query: 'obsidian changelog' }),
    })

    expect(response.status).toBe(ToolCallResponseStatus.Success)
    if (response.status === ToolCallResponseStatus.Success) {
      const parsed = JSON.parse(response.data.text) as {
        query: string
        provider: string
        results: { title: string; url: string; snippet: string }[]
      }
      expect(parsed.query).toBe('obsidian changelog')
      expect(parsed.provider).toBe('tavily')
      expect(parsed.results).toEqual([
        {
          title: 'Obsidian Release Notes',
          url: 'https://obsidian.md/changelog/',
          snippet: 'Latest release notes.',
        },
      ])
    }
  })

  it('aborts cleanly when AbortSignal fires mid-request', async () => {
    const httpClient = jest.fn(() => new Promise<RequestUrlResponse>(() => {}))
    const tool = new WebSearchTool(() => createSettings(), {
      httpClient,
      timeoutMs: 10_000,
    })
    const controller = new AbortController()

    const promise = tool.execute({
      id: 'call-abort',
      args: JSON.stringify({ query: 'slow query' }),
      signal: controller.signal,
    })
    controller.abort()

    await expect(promise).resolves.toEqual({
      status: ToolCallResponseStatus.Aborted,
    })
  })

  it('aborts cleanly via abortToolCall(id)', async () => {
    const httpClient = jest.fn(() => new Promise<RequestUrlResponse>(() => {}))
    const tool = new WebSearchTool(() => createSettings(), {
      httpClient,
      timeoutMs: 10_000,
    })

    const promise = tool.execute({
      id: 'call-by-id',
      args: JSON.stringify({ query: 'slow query' }),
    })
    expect(tool.abortToolCall('call-by-id')).toBe(true)

    await expect(promise).resolves.toEqual({
      status: ToolCallResponseStatus.Aborted,
    })
  })

  it('enforces request timeout', async () => {
    const httpClient = jest.fn(() => new Promise<RequestUrlResponse>(() => {}))
    const tool = new WebSearchTool(() => createSettings(), {
      httpClient,
      timeoutMs: 20,
    })

    const response = await tool.execute({
      id: 'call-timeout',
      args: JSON.stringify({ query: 'hung query' }),
    })

    expect(response.status).toBe(ToolCallResponseStatus.Error)
    if (response.status === ToolCallResponseStatus.Error) {
      expect(response.error).toContain('timed out')
    }
  })

  it('redacts configured API key from HTTP error messages', async () => {
    const secret = 'tvly-super-secret-value-12345'
    const httpClient = jest.fn(async () =>
      makeResponse(401, {
        detail: `Invalid key ${secret}`,
      }),
    )
    const tool = new WebSearchTool(() => createSettings({ apiKey: secret }), {
      httpClient,
    })

    const response = await tool.execute({
      id: 'call-err',
      args: JSON.stringify({ query: 'test' }),
    })

    expect(response.status).toBe(ToolCallResponseStatus.Error)
    if (response.status === ToolCallResponseStatus.Error) {
      expect(response.error).not.toContain(secret)
      expect(response.error).toContain('[REDACTED]')
    }
  })

  it('tests connection and reports ok or failure cleanly', async () => {
    const config = createSettings().webSearch
    const okResult = await testWebSearchConnection(config, {
      httpClient: async () =>
        makeResponse(200, {
          results: [
            { title: 'Obsidian', url: 'https://obsidian.md', content: 'Notes' },
          ],
        }),
    })
    expect(okResult).toEqual({ ok: true, resultCount: 1 })

    const errResult = await testWebSearchConnection(config, {
      httpClient: async () => makeResponse(403, { message: 'Forbidden' }),
    })
    expect(errResult.ok).toBe(false)
    if (!errResult.ok) {
      expect(errResult.error).toContain('HTTP 403')
    }
  })
})
