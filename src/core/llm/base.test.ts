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

  lookupLimit(
    limitKind: 'contextWindow' | 'maxOutputTokens',
    model: string,
    lookup: (signal: AbortSignal) => Promise<unknown>,
    signal?: AbortSignal,
  ): Promise<number | undefined> {
    return this.lookupModelLimit(limitKind, model, lookup, signal)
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

describe('BaseLLMProvider.lookupModelLimit', () => {
  afterEach(() => {
    jest.restoreAllMocks()
  })

  it('isolates contextWindow and maxOutputTokens namespaces for the same provider and model', async () => {
    const contextLookup = jest.fn().mockResolvedValue(200_000)
    const maxOutputLookup = jest.fn().mockResolvedValue(16_384)
    const provider = new ChatOnlyProvider({
      id: 'test-namespace-isolation',
      type: 'anthropic',
    })

    expect(
      await provider.lookupLimit('contextWindow', 'claude-next', contextLookup),
    ).toBe(200_000)
    expect(
      await provider.lookupLimit(
        'maxOutputTokens',
        'claude-next',
        maxOutputLookup,
      ),
    ).toBe(16_384)
    expect(
      await provider.lookupLimit('contextWindow', 'claude-next', contextLookup),
    ).toBe(200_000)
    expect(
      await provider.lookupLimit(
        'maxOutputTokens',
        'claude-next',
        maxOutputLookup,
      ),
    ).toBe(16_384)
    expect(contextLookup).toHaveBeenCalledTimes(1)
    expect(maxOutputLookup).toHaveBeenCalledTimes(1)
  })

  it('caches failed lookups for the negative TTL and retries after expiry', async () => {
    let now = 5_000_000
    jest.spyOn(Date, 'now').mockImplementation(() => now)

    const lookup = jest
      .fn()
      .mockRejectedValueOnce(new Error('timeout'))
      .mockResolvedValueOnce(32_768)
    const provider = new ChatOnlyProvider({
      id: 'test-limit-negative-ttl',
      type: 'anthropic',
    })

    expect(
      await provider.lookupLimit('maxOutputTokens', 'claude-next', lookup),
    ).toBeUndefined()
    expect(lookup).toHaveBeenCalledTimes(1)

    now += MODEL_LIMIT_NEGATIVE_CACHE_TTL_MS - 1
    expect(
      await provider.lookupLimit('maxOutputTokens', 'claude-next', lookup),
    ).toBeUndefined()
    expect(lookup).toHaveBeenCalledTimes(1)

    now += 1
    expect(
      await provider.lookupLimit('maxOutputTokens', 'claude-next', lookup),
    ).toBe(32_768)
    expect(lookup).toHaveBeenCalledTimes(2)
  })

  it('deduplicates concurrent in-flight lookups within the same namespace', async () => {
    let resolveLookup: (value: number) => void = () => {}
    const lookup = jest.fn(
      () =>
        new Promise<number>((resolve) => {
          resolveLookup = resolve
        }),
    )
    const provider = new ChatOnlyProvider({
      id: 'test-limit-dedup',
      type: 'anthropic',
    })

    const first = provider.lookupLimit('maxOutputTokens', 'claude-next', lookup)
    const second = provider.lookupLimit(
      'maxOutputTokens',
      'claude-next',
      lookup,
    )
    expect(lookup).toHaveBeenCalledTimes(1)

    resolveLookup(65_536)
    expect(await Promise.all([first, second])).toEqual([65_536, 65_536])
  })

  it('aborts the underlying lookup and evicts the cache entry when the sole caller aborts', async () => {
    const now = 6_000_000
    jest.spyOn(Date, 'now').mockImplementation(() => now)

    const controller = new AbortController()
    let receivedSignal: AbortSignal | undefined
    const lookup = jest
      .fn()
      .mockImplementationOnce((signal: AbortSignal) => {
        receivedSignal = signal
        return new Promise<number>((_resolve, reject) => {
          signal.addEventListener('abort', () => reject(new Error('Aborted')), {
            once: true,
          })
        })
      })
      .mockResolvedValueOnce(64_000)

    const provider = new ChatOnlyProvider({
      id: 'test-limit-abort-evict',
      type: 'anthropic',
    })

    const pending = provider.lookupLimit(
      'maxOutputTokens',
      'claude-aborted',
      lookup,
      controller.signal,
    )
    expect(lookup).toHaveBeenCalledTimes(1)
    expect(receivedSignal?.aborted).toBe(false)

    controller.abort()
    expect(receivedSignal?.aborted).toBe(true)
    expect(await pending).toBeUndefined()

    // Immediate retry without advancing time succeeds because the aborted
    // lookup was evicted rather than negative-cached for 60 seconds.
    expect(
      await provider.lookupLimit('maxOutputTokens', 'claude-aborted', lookup),
    ).toBe(64_000)
    expect(lookup).toHaveBeenCalledTimes(2)
  })

  it('keeps the shared lookup alive for surviving concurrent callers when one caller aborts', async () => {
    const controller1 = new AbortController()
    const controller2 = new AbortController()
    let resolveLookup: (value: number) => void = () => {}
    let receivedSignal: AbortSignal | undefined
    const lookup = jest.fn((signal: AbortSignal) => {
      receivedSignal = signal
      return new Promise<number>((resolve, reject) => {
        resolveLookup = resolve
        signal.addEventListener('abort', () => reject(new Error('Aborted')), {
          once: true,
        })
      })
    })

    const provider = new ChatOnlyProvider({
      id: 'test-limit-abort-concurrent-first',
      type: 'anthropic',
    })

    const firstCaller = provider.lookupLimit(
      'maxOutputTokens',
      'claude-shared',
      lookup,
      controller1.signal,
    )
    const secondCaller = provider.lookupLimit(
      'maxOutputTokens',
      'claude-shared',
      lookup,
      controller2.signal,
    )
    expect(lookup).toHaveBeenCalledTimes(1)

    // Aborting the first caller unblocks it immediately without cancelling the
    // shared lookup for the still-running second caller.
    controller1.abort()
    expect(await firstCaller).toBeUndefined()
    expect(receivedSignal?.aborted).toBe(false)

    resolveLookup(48_000)
    expect(await secondCaller).toBe(48_000)

    // Subsequent caller hits the cached positive value.
    expect(
      await provider.lookupLimit('maxOutputTokens', 'claude-shared', lookup),
    ).toBe(48_000)
    expect(lookup).toHaveBeenCalledTimes(1)
  })

  it('keeps the shared lookup alive for the first caller when a second concurrent caller aborts', async () => {
    const controller1 = new AbortController()
    const controller2 = new AbortController()
    let resolveLookup: (value: number) => void = () => {}
    let receivedSignal: AbortSignal | undefined
    const lookup = jest.fn((signal: AbortSignal) => {
      receivedSignal = signal
      return new Promise<number>((resolve, reject) => {
        resolveLookup = resolve
        signal.addEventListener('abort', () => reject(new Error('Aborted')), {
          once: true,
        })
      })
    })

    const provider = new ChatOnlyProvider({
      id: 'test-limit-abort-concurrent-second',
      type: 'anthropic',
    })

    const firstCaller = provider.lookupLimit(
      'maxOutputTokens',
      'claude-shared-2',
      lookup,
      controller1.signal,
    )
    const secondCaller = provider.lookupLimit(
      'maxOutputTokens',
      'claude-shared-2',
      lookup,
      controller2.signal,
    )
    expect(lookup).toHaveBeenCalledTimes(1)

    controller2.abort()
    expect(await secondCaller).toBeUndefined()
    expect(receivedSignal?.aborted).toBe(false)

    resolveLookup(52_000)
    expect(await firstCaller).toBe(52_000)
  })

  it('aborts and evicts immediately only when all concurrent callers abort', async () => {
    const controller1 = new AbortController()
    const controller2 = new AbortController()
    let receivedSignal: AbortSignal | undefined
    const lookup = jest
      .fn()
      .mockImplementationOnce((signal: AbortSignal) => {
        receivedSignal = signal
        return new Promise<number>((_resolve, reject) => {
          signal.addEventListener('abort', () => reject(new Error('Aborted')), {
            once: true,
          })
        })
      })
      .mockResolvedValueOnce(64_000)

    const provider = new ChatOnlyProvider({
      id: 'test-limit-abort-all',
      type: 'anthropic',
    })

    const firstCaller = provider.lookupLimit(
      'maxOutputTokens',
      'claude-all-aborted',
      lookup,
      controller1.signal,
    )
    const secondCaller = provider.lookupLimit(
      'maxOutputTokens',
      'claude-all-aborted',
      lookup,
      controller2.signal,
    )
    expect(lookup).toHaveBeenCalledTimes(1)

    controller1.abort()
    expect(await firstCaller).toBeUndefined()
    expect(receivedSignal?.aborted).toBe(false)

    controller2.abort()
    expect(receivedSignal?.aborted).toBe(true)
    expect(await secondCaller).toBeUndefined()

    // Immediate retry starts a fresh lookup because eviction happened on abort.
    expect(
      await provider.lookupLimit(
        'maxOutputTokens',
        'claude-all-aborted',
        lookup,
      ),
    ).toBe(64_000)
    expect(lookup).toHaveBeenCalledTimes(2)
  })

  it('returns undefined without invoking lookup when given an already-aborted signal', async () => {
    const controller = new AbortController()
    controller.abort()
    const lookup = jest.fn().mockResolvedValue(64_000)

    const provider = new ChatOnlyProvider({
      id: 'test-limit-preaborted',
      type: 'anthropic',
    })

    expect(
      await provider.lookupLimit(
        'maxOutputTokens',
        'claude-preaborted',
        lookup,
        controller.signal,
      ),
    ).toBeUndefined()
    expect(lookup).not.toHaveBeenCalled()

    // Subsequent non-aborted caller performs the lookup normally.
    expect(
      await provider.lookupLimit(
        'maxOutputTokens',
        'claude-preaborted',
        lookup,
      ),
    ).toBe(64_000)
    expect(lookup).toHaveBeenCalledTimes(1)
  })
})
