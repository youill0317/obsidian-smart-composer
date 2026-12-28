import { retryWithBackoff } from './retry-with-backoff'

describe('retryWithBackoff', () => {
  afterEach(() => {
    jest.restoreAllMocks()
  })

  it('executes attempt 1 immediately without scheduling a delay', async () => {
    const setTimeoutSpy = jest.spyOn(globalThis, 'setTimeout')
    const request = jest.fn().mockResolvedValue('ok')

    const result = await retryWithBackoff(request, {
      numOfAttempts: 8,
      startingDelay: 2000,
      timeMultiple: 2,
      maxDelay: 60000,
    })

    expect(result).toBe('ok')
    expect(request).toHaveBeenCalledTimes(1)
    expect(setTimeoutSpy).not.toHaveBeenCalled()
  })

  it('retries 8 times with exponential delays capped at 60000 ms and does not call retry or sleep after the final attempt', async () => {
    const delays: number[] = []
    jest
      .spyOn(globalThis, 'setTimeout')
      .mockImplementation((callback: () => void, ms?: number) => {
        delays.push(ms ?? 0)
        callback()
        return 0 as unknown as ReturnType<typeof setTimeout>
      })

    const errors = Array.from(
      { length: 8 },
      (_, i) => new Error(`429 #${i + 1}`),
    )
    let callCount = 0
    const request = jest.fn(async () => {
      const error = errors[callCount]
      callCount += 1
      throw error
    })
    const retryCalls: Array<{ error: unknown; attemptNumber: number }> = []
    const retry = jest.fn((error: unknown, attemptNumber: number) => {
      retryCalls.push({ error, attemptNumber })
      return true
    })

    await expect(
      retryWithBackoff(request, {
        numOfAttempts: 8,
        startingDelay: 2000,
        timeMultiple: 2,
        maxDelay: 60000,
        retry,
      }),
    ).rejects.toBe(errors[7])

    expect(request).toHaveBeenCalledTimes(8)
    expect(retry).toHaveBeenCalledTimes(7)
    expect(retryCalls).toEqual([
      { error: errors[0], attemptNumber: 1 },
      { error: errors[1], attemptNumber: 2 },
      { error: errors[2], attemptNumber: 3 },
      { error: errors[3], attemptNumber: 4 },
      { error: errors[4], attemptNumber: 5 },
      { error: errors[5], attemptNumber: 6 },
      { error: errors[6], attemptNumber: 7 },
    ])
    expect(delays).toEqual([2000, 4000, 8000, 16000, 32000, 60000, 60000])
  })

  it('rethrows immediately without sleeping when retry returns false', async () => {
    const setTimeoutSpy = jest.spyOn(globalThis, 'setTimeout')
    const fatalError = new Error('Invalid API key')
    const request = jest.fn().mockRejectedValue(fatalError)
    const retry = jest.fn().mockReturnValue(false)

    await expect(
      retryWithBackoff(request, {
        numOfAttempts: 8,
        startingDelay: 2000,
        timeMultiple: 2,
        maxDelay: 60000,
        retry,
      }),
    ).rejects.toBe(fatalError)

    expect(request).toHaveBeenCalledTimes(1)
    expect(retry).toHaveBeenCalledTimes(1)
    expect(retry).toHaveBeenCalledWith(fatalError, 1)
    expect(setTimeoutSpy).not.toHaveBeenCalled()
  })

  it('resolves when a retry attempt succeeds', async () => {
    const delays: number[] = []
    jest
      .spyOn(globalThis, 'setTimeout')
      .mockImplementation((callback: () => void, ms?: number) => {
        delays.push(ms ?? 0)
        callback()
        return 0 as unknown as ReturnType<typeof setTimeout>
      })

    const request = jest
      .fn<Promise<string>, []>()
      .mockRejectedValueOnce(new Error('Rate limit 1'))
      .mockRejectedValueOnce(new Error('Rate limit 2'))
      .mockResolvedValueOnce('recovered')
    const retry = jest.fn().mockReturnValue(true)

    const result = await retryWithBackoff(request, {
      numOfAttempts: 8,
      startingDelay: 2000,
      timeMultiple: 2,
      maxDelay: 60000,
      retry,
    })

    expect(result).toBe('recovered')
    expect(request).toHaveBeenCalledTimes(3)
    expect(retry).toHaveBeenCalledTimes(2)
    expect(delays).toEqual([2000, 4000])
  })

  it('throws a RangeError when numOfAttempts is not a positive integer', async () => {
    await expect(
      retryWithBackoff(async () => 'ok', { numOfAttempts: 0 }),
    ).rejects.toThrow(RangeError)
    await expect(
      retryWithBackoff(async () => 'ok', { numOfAttempts: 1.5 }),
    ).rejects.toThrow(RangeError)
  })
})
