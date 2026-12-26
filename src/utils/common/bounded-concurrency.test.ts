import { clampConcurrency, mapWithConcurrency } from './bounded-concurrency'

describe('clampConcurrency', () => {
  it('clamps finite values to [min, max] and truncates floats', () => {
    expect(clampConcurrency(3, 1, 5, 3)).toBe(3)
    expect(clampConcurrency(0, 1, 5, 3)).toBe(1)
    expect(clampConcurrency(-10, 1, 5, 3)).toBe(1)
    expect(clampConcurrency(99, 1, 5, 3)).toBe(5)
    expect(clampConcurrency(2.9, 1, 5, 3)).toBe(2)
  })

  it('returns fallback for non-finite values', () => {
    expect(clampConcurrency(Number.NaN, 1, 5, 3)).toBe(3)
    expect(clampConcurrency(Number.POSITIVE_INFINITY, 1, 5, 3)).toBe(3)
    expect(clampConcurrency(Number.NEGATIVE_INFINITY, 1, 5, 3)).toBe(3)
  })
})

describe('mapWithConcurrency', () => {
  it('throws RangeError for non-positive or non-integer concurrency', async () => {
    await expect(mapWithConcurrency([1], 0, async (x) => x)).rejects.toThrow(
      RangeError,
    )
    await expect(mapWithConcurrency([1], -2, async (x) => x)).rejects.toThrow(
      RangeError,
    )
    await expect(mapWithConcurrency([1], 1.5, async (x) => x)).rejects.toThrow(
      RangeError,
    )
    await expect(
      mapWithConcurrency([1], Number.NaN, async (x) => x),
    ).rejects.toThrow(RangeError)
  })

  it('returns an empty array for empty inputs', async () => {
    const worker = jest.fn(async (x: number) => x)
    expect(await mapWithConcurrency([], 4, worker)).toEqual([])
    expect(worker).not.toHaveBeenCalled()
  })

  it('caps in-flight concurrency and preserves input index order', async () => {
    const items = [0, 1, 2, 3, 4, 5, 6, 7]
    let inFlight = 0
    let maxInFlight = 0

    const results = await mapWithConcurrency(items, 3, async (item, index) => {
      inFlight += 1
      maxInFlight = Math.max(maxInFlight, inFlight)
      // Reverse delay so later items resolve before earlier items.
      await new Promise((resolve) => setTimeout(resolve, (8 - index) * 4))
      inFlight -= 1
      return `item-${item}`
    })

    expect(maxInFlight).toBe(3)
    expect(results).toEqual(items.map((item) => `item-${item}`))
  })

  it('stops dispatching new items when shouldContinue returns false', async () => {
    const started: number[] = []
    let keepGoing = true

    await mapWithConcurrency(
      [0, 1, 2, 3, 4],
      2,
      async (item) => {
        started.push(item)
        if (item === 1) {
          keepGoing = false
        }
        await new Promise((resolve) => setTimeout(resolve, 5))
        return item
      },
      { shouldContinue: () => keepGoing },
    )

    expect(started).toEqual([0, 1])
  })

  it('stops dispatching on first error, waits for active workers to settle, and rethrows first error', async () => {
    const started: number[] = []
    let secondSettled = false
    const firstErr = new Error('first failure')
    const secondErr = new Error('second failure')

    await expect(
      mapWithConcurrency([0, 1, 2, 3], 2, async (item) => {
        started.push(item)
        if (item === 0) {
          await new Promise((resolve) => setTimeout(resolve, 5))
          throw firstErr
        }
        if (item === 1) {
          await new Promise((resolve) => setTimeout(resolve, 20))
          secondSettled = true
          throw secondErr
        }
        return item
      }),
    ).rejects.toThrow(firstErr)

    expect(started).toEqual([0, 1])
    expect(secondSettled).toBe(true)
  })
})
