import OpenAI from 'openai'

import { LLMRequestStreaming, RequestMessage } from '../../types/llm/request'

import { AnthropicProvider } from './anthropic'
import { CodexMessageAdapter } from './codexMessageAdapter'
import { GeminiProvider } from './gemini'
import { OllamaProvider } from './ollama'
import { OpenAIAuthenticatedProvider } from './openai'
import { OpenAICodexProvider } from './openaiCodexProvider'
import { OpenAIMessageAdapter } from './openaiMessageAdapter'
import { OpenRouterProvider } from './openRouterProvider'

const pdfMessage: RequestMessage = {
  role: 'user',
  content: [
    {
      type: 'file',
      file: {
        filename: 'research.pdf',
        mimeType: 'application/pdf',
        data: 'JVBERi0xLjQ=',
      },
    },
    {
      type: 'text',
      text: 'Summarize this paper.',
    },
  ],
}

describe('provider native PDF capability flags', () => {
  it('enables supportsNativePdf on native PDF providers and disables it on Ollama', () => {
    expect(
      new AnthropicProvider({
        id: 'anthropic',
        type: 'anthropic',
        apiKey: 'k',
      }).supportsNativePdf,
    ).toBe(true)
    expect(
      new GeminiProvider({
        id: 'gemini',
        type: 'gemini',
        apiKey: 'k',
      }).supportsNativePdf,
    ).toBe(true)
    expect(
      new OpenAIAuthenticatedProvider({
        id: 'openai',
        type: 'openai',
        apiKey: 'k',
      }).supportsNativePdf,
    ).toBe(true)
    expect(
      new OpenAICodexProvider({
        id: 'openai-plan',
        type: 'openai-plan',
      }).supportsNativePdf,
    ).toBe(true)
    expect(
      new OpenRouterProvider({
        id: 'openrouter',
        type: 'openrouter',
        apiKey: 'k',
      }).supportsNativePdf,
    ).toBe(true)
    expect(
      new OllamaProvider({
        id: 'ollama',
        type: 'ollama',
      }).supportsNativePdf,
    ).toBe(false)
  })
})

describe('native PDF ContentPart serialization across provider adapters', () => {
  it('maps file ContentPart to Anthropic base64 document block', () => {
    const parsed = AnthropicProvider.parseRequestMessage(pdfMessage)

    expect(parsed).toEqual({
      role: 'user',
      content: [
        {
          type: 'document',
          title: 'research.pdf',
          source: {
            type: 'base64',
            media_type: 'application/pdf',
            data: 'JVBERi0xLjQ=',
          },
        },
        {
          type: 'text',
          text: 'Summarize this paper.',
        },
      ],
    })
  })

  it('maps file ContentPart to Gemini inlineData part', () => {
    const parsed = GeminiProvider.parseRequestMessage(pdfMessage)

    expect(parsed).toEqual({
      role: 'user',
      parts: [
        {
          inlineData: {
            data: 'JVBERi0xLjQ=',
            mimeType: 'application/pdf',
          },
        },
        {
          text: 'Summarize this paper.',
        },
      ],
    })
  })

  it('maps file ContentPart to OpenAI Responses input_file in CodexMessageAdapter', async () => {
    const fetchFn = jest.fn(
      (_url: unknown, _init?: RequestInit): Promise<Response> =>
        Promise.resolve(new Response('')),
    )
    const adapter = new CodexMessageAdapter({
      endpoint: 'https://api.openai.com/v1/responses',
      fetchFn: fetchFn as typeof fetch,
    })

    const request: LLMRequestStreaming = {
      model: 'gpt-5',
      stream: true,
      messages: [pdfMessage],
    }

    await adapter.streamResponse(request)
    const body = JSON.parse(fetchFn.mock.calls[0][1]?.body as string) as {
      input: { role: string; content: unknown[] }[]
    }

    expect(body.input[0]).toEqual({
      role: 'user',
      content: [
        {
          type: 'input_file',
          filename: 'research.pdf',
          file_data: 'data:application/pdf;base64,JVBERi0xLjQ=',
        },
        {
          type: 'input_text',
          text: 'Summarize this paper.',
        },
      ],
    })
  })

  it('maps file ContentPart to OpenAI Chat Completions file part for OpenRouter', async () => {
    const create = jest.fn().mockResolvedValue({
      id: 'resp-1',
      model: 'anthropic/claude-sonnet-4',
      object: 'chat.completion',
      created: 0,
      choices: [
        {
          index: 0,
          finish_reason: 'stop',
          message: { role: 'assistant', content: 'Done' },
        },
      ],
    })
    const client = {
      chat: { completions: { create } },
    } as unknown as OpenAI

    const adapter = new OpenAIMessageAdapter()
    await adapter.generateResponse(client, {
      model: 'anthropic/claude-sonnet-4',
      messages: [pdfMessage],
    })

    expect(create).toHaveBeenCalledTimes(1)
    const sentParams = create.mock.calls[0][0] as {
      messages: { role: string; content: unknown[] }[]
    }
    expect(sentParams.messages[0]).toEqual({
      role: 'user',
      content: [
        {
          type: 'file',
          file: {
            filename: 'research.pdf',
            file_data: 'data:application/pdf;base64,JVBERi0xLjQ=',
          },
        },
        {
          type: 'text',
          text: 'Summarize this paper.',
        },
      ],
    })
  })
})
