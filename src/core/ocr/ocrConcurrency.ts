/**
 * Runs an async worker over `items` with at most `concurrency` in-flight tasks.
 */
export async function runWithConcurrency<T>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<void>,
): Promise<void> {
  if (items.length === 0) return

  const limit = Math.max(1, Math.min(Math.floor(concurrency), items.length))
  let nextIndex = 0

  const workers = Array.from({ length: limit }, async () => {
    while (nextIndex < items.length) {
      const index = nextIndex++
      await worker(items[index], index)
    }
  })

  await Promise.all(workers)
}

/**
 * Returns a runner that executes async tasks strictly one at a time in FIFO
 * order, without letting a rejection stall subsequent tasks.
 */
export function createSerialRunner(): <T>(
  task: () => Promise<T>,
) => Promise<T> {
  let tail: Promise<unknown> = Promise.resolve()

  return <T>(task: () => Promise<T>): Promise<T> => {
    const run = tail.then(task, task)
    tail = run.then(
      () => undefined,
      () => undefined,
    )
    return run
  }
}
