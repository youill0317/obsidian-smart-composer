import { IndexProgress } from '../../components/chat-view/QueryProgress'
import { UpdateVaultIndexResult } from '../../types/embedding'

import {
  IndexingCoordinator,
  IndexingInProgressError,
} from './indexingCoordinator'

function createDeferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

describe('IndexingCoordinator', () => {
  it('tracks live progress snapshots, notifies subscribers, and clears state on completion', async () => {
    const coordinator = new IndexingCoordinator()
    const deferred = createDeferred<UpdateVaultIndexResult>()
    const listener = jest.fn()
    const unsubscribe = coordinator.subscribe(listener)

    let emitProgress!: (progress: IndexProgress) => void
    const runPromise = coordinator.runIndex({
      modelId: 'openai/text-embedding-3-small',
      mode: 'rebuild',
      execute: ({ onProgress }) => {
        emitProgress = onProgress
        return deferred.promise
      },
    })

    expect(coordinator.isIndexing('openai/text-embedding-3-small')).toBe(true)
    expect(coordinator.getState('openai/text-embedding-3-small')).toEqual({
      modelId: 'openai/text-embedding-3-small',
      mode: 'rebuild',
      progress: null,
      cancelling: false,
    })

    emitProgress({
      completedChunks: 5,
      totalChunks: 20,
      totalFiles: 3,
    })

    expect(coordinator.getState('openai/text-embedding-3-small')).toEqual({
      modelId: 'openai/text-embedding-3-small',
      mode: 'rebuild',
      progress: { completedChunks: 5, totalChunks: 20, totalFiles: 3 },
      cancelling: false,
    })
    expect(coordinator.getAllStates().size).toBe(1)

    deferred.resolve({ indexedFiles: 3, failedFiles: [] })
    await expect(runPromise).resolves.toEqual({
      indexedFiles: 3,
      failedFiles: [],
    })

    expect(coordinator.getState('openai/text-embedding-3-small')).toBeNull()
    expect(coordinator.getAllStates().size).toBe(0)
    expect(listener.mock.calls.length).toBeGreaterThanOrEqual(3)
    unsubscribe()
  })

  it('rejects overlapping rebuilds and removals for the same model while allowing different models concurrently', async () => {
    const coordinator = new IndexingCoordinator()
    const deferredA = createDeferred<UpdateVaultIndexResult>()
    const deferredB = createDeferred<UpdateVaultIndexResult>()

    const runA = coordinator.runIndex({
      modelId: 'model-a',
      mode: 'rebuild',
      execute: () => deferredA.promise,
    })

    await expect(
      coordinator.runIndex({
        modelId: 'model-a',
        mode: 'rebuild',
        execute: async () => ({ indexedFiles: 0, failedFiles: [] }),
      }),
    ).rejects.toThrow(IndexingInProgressError)

    await expect(
      coordinator.runRemove('model-a', async () => {}),
    ).rejects.toThrow(IndexingInProgressError)

    // A different model can run concurrently.
    const runB = coordinator.runIndex({
      modelId: 'model-b',
      mode: 'rebuild',
      execute: () => deferredB.promise,
    })
    expect(coordinator.getAllStates().size).toBe(2)

    deferredA.resolve({ indexedFiles: 1, failedFiles: [] })
    deferredB.resolve({ indexedFiles: 2, failedFiles: [] })
    await expect(runA).resolves.toEqual({ indexedFiles: 1, failedFiles: [] })
    await expect(runB).resolves.toEqual({ indexedFiles: 2, failedFiles: [] })
  })

  it('attaches incremental updates to an active unscoped rebuild and forwards live progress', async () => {
    const coordinator = new IndexingCoordinator()
    const deferred = createDeferred<UpdateVaultIndexResult>()
    const executeRebuild = jest.fn(
      ({ onProgress }: { onProgress: (progress: IndexProgress) => void }) => {
        onProgress({ completedChunks: 2, totalChunks: 10, totalFiles: 4 })
        return deferred.promise
      },
    )
    const executeUpdate = jest.fn(async () => ({
      indexedFiles: 99,
      failedFiles: [],
    }))

    const rebuildPromise = coordinator.runIndex({
      modelId: 'model-a',
      mode: 'rebuild',
      execute: executeRebuild,
    })

    const attachedProgress: IndexProgress[] = []
    const updatePromise = coordinator.runIndex({
      modelId: 'model-a',
      mode: 'update',
      onProgress: (p) => attachedProgress.push(p),
      execute: executeUpdate,
    })

    expect(executeRebuild).toHaveBeenCalledTimes(1)
    expect(executeUpdate).not.toHaveBeenCalled()
    expect(attachedProgress).toEqual([
      { completedChunks: 2, totalChunks: 10, totalFiles: 4 },
    ])

    deferred.resolve({ indexedFiles: 4, failedFiles: [] })
    await expect(rebuildPromise).resolves.toEqual({
      indexedFiles: 4,
      failedFiles: [],
    })
    await expect(updatePromise).resolves.toEqual({
      indexedFiles: 4,
      failedFiles: [],
    })
  })

  it('waits for an active scoped update or removal before starting a new incremental update', async () => {
    const coordinator = new IndexingCoordinator()
    const removeDeferred = createDeferred<undefined>()
    const events: string[] = []

    const removePromise = coordinator.runRemove('model-a', async () => {
      events.push('remove:start')
      await removeDeferred.promise
      events.push('remove:end')
    })

    const updatePromise = coordinator.runIndex({
      modelId: 'model-a',
      mode: 'update',
      execute: async () => {
        events.push('update:run')
        return { indexedFiles: 1, failedFiles: [] }
      },
    })

    await Promise.resolve()
    expect(events).toEqual(['remove:start'])

    removeDeferred.resolve(undefined)
    await removePromise
    await expect(updatePromise).resolves.toEqual({
      indexedFiles: 1,
      failedFiles: [],
    })
    expect(events).toEqual(['remove:start', 'remove:end', 'update:run'])
  })

  it('aborts the active run via cancel(modelId) and cancelAll()', async () => {
    const coordinator = new IndexingCoordinator()
    let signalA!: AbortSignal
    let signalB!: AbortSignal
    const deferredA = createDeferred<UpdateVaultIndexResult>()
    const deferredB = createDeferred<UpdateVaultIndexResult>()

    const runA = coordinator.runIndex({
      modelId: 'model-a',
      mode: 'rebuild',
      execute: ({ signal }) => {
        signalA = signal
        signal.addEventListener('abort', () => {
          deferredA.resolve({
            indexedFiles: 1,
            failedFiles: [],
            cancelled: true,
          })
        })
        return deferredA.promise
      },
    })
    const runB = coordinator.runIndex({
      modelId: 'model-b',
      mode: 'update',
      execute: ({ signal }) => {
        signalB = signal
        signal.addEventListener('abort', () => {
          deferredB.resolve({
            indexedFiles: 0,
            failedFiles: [],
            cancelled: true,
          })
        })
        return deferredB.promise
      },
    })

    expect(coordinator.cancel('non-existent')).toBe(false)
    expect(coordinator.cancel('model-a')).toBe(true)
    expect(signalA.aborted).toBe(true)
    expect(signalB.aborted).toBe(false)

    coordinator.cancelAll()
    expect(signalB.aborted).toBe(true)

    await expect(runA).resolves.toEqual({
      indexedFiles: 1,
      failedFiles: [],
      cancelled: true,
    })
    await expect(runB).resolves.toEqual({
      indexedFiles: 0,
      failedFiles: [],
      cancelled: true,
    })
    expect(coordinator.getAllStates().size).toBe(0)
  })

  it('detaches an aborted attached caller without cancelling an externally owned rebuild', async () => {
    const coordinator = new IndexingCoordinator()
    const deferred = createDeferred<UpdateVaultIndexResult>()
    let rebuildSignal!: AbortSignal

    const rebuildPromise = coordinator.runIndex({
      modelId: 'model-a',
      mode: 'rebuild',
      execute: ({ signal }) => {
        rebuildSignal = signal
        return deferred.promise
      },
    })

    const chatAbortController = new AbortController()
    const attachedPromise = coordinator.runIndex({
      modelId: 'model-a',
      mode: 'update',
      signal: chatAbortController.signal,
      execute: async () => ({ indexedFiles: 0, failedFiles: [] }),
    })

    chatAbortController.abort()
    await expect(attachedPromise).resolves.toEqual({
      indexedFiles: 0,
      failedFiles: [],
      cancelled: true,
    })
    expect(rebuildSignal.aborted).toBe(false)

    deferred.resolve({ indexedFiles: 5, failedFiles: [] })
    await expect(rebuildPromise).resolves.toEqual({
      indexedFiles: 5,
      failedFiles: [],
    })
  })
})
