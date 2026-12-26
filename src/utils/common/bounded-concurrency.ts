export type MapWithConcurrencyOptions = {
  shouldContinue?: () => boolean
}

export function clampConcurrency(
  value: number,
  min: number,
  max: number,
  fallback: number,
): number {
  if (!Number.isFinite(value)) return fallback
  return Math.min(max, Math.max(min, Math.trunc(value)))
}

/**
 * Runs an async worker over `items` with at most `concurrency` in-flight calls
 * while preserving the original input index order in the returned array.
 *
 * Stops dispatching new items as soon as `shouldContinue` returns `false` or
 * any worker rejects, waits for all active workers to settle, and rethrows the
 * first error if one occurred.
 */
export async function mapWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>,
  options?: MapWithConcurrencyOptions,
): Promise<R[]> {
  if (!Number.isInteger(concurrency) || concurrency < 1) {
    throw new RangeError('Concurrency limit must be a positive integer.')
  }
  if (items.length === 0) {
    return []
  }

  const results = new Array<R>(items.length)
  let nextIndex = 0
  let hasError = false
  let firstError: unknown

  const runWorker = async (): Promise<void> => {
    while (
      !hasError &&
      options?.shouldContinue?.() !== false &&
      nextIndex < items.length
    ) {
      const index = nextIndex
      nextIndex += 1
      try {
        results[index] = await worker(items[index], index)
      } catch (error) {
        if (!hasError) {
          hasError = true
          firstError = error
        }
        return
      }
    }
  }

  const workerCount = Math.min(concurrency, items.length)
  await Promise.all(Array.from({ length: workerCount }, () => runWorker()))

  if (hasError) {
    throw firstError
  }

  return results
}
