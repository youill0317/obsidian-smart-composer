export type RetryWithBackoffOptions = {
  numOfAttempts?: number
  startingDelay?: number
  timeMultiple?: number
  maxDelay?: number
  retry?: (error: unknown, attemptNumber: number) => boolean | Promise<boolean>
}

const DEFAULT_NUM_OF_ATTEMPTS = 10
const DEFAULT_STARTING_DELAY_MS = 100
const DEFAULT_TIME_MULTIPLE = 2

export async function retryWithBackoff<T>(
  request: () => Promise<T>,
  options: RetryWithBackoffOptions = {},
): Promise<T> {
  const numOfAttempts = options.numOfAttempts ?? DEFAULT_NUM_OF_ATTEMPTS
  if (!Number.isInteger(numOfAttempts) || numOfAttempts < 1) {
    throw new RangeError('numOfAttempts must be a positive integer.')
  }

  const startingDelay = options.startingDelay ?? DEFAULT_STARTING_DELAY_MS
  const timeMultiple = options.timeMultiple ?? DEFAULT_TIME_MULTIPLE
  const maxDelay = options.maxDelay ?? Number.POSITIVE_INFINITY

  for (let attempt = 1; ; attempt += 1) {
    try {
      return await request()
    } catch (error) {
      if (attempt >= numOfAttempts) {
        throw error
      }

      const shouldRetry = options.retry
        ? await options.retry(error, attempt)
        : true
      if (!shouldRetry) {
        throw error
      }

      const delay = Math.min(
        startingDelay * timeMultiple ** (attempt - 1),
        maxDelay,
      )
      if (delay > 0) {
        await new Promise<void>((resolve) => {
          setTimeout(resolve, delay)
        })
      }
    }
  }
}
