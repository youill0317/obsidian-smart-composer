import * as http from 'http'
import { AddressInfo } from 'net'

import Anthropic from '@anthropic-ai/sdk'
import OpenAI from 'openai'

import { AnthropicProvider } from './anthropic'
import { AzureOpenAIProvider } from './azureOpenaiProvider'
import { DeepSeekStudioProvider } from './deepseekStudioProvider'
import {
  LLMAPIKeyInvalidException,
  LLMAPIKeyNotSetException,
  LLMBaseUrlNotSetException,
} from './exception'
import { GeminiProvider } from './gemini'
import { LmStudioProvider } from './lmStudioProvider'
import { MistralProvider } from './mistralProvider'
import { OllamaProvider } from './ollama'
import { OpenAIAuthenticatedProvider } from './openai'
import { OpenAICompatibleProvider } from './openaiCompatibleProvider'
import { OpenRouterProvider } from './openRouterProvider'
import { PerplexityProvider } from './perplexityProvider'
import { VoyageProvider } from './voyageProvider'
import { XaiProvider } from './xaiProvider'

async function withMockServer(
  handler: http.RequestListener,
  run: (baseUrl: string) => Promise<void>,
): Promise<void> {
  const server = http.createServer(handler)
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve)
  })
  const { port } = server.address() as AddressInfo
  try {
    await run(`http://127.0.0.1:${port}`)
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()))
    })
  }
}

describe('LLM provider testConnection', () => {
  it('succeeds for OpenAICompatibleProvider against a custom server without default models and never calls chat/completions', async () => {
    const requests: { method?: string; url?: string }[] = []

    await withMockServer(
      (req, res) => {
        requests.push({ method: req.method, url: req.url })
        if (req.method === 'GET' && req.url === '/v1/models') {
          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end(
            JSON.stringify({
              object: 'list',
              data: [{ id: 'my-private-finetune-v1', object: 'model' }],
            }),
          )
          return
        }
        res.writeHead(404, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ error: { message: 'Model not found' } }))
      },
      async (origin) => {
        const provider = new OpenAICompatibleProvider({
          type: 'openai-compatible',
          id: 'custom-server',
          apiKey: '',
          baseUrl: `${origin}/v1`,
        })

        await expect(provider.testConnection()).resolves.toBeUndefined()
      },
    )

    expect(requests).toEqual([{ method: 'GET', url: '/v1/models' }])
  })

  it('throws LLMBaseUrlNotSetException for OpenAICompatibleProvider when baseUrl is empty', async () => {
    const provider = new OpenAICompatibleProvider({
      type: 'openai-compatible',
      id: 'compat-empty',
      baseUrl: '',
    })

    await expect(provider.testConnection()).rejects.toThrow(
      LLMBaseUrlNotSetException,
    )
  })

  it('succeeds for OllamaProvider and LmStudioProvider via /v1/models', async () => {
    const requests: string[] = []

    await withMockServer(
      (req, res) => {
        requests.push(`${req.method ?? ''} ${req.url ?? ''}`)
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ object: 'list', data: [] }))
      },
      async (origin) => {
        const ollama = new OllamaProvider({
          type: 'ollama',
          id: 'ollama',
          baseUrl: origin,
        })
        const lmStudio = new LmStudioProvider({
          type: 'lm-studio',
          id: 'lm-studio',
          baseUrl: origin,
        })

        await expect(ollama.testConnection()).resolves.toBeUndefined()
        await expect(lmStudio.testConnection()).resolves.toBeUndefined()
      },
    )

    expect(requests).toEqual(['GET /v1/models', 'GET /v1/models'])
  })

  it('validates OpenAIAuthenticatedProvider via models.list and maps auth errors', async () => {
    const provider = new OpenAIAuthenticatedProvider({
      type: 'openai',
      id: 'openai',
      apiKey: 'sk-test',
    })
    const client = (
      provider as unknown as { client: { models: { list: jest.Mock } } }
    ).client
    client.models.list = jest.fn().mockResolvedValue({ data: [] })

    const controller = new AbortController()
    await provider.testConnection({ signal: controller.signal })
    expect(client.models.list).toHaveBeenCalledWith({
      signal: controller.signal,
      maxRetries: 0,
    })

    const authError = new OpenAI.AuthenticationError(
      401,
      { error: { message: 'Invalid key' } },
      'Invalid key',
      new Headers(),
    )
    client.models.list = jest.fn().mockRejectedValue(authError)
    const consoleErrorSpy = jest
      .spyOn(console, 'error')
      .mockImplementation(() => {})

    await expect(provider.testConnection()).rejects.toThrow(
      LLMAPIKeyInvalidException,
    )
    consoleErrorSpy.mockRestore()
  })

  it('validates AnthropicProvider via models.list and preserves CORS error guidance', async () => {
    const provider = new AnthropicProvider({
      type: 'anthropic',
      id: 'anthropic',
      apiKey: 'sk-ant-test',
    })
    const client = (
      provider as unknown as { client: { models: { list: jest.Mock } } }
    ).client
    client.models.list = jest.fn().mockResolvedValue({ data: [] })

    const controller = new AbortController()
    await provider.testConnection({ signal: controller.signal })
    expect(client.models.list).toHaveBeenCalledWith(
      { limit: 1 },
      { signal: controller.signal, maxRetries: 0 },
    )

    const authError = new Anthropic.AuthenticationError(
      401,
      { error: { message: 'invalid x-api-key' } },
      'invalid x-api-key',
      {},
    )
    client.models.list = jest.fn().mockRejectedValue(authError)
    await expect(provider.testConnection()).rejects.toThrow(
      LLMAPIKeyInvalidException,
    )
  })

  it('validates GeminiProvider via models.list and maps invalid API key errors', async () => {
    const provider = new GeminiProvider({
      type: 'gemini',
      id: 'gemini',
      apiKey: 'gem-key',
    })
    const modelsClient = (
      provider as unknown as { client: { models: { list: jest.Mock } } }
    ).client.models
    modelsClient.list = jest.fn().mockResolvedValue({ page: [] })

    const controller = new AbortController()
    await provider.testConnection({ signal: controller.signal })
    expect(modelsClient.list).toHaveBeenCalledWith({
      config: {
        pageSize: 1,
        abortSignal: controller.signal,
      },
    })

    modelsClient.list = jest
      .fn()
      .mockRejectedValue(new Error('Request failed: API_KEY_INVALID'))
    await expect(provider.testConnection()).rejects.toThrow(
      LLMAPIKeyInvalidException,
    )
  })

  it('validates XaiProvider via GET /models and maps 401 to LLMAPIKeyInvalidException', async () => {
    await withMockServer(
      (req, res) => {
        if (
          req.method === 'GET' &&
          req.url === '/v1/models' &&
          req.headers.authorization === 'Bearer xai-valid'
        ) {
          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ data: [] }))
          return
        }
        res.writeHead(401, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ error: 'Unauthorized' }))
      },
      async (origin) => {
        const validProvider = new XaiProvider({
          type: 'xai',
          id: 'xai',
          apiKey: 'xai-valid',
          baseUrl: `${origin}/v1`,
        })
        await expect(validProvider.testConnection()).resolves.toBeUndefined()

        const invalidProvider = new XaiProvider({
          type: 'xai',
          id: 'xai',
          apiKey: 'xai-invalid',
          baseUrl: `${origin}/v1`,
        })
        await expect(invalidProvider.testConnection()).rejects.toThrow(
          LLMAPIKeyInvalidException,
        )
      },
    )
  })

  it('validates DeepSeekStudioProvider, MistralProvider, and AzureOpenAIProvider via models.list', async () => {
    const deepseek = new DeepSeekStudioProvider({
      type: 'deepseek',
      id: 'deepseek',
      apiKey: 'ds-key',
    })
    const mistral = new MistralProvider({
      type: 'mistral',
      id: 'mistral',
      apiKey: 'ms-key',
    })
    const azure = new AzureOpenAIProvider({
      type: 'azure-openai',
      id: 'azure',
      apiKey: 'az-key',
      baseUrl: 'https://example.openai.azure.com',
      additionalSettings: {
        deployment: 'my-deploy',
        apiVersion: '2024-06-01',
      },
    })

    for (const provider of [deepseek, mistral, azure]) {
      const client = (
        provider as unknown as { client: { models: { list: jest.Mock } } }
      ).client
      client.models.list = jest.fn().mockResolvedValue({ data: [] })
      await expect(provider.testConnection()).resolves.toBeUndefined()
      expect(client.models.list).toHaveBeenCalledWith({
        signal: undefined,
        maxRetries: 0,
      })
    }

    const missingKeyMistral = new MistralProvider({
      type: 'mistral',
      id: 'mistral',
      apiKey: '',
    })
    await expect(missingKeyMistral.testConnection()).rejects.toThrow(
      LLMAPIKeyNotSetException,
    )
  })

  it('validates OpenRouterProvider via /auth/key and falls back to /models on custom baseUrl 404', async () => {
    const requests: string[] = []

    await withMockServer(
      (req, res) => {
        requests.push(`${req.method ?? ''} ${req.url ?? ''}`)
        if (req.url === '/api/v1/auth/key') {
          if (req.headers.authorization === 'Bearer or-valid') {
            res.writeHead(200, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ data: { label: 'test' } }))
            return
          }
          res.writeHead(401, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ error: 'Invalid key' }))
          return
        }
        if (req.url === '/proxy/v1/auth/key') {
          res.writeHead(404)
          res.end('Not Found')
          return
        }
        if (req.url === '/proxy/v1/models') {
          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ object: 'list', data: [] }))
          return
        }
        res.writeHead(404)
        res.end()
      },
      async (origin) => {
        const validOpenRouter = new OpenRouterProvider({
          type: 'openrouter',
          id: 'openrouter',
          apiKey: 'or-valid',
          baseUrl: `${origin}/api/v1`,
        })
        await expect(validOpenRouter.testConnection()).resolves.toBeUndefined()

        const invalidOpenRouter = new OpenRouterProvider({
          type: 'openrouter',
          id: 'openrouter',
          apiKey: 'or-invalid',
          baseUrl: `${origin}/api/v1`,
        })
        await expect(invalidOpenRouter.testConnection()).rejects.toThrow(
          LLMAPIKeyInvalidException,
        )

        const proxyOpenRouter = new OpenRouterProvider({
          type: 'openrouter',
          id: 'openrouter-proxy',
          apiKey: 'proxy-key',
          baseUrl: `${origin}/proxy/v1`,
        })
        await expect(proxyOpenRouter.testConnection()).resolves.toBeUndefined()
      },
    )

    expect(requests).toEqual([
      'GET /api/v1/auth/key',
      'GET /api/v1/auth/key',
      'GET /proxy/v1/auth/key',
      'GET /proxy/v1/models',
    ])
  })

  it('rejects connection tests on providers without a model-independent endpoint', async () => {
    const perplexity = new PerplexityProvider({
      type: 'perplexity',
      id: 'perplexity',
      apiKey: 'pplx-key',
    })
    const voyage = new VoyageProvider({
      type: 'voyage',
      id: 'voyage',
      apiKey: 'pa-key',
    })

    await expect(perplexity.testConnection()).rejects.toThrow(
      'Provider perplexity does not support connection testing.',
    )
    await expect(voyage.testConnection()).rejects.toThrow(
      'Provider voyage does not support connection testing.',
    )
  })
})
