import { ChatModel } from '../../types/chat-model.types'
import {
  LLMOptions,
  LLMRequestNonStreaming,
  LLMRequestStreaming,
} from '../../types/llm/request'
import {
  LLMResponseNonStreaming,
  LLMResponseStreaming,
} from '../../types/llm/response'
import { LLMProvider } from '../../types/provider.types'

import { BaseLLMProvider } from './base'

class ChatOnlyProvider extends BaseLLMProvider<LLMProvider> {
  async generateResponse(
    _model: ChatModel,
    _request: LLMRequestNonStreaming,
    _options?: LLMOptions,
  ): Promise<LLMResponseNonStreaming> {
    throw new Error('Not implemented')
  }

  async streamResponse(
    _model: ChatModel,
    _request: LLMRequestStreaming,
    _options?: LLMOptions,
  ): Promise<AsyncIterable<LLMResponseStreaming>> {
    throw new Error('Not implemented')
  }
}

describe('BaseLLMProvider.getEmbedding', () => {
  it('returns a rejected promise with the unsupported provider message', async () => {
    const provider = new ChatOnlyProvider({
      id: 'anthropic-custom',
      type: 'anthropic',
    })

    const result = provider.getEmbedding('text-embedding-3-small', 'hello')

    expect(result).toBeInstanceOf(Promise)
    await expect(result).rejects.toThrow(
      'Provider anthropic-custom does not support embeddings. Please use a different provider.',
    )
  })
})
