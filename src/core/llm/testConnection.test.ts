import OpenAI from 'openai'

import { ChatModel } from '../../types/chat-model.types'
import { LLMResponseNonStreaming } from '../../types/llm/response'

import { AzureOpenAIProvider } from './azureOpenaiProvider'
import { LLMAPIKeyInvalidException } from './exception'
import { OpenAICompatibleProvider } from './openaiCompatibleProvider'

const mockResponse: LLMResponseNonStreaming = {
  id: 'resp-1',
  choices: [
    {
      finish_reason: 'stop',
      message: {
        role: 'assistant',
        content: 'pong',
      },
    },
  ],
  created: 0,
  model: 'custom-model',
  object: 'chat.completion',
}

describe('Provider testConnection model-list fallback', () => {
  afterEach(() => {
    jest.restoreAllMocks()
  })

  describe('OpenAICompatibleProvider', () => {
    const createProvider = () =>
      new OpenAICompatibleProvider({
        type: 'openai-compatible',
        id: 'custom-gateway',
        apiKey: 'sk-test',
        baseUrl: 'https://gateway.example.com/v1',
      })

    const chatModel: ChatModel = {
      providerType: 'openai-compatible',
      providerId: 'custom-gateway',
      id: 'custom-gateway/my-model',
      model: 'my-model',
    }

    it('succeeds via models.list without calling chat completions when models listing is supported', async () => {
      const provider = createProvider()
      const client = (provider as unknown as { client: OpenAI }).client
      const listMock = jest
        .spyOn(client.models, 'list')
        .mockResolvedValue({} as never)
      const generateSpy = jest.spyOn(provider, 'generateResponse')

      await provider.testConnection({ chatModel })

      expect(listMock).toHaveBeenCalledTimes(1)
      expect(generateSpy).not.toHaveBeenCalled()
    })

    it.each([404, 405, 501])(
      'falls back to chat completion when models.list fails with HTTP %i and a chatModel is provided',
      async (status) => {
        const provider = createProvider()
        const client = (provider as unknown as { client: OpenAI }).client
        jest
          .spyOn(client.models, 'list')
          .mockRejectedValue(
            OpenAI.APIError.generate(
              status,
              undefined,
              'Not supported',
              new Headers(),
            ),
          )
        const generateSpy = jest
          .spyOn(provider, 'generateResponse')
          .mockResolvedValue(mockResponse)

        await provider.testConnection({ chatModel })

        expect(generateSpy).toHaveBeenCalledTimes(1)
        expect(generateSpy).toHaveBeenCalledWith(
          chatModel,
          expect.objectContaining({
            model: 'my-model',
            stream: false,
          }),
          expect.objectContaining({ signal: expect.any(AbortSignal) }),
        )
      },
    )

    it('falls back to chat completion on 403 when a chatModel is provided (scoped key)', async () => {
      const provider = createProvider()
      const client = (provider as unknown as { client: OpenAI }).client
      jest
        .spyOn(client.models, 'list')
        .mockRejectedValue(
          OpenAI.APIError.generate(403, undefined, 'Forbidden', new Headers()),
        )
      const generateSpy = jest
        .spyOn(provider, 'generateResponse')
        .mockResolvedValue(mockResponse)

      await provider.testConnection({ chatModel })

      expect(generateSpy).toHaveBeenCalledTimes(1)
    })

    it('does not fall back on 401 authentication errors', async () => {
      const provider = createProvider()
      const client = (provider as unknown as { client: OpenAI }).client
      jest
        .spyOn(client.models, 'list')
        .mockRejectedValue(
          OpenAI.APIError.generate(
            401,
            undefined,
            'Unauthorized',
            new Headers(),
          ),
        )
      const generateSpy = jest.spyOn(provider, 'generateResponse')

      await expect(provider.testConnection({ chatModel })).rejects.toThrow(
        LLMAPIKeyInvalidException,
      )
      expect(generateSpy).not.toHaveBeenCalled()
    })

    it('probes chat.completions when models.list is unsupported and no chatModel is configured', async () => {
      const provider = createProvider()
      const client = (provider as unknown as { client: OpenAI }).client
      jest
        .spyOn(client.models, 'list')
        .mockRejectedValue(
          OpenAI.APIError.generate(404, undefined, 'Not Found', new Headers()),
        )
      const chatCreateSpy = jest
        .spyOn(client.chat.completions, 'create')
        .mockRejectedValue(
          OpenAI.APIError.generate(
            400,
            undefined,
            'model is required',
            new Headers(),
          ),
        )

      await expect(provider.testConnection()).resolves.toBeUndefined()
      expect(chatCreateSpy).toHaveBeenCalledTimes(1)
    })

    it('fails with LLMAPIKeyInvalidException if chat.completions probe rejects credentials', async () => {
      const provider = createProvider()
      const client = (provider as unknown as { client: OpenAI }).client
      jest
        .spyOn(client.models, 'list')
        .mockRejectedValue(
          OpenAI.APIError.generate(404, undefined, 'Not Found', new Headers()),
        )
      jest
        .spyOn(client.chat.completions, 'create')
        .mockRejectedValue(
          OpenAI.APIError.generate(
            401,
            undefined,
            'Invalid API key',
            new Headers(),
          ),
        )

      await expect(provider.testConnection()).rejects.toThrow(
        LLMAPIKeyInvalidException,
      )
    })

    it('fails if chat.completions probe also returns 404 (wrong base URL)', async () => {
      const provider = createProvider()
      const client = (provider as unknown as { client: OpenAI }).client
      jest
        .spyOn(client.models, 'list')
        .mockRejectedValue(
          OpenAI.APIError.generate(404, undefined, 'Not Found', new Headers()),
        )
      jest
        .spyOn(client.chat.completions, 'create')
        .mockRejectedValue(
          OpenAI.APIError.generate(404, undefined, 'Not Found', new Headers()),
        )

      await expect(provider.testConnection()).rejects.toThrow('404')
    })
  })

  describe('AzureOpenAIProvider', () => {
    it('falls back to deployment chat completion when /openai/models returns 404', async () => {
      const provider = new AzureOpenAIProvider({
        type: 'azure-openai',
        id: 'azure-custom',
        apiKey: 'azure-key',
        baseUrl: 'https://my-resource.openai.azure.com',
        additionalSettings: {
          deployment: 'gpt-4o-deploy',
          apiVersion: '2024-10-21',
        },
      })

      const fetchSpy = jest
        .spyOn(globalThis, 'fetch')
        .mockResolvedValue({ ok: false, status: 404 } as Response)
      const generateSpy = jest
        .spyOn(provider, 'generateResponse')
        .mockResolvedValue(mockResponse)

      await provider.testConnection()

      expect(fetchSpy).toHaveBeenCalledTimes(1)
      expect(generateSpy).toHaveBeenCalledTimes(1)
      expect(generateSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          providerType: 'azure-openai',
          providerId: 'azure-custom',
          model: 'gpt-4o-deploy',
        }),
        expect.objectContaining({
          model: 'gpt-4o-deploy',
          stream: false,
        }),
        expect.objectContaining({ signal: expect.any(AbortSignal) }),
      )
    })
  })
})
