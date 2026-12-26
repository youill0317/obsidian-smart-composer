import { requestUrl } from 'obsidian'

import { AnthropicProvider } from './anthropic'
import { supportsListModels } from './base'
import { LLMBaseUrlNotSetException } from './exception'
import { LmStudioProvider } from './lmStudioProvider'
import { requestJsonWithTimeout } from './modelDiscovery'
import { OllamaProvider } from './ollama'
import { OpenAIAuthenticatedProvider } from './openai'
import { OpenAICompatibleProvider } from './openaiCompatibleProvider'
import { OpenRouterProvider } from './openRouterProvider'

const mockRequestUrl = requestUrl as jest.Mock

describe('Provider model discovery', () => {
  beforeEach(() => {
    jest.clearAllMocks()
  })

  it('leaves listModels undefined on providers that do not implement discovery', () => {
    const anthropic = new AnthropicProvider({
      id: 'anthropic',
      type: 'anthropic',
      apiKey: 'test-key',
    })
    const openai = new OpenAIAuthenticatedProvider({
      id: 'openai',
      type: 'openai',
      apiKey: 'test-key',
    })

    expect(supportsListModels(anthropic)).toBe(false)
    expect(supportsListModels(openai)).toBe(false)
  })

  describe('OllamaProvider', () => {
    it('lists installed models from /api/tags using configured baseUrl and apiKey', async () => {
      mockRequestUrl.mockResolvedValueOnce({
        status: 200,
        text: JSON.stringify({
          models: [
            { name: 'llama3.2:latest' },
            { model: 'nomic-embed-text:latest' },
            { name: 'llama3.2:latest' },
          ],
        }),
      })

      const provider = new OllamaProvider({
        id: 'ollama',
        type: 'ollama',
        baseUrl: 'http://localhost:11434/',
        apiKey: 'secret-token',
      })

      const models = await provider.listModels()

      expect(models).toEqual([
        { id: 'llama3.2:latest' },
        { id: 'nomic-embed-text:latest' },
      ])
      expect(mockRequestUrl).toHaveBeenCalledWith({
        url: 'http://localhost:11434/api/tags',
        method: 'GET',
        headers: {
          Accept: 'application/json',
          Authorization: 'Bearer secret-token',
        },
        throw: false,
      })
    })

    it('strips trailing /v1 when querying Ollama native endpoints', async () => {
      mockRequestUrl.mockResolvedValueOnce({
        status: 200,
        text: JSON.stringify({
          models: [{ name: 'qwen2.5:7b' }],
        }),
      })

      const provider = new OllamaProvider({
        id: 'ollama-v1',
        type: 'ollama',
        baseUrl: 'http://127.0.0.1:11434/v1/',
      })

      const models = await provider.listModels()

      expect(models).toEqual([{ id: 'qwen2.5:7b' }])
      expect(mockRequestUrl).toHaveBeenCalledWith(
        expect.objectContaining({
          url: 'http://127.0.0.1:11434/api/tags',
        }),
      )
    })

    it('extracts num_ctx from Ollama /api/show parameters before model_info', async () => {
      mockRequestUrl.mockResolvedValueOnce({
        status: 200,
        text: JSON.stringify({
          parameters: 'temperature 0.7\nnum_ctx 16384\nstop <|eot_id|>',
          model_info: {
            'general.architecture': 'llama',
            'llama.context_length': 131072,
          },
        }),
      })

      const provider = new OllamaProvider({
        id: 'ollama-num-ctx',
        type: 'ollama',
      })

      const contextWindow = await provider.getContextWindow('llama3.2:custom')

      expect(contextWindow).toBe(16384)
      expect(mockRequestUrl).toHaveBeenCalledWith({
        url: 'http://127.0.0.1:11434/api/show',
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          model: 'llama3.2:custom',
          name: 'llama3.2:custom',
        }),
        throw: false,
      })
    })

    it('falls back to model_info context_length when num_ctx is absent', async () => {
      mockRequestUrl.mockResolvedValueOnce({
        status: 200,
        text: JSON.stringify({
          model_info: {
            'general.architecture': 'qwen2',
            'qwen2.context_length': 32768,
          },
        }),
      })

      const provider = new OllamaProvider({
        id: 'ollama-model-info',
        type: 'ollama',
      })

      const contextWindow = await provider.getContextWindow('qwen2.5:14b')

      expect(contextWindow).toBe(32768)
    })

    it('returns undefined when Ollama /api/show fails', async () => {
      mockRequestUrl.mockResolvedValueOnce({
        status: 404,
        text: 'model not found',
      })

      const provider = new OllamaProvider({
        id: 'ollama-missing',
        type: 'ollama',
      })

      const contextWindow = await provider.getContextWindow('nonexistent')

      expect(contextWindow).toBeUndefined()
    })
  })

  describe('LmStudioProvider', () => {
    it('lists models from /v1/models using default LM Studio base URL', async () => {
      mockRequestUrl.mockResolvedValueOnce({
        status: 200,
        text: JSON.stringify({
          data: [{ id: 'lmstudio-community/Meta-Llama-3-8B' }],
        }),
      })

      const provider = new LmStudioProvider({
        id: 'lm-studio',
        type: 'lm-studio',
      })

      const models = await provider.listModels()

      expect(models).toEqual([{ id: 'lmstudio-community/Meta-Llama-3-8B' }])
      expect(mockRequestUrl).toHaveBeenCalledWith({
        url: 'http://127.0.0.1:1234/v1/models',
        method: 'GET',
        headers: {
          Accept: 'application/json',
        },
        throw: false,
      })
    })
  })

  describe('OpenRouterProvider', () => {
    it('lists models from /models and parses context_length metadata', async () => {
      mockRequestUrl.mockResolvedValueOnce({
        status: 200,
        text: JSON.stringify({
          data: [
            { id: 'anthropic/claude-3.5-sonnet', context_length: 200000 },
            { id: 'meta-llama/llama-3.1-8b-instruct', context_length: 0 },
          ],
        }),
      })

      const provider = new OpenRouterProvider({
        id: 'openrouter',
        type: 'openrouter',
        apiKey: 'or-key-123',
      })

      const models = await provider.listModels()

      expect(models).toEqual([
        { id: 'anthropic/claude-3.5-sonnet', contextWindow: 200000 },
        { id: 'meta-llama/llama-3.1-8b-instruct' },
      ])
      expect(mockRequestUrl).toHaveBeenCalledWith({
        url: 'https://openrouter.ai/api/v1/models',
        method: 'GET',
        headers: {
          Accept: 'application/json',
          Authorization: 'Bearer or-key-123',
        },
        throw: false,
      })
    })
  })

  describe('OpenAICompatibleProvider', () => {
    it('lists models from configured baseUrl/models with auth header and surfaces HTTP errors', async () => {
      mockRequestUrl.mockResolvedValueOnce({
        status: 200,
        text: JSON.stringify({
          data: [{ id: 'custom-chat-model', context_window: 65536 }],
        }),
      })

      const provider = new OpenAICompatibleProvider({
        id: 'my-vllm',
        type: 'openai-compatible',
        baseUrl: 'https://vllm.local/v1/',
        apiKey: 'vllm-secret',
        additionalSettings: { noStainless: true },
      })

      const models = await provider.listModels()
      expect(models).toEqual([
        { id: 'custom-chat-model', contextWindow: 65536 },
      ])
      expect(mockRequestUrl).toHaveBeenCalledWith({
        url: 'https://vllm.local/v1/models',
        method: 'GET',
        headers: {
          Accept: 'application/json',
          Authorization: 'Bearer vllm-secret',
        },
        throw: false,
      })

      mockRequestUrl.mockResolvedValueOnce({
        status: 401,
        text: 'Unauthorized',
      })

      await expect(provider.listModels()).rejects.toThrow(
        'my-vllm model discovery failed (HTTP 401): Unauthorized',
      )
    })

    it('throws LLMBaseUrlNotSetException when baseUrl is empty', async () => {
      const provider = new OpenAICompatibleProvider({
        id: 'empty-compat',
        type: 'openai-compatible',
        baseUrl: '',
      })

      await expect(provider.listModels()).rejects.toThrow(
        LLMBaseUrlNotSetException,
      )
      expect(mockRequestUrl).not.toHaveBeenCalled()
    })
  })

  describe('requestJsonWithTimeout', () => {
    it('fails promptly when the request exceeds the timeout', async () => {
      jest.useFakeTimers()
      try {
        mockRequestUrl.mockReturnValueOnce(new Promise(() => {}))

        const pending = requestJsonWithTimeout(
          'Test discovery',
          { url: 'http://127.0.0.1:11434/api/tags', method: 'GET' },
          5000,
        )

        jest.advanceTimersByTime(5000)

        await expect(pending).rejects.toThrow(
          'Test discovery timed out after 5 seconds.',
        )
      } finally {
        jest.useRealTimers()
      }
    })
  })
})
