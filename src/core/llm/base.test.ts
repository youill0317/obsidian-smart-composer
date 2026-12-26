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

import { BaseLLMProvider, MODEL_LIMIT_NEGATIVE_CACHE_TTL_MS } from './base'

class ChatOnlyProvider extends BaseLLMProvider<LLMProvider> {
  private lookupImpl?: (model: string) => Promise<unknown>

  constructor(
    provider: LLMProvider,
    lookupImpl?: (model: string) => Promise<unknown>,
  ) {
    super(provider)
    this.lookupImpl = lookupImpl
  }

  override getContextWindow(model: string): Promise<number | undefined> {
    const lookupImpl = this.lookupImpl
    if (!lookupImpl) {
      return super.getContextWindow(model)
    }
    return this.lookupContextWindow(model, () => lookupImpl(model))
  }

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

describe('BaseLLMProvider.lookupContextWindow', () => {
  afterEach(() => {
    jest.restoreAllMocks()
  })

  it('caches positive integer context windows for the session', async () => {
    let now = 1_000_000
    jest.spyOn(Date, 'now').mockImplementation(() => now)

    const lookup = jest.fn().mockResolvedValue(131072)
    const provider = new ChatOnlyProvider(
      { id: 'test-positive-cache', type: 'ollama' },
      lookup,
    )

    expect(await provider.getContextWindow('llama3')).toBe(131072)
    now += MODEL_LIMIT_NEGATIVE_CACHE_TTL_MS * 10
    expect(await provider.getContextWindow('llama3')).toBe(131072)
    expect(lookup).toHaveBeenCalledTimes(1)
  })

  it('caches undefined lookups for the negative TTL and retries cleanly after expiry', async () => {
    let now = 2_000_000
    jest.spyOn(Date, 'now').mockImplementation(() => now)

    const lookup = jest
      .fn()
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce(65536)
    const provider = new ChatOnlyProvider(
      { id: 'test-negative-undefined', type: 'ollama' },
      lookup,
    )

    expect(await provider.getContextWindow('qwen2.5')).toBeUndefined()
    expect(lookup).toHaveBeenCalledTimes(1)

    // Still within cooldown TTL: returns cached undefined without retrying
    now += MODEL_LIMIT_NEGATIVE_CACHE_TTL_MS - 1
    expect(await provider.getContextWindow('qwen2.5')).toBeUndefined()
    expect(lookup).toHaveBeenCalledTimes(1)

    // At/after cooldown TTL: retries and caches the recovered positive window
    now += 1
    expect(await provider.getContextWindow('qwen2.5')).toBe(65536)
    expect(lookup).toHaveBeenCalledTimes(2)

    // Subsequent calls after recovery remain cached for the session
    now += MODEL_LIMIT_NEGATIVE_CACHE_TTL_MS * 5
    expect(await provider.getContextWindow('qwen2.5')).toBe(65536)
    expect(lookup).toHaveBeenCalledTimes(2)
  })

  it('caches rejected lookups for the negative TTL and retries after expiry', async () => {
    let now = 3_000_000
    jest.spyOn(Date, 'now').mockImplementation(() => now)

    const lookup = jest
      .fn()
      .mockRejectedValueOnce(new Error('ECONNREFUSED'))
      .mockResolvedValueOnce(32768)
    const provider = new ChatOnlyProvider(
      { id: 'test-negative-rejected', type: 'ollama' },
      lookup,
    )

    expect(await provider.getContextWindow('mistral')).toBeUndefined()
    expect(await provider.getContextWindow('mistral')).toBeUndefined()
    expect(lookup).toHaveBeenCalledTimes(1)

    now += MODEL_LIMIT_NEGATIVE_CACHE_TTL_MS
    expect(await provider.getContextWindow('mistral')).toBe(32768)
    expect(lookup).toHaveBeenCalledTimes(2)
  })

  it('treats non-integer and non-positive values as negative lookups', async () => {
    let now = 4_000_000
    jest.spyOn(Date, 'now').mockImplementation(() => now)

    const lookup = jest
      .fn()
      .mockResolvedValueOnce(12.5)
      .mockResolvedValueOnce(0)
      .mockResolvedValueOnce(-100)
      .mockResolvedValueOnce(8192)
    const provider = new ChatOnlyProvider(
      { id: 'test-non-integer', type: 'ollama' },
      lookup,
    )

    expect(await provider.getContextWindow('custom')).toBeUndefined()
    expect(lookup).toHaveBeenCalledTimes(1)

    now += MODEL_LIMIT_NEGATIVE_CACHE_TTL_MS
    expect(await provider.getContextWindow('custom')).toBeUndefined()
    expect(lookup).toHaveBeenCalledTimes(2)

    now += MODEL_LIMIT_NEGATIVE_CACHE_TTL_MS
    expect(await provider.getContextWindow('custom')).toBeUndefined()
    expect(lookup).toHaveBeenCalledTimes(3)

    now += MODEL_LIMIT_NEGATIVE_CACHE_TTL_MS
    expect(await provider.getContextWindow('custom')).toBe(8192)
    expect(lookup).toHaveBeenCalledTimes(4)
  })

  it('deduplicates concurrent in-flight lookups for the same provider and model', async () => {
    let resolveLookup: (value: number) => void = () => {}
    const lookup = jest.fn(
      () =>
        new Promise<number>((resolve) => {
          resolveLookup = resolve
        }),
    )
    const provider = new ChatOnlyProvider(
      { id: 'test-dedup-inflight', type: 'ollama' },
      lookup,
    )

    const first = provider.getContextWindow('llama3.2')
    const second = provider.getContextWindow('llama3.2')
    expect(lookup).toHaveBeenCalledTimes(1)

    resolveLookup(16384)
    expect(await Promise.all([first, second])).toEqual([16384, 16384])
  })
})
