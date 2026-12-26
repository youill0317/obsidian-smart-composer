import { IndexProgress } from '../../components/chat-view/QueryProgress'
import { UpdateVaultIndexResult } from '../../types/embedding'
import { createAbortError } from '../../utils/common/abort'

export type IndexingMode = 'rebuild' | 'update' | 'remove'

export type ModelIndexingState = {
  modelId: string
  mode: IndexingMode
  progress: IndexProgress | null
  cancelling: boolean
}

export class IndexingInProgressError extends Error {
  readonly modelId: string
  readonly activeMode: IndexingMode

  constructor(modelId: string, activeMode: IndexingMode) {
    super(`Indexing is already in progress for model "${modelId}".`)
    this.name = 'IndexingInProgressError'
    this.modelId = modelId
    this.activeMode = activeMode
  }
}

type ActiveRun = {
  modelId: string
  mode: IndexingMode
  scoped: boolean
  progress: IndexProgress | null
  cancelling: boolean
  controller: AbortController
  promise: Promise<UpdateVaultIndexResult>
  progressListeners: Set<(progress: IndexProgress) => void>
  activeCallers: number
}

type RunIndexParams = {
  modelId: string
  mode: 'rebuild' | 'update'
  scoped?: boolean
  signal?: AbortSignal
  onProgress?: (progress: IndexProgress) => void
  execute: (context: {
    signal: AbortSignal
    onProgress: (progress: IndexProgress) => void
  }) => Promise<UpdateVaultIndexResult>
}

function awaitWithSignal<T>(
  promise: Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  if (!signal) {
    return promise
  }
  if (signal.aborted) {
    return Promise.reject(createAbortError())
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      reject(createAbortError())
    }
    signal.addEventListener('abort', onAbort, { once: true })
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort)
        resolve(value)
      },
      (error: unknown) => {
        signal.removeEventListener('abort', onAbort)
        reject(error)
      },
    )
  })
}

export class IndexingCoordinator {
  private activeRuns = new Map<string, ActiveRun>()
  private listeners = new Set<() => void>()

  getState(modelId: string): ModelIndexingState | null {
    const run = this.activeRuns.get(modelId)
    if (!run) return null
    return {
      modelId: run.modelId,
      mode: run.mode,
      progress: run.progress,
      cancelling: run.cancelling,
    }
  }

  getAllStates(): Map<string, ModelIndexingState> {
    const snapshot = new Map<string, ModelIndexingState>()
    for (const [modelId, run] of this.activeRuns.entries()) {
      snapshot.set(modelId, {
        modelId: run.modelId,
        mode: run.mode,
        progress: run.progress,
        cancelling: run.cancelling,
      })
    }
    return snapshot
  }

  isIndexing(modelId: string): boolean {
    return this.activeRuns.has(modelId)
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  private notify(): void {
    for (const listener of [...this.listeners]) {
      try {
        listener()
      } catch (error) {
        console.error('Error in indexing coordinator listener:', error)
      }
    }
  }

  cancel(modelId: string): boolean {
    const run = this.activeRuns.get(modelId)
    if (!run) {
      return false
    }
    if (!run.cancelling) {
      run.cancelling = true
      this.notify()
    }
    if (!run.controller.signal.aborted) {
      run.controller.abort()
    }
    return true
  }

  cancelAll(): void {
    for (const modelId of [...this.activeRuns.keys()]) {
      this.cancel(modelId)
    }
  }

  async runIndex(params: RunIndexParams): Promise<UpdateVaultIndexResult> {
    const {
      modelId,
      mode,
      scoped = false,
      signal,
      onProgress,
      execute,
    } = params

    if (signal?.aborted) {
      return { indexedFiles: 0, failedFiles: [], cancelled: true }
    }

    for (;;) {
      const existing = this.activeRuns.get(modelId)
      if (!existing) {
        break
      }

      // Never allow overlapping rebuilds for the same model.
      if (mode === 'rebuild') {
        throw new IndexingInProgressError(modelId, existing.mode)
      }

      // Incremental update can attach to an active unscoped update or rebuild.
      if (
        (existing.mode === 'rebuild' || existing.mode === 'update') &&
        !existing.scoped
      ) {
        return await this.attachToRun(existing, { signal, onProgress })
      }

      // Otherwise (active remove or scoped update), wait for it to finish
      // before acquiring the per-model lock for our incremental update.
      try {
        await awaitWithSignal(existing.promise, signal)
      } catch (error) {
        if (signal?.aborted) {
          return { indexedFiles: 0, failedFiles: [], cancelled: true }
        }
        // If the preceding run failed, proceed to acquire the lock and run our update.
        void error
      }
    }

    const controller = new AbortController()
    const progressListeners = new Set<(progress: IndexProgress) => void>()
    if (onProgress) {
      progressListeners.add(onProgress)
    }

    const run: ActiveRun = {
      modelId,
      mode,
      scoped,
      progress: null,
      cancelling: false,
      controller,
      promise: Promise.resolve({ indexedFiles: 0, failedFiles: [] }),
      progressListeners,
      activeCallers: 1,
    }

    const handleProgress = (progress: IndexProgress) => {
      run.progress = progress
      for (const listener of [...run.progressListeners]) {
        try {
          listener(progress)
        } catch (error) {
          console.error('Error in indexing progress listener:', error)
        }
      }
      this.notify()
    }

    const onCallerAbort = () => {
      if (onProgress) {
        run.progressListeners.delete(onProgress)
      }
      run.activeCallers = Math.max(0, run.activeCallers - 1)
      if (run.activeCallers === 0) {
        this.cancel(modelId)
      }
    }

    if (signal) {
      signal.addEventListener('abort', onCallerAbort, { once: true })
    }

    const runPromise = (async () => {
      try {
        return await execute({
          signal: controller.signal,
          onProgress: handleProgress,
        })
      } finally {
        if (signal) {
          signal.removeEventListener('abort', onCallerAbort)
        }
        if (this.activeRuns.get(modelId) === run) {
          this.activeRuns.delete(modelId)
          this.notify()
        }
      }
    })()

    run.promise = runPromise
    this.activeRuns.set(modelId, run)
    this.notify()

    return await runPromise
  }

  async runRemove(
    modelId: string,
    execute: () => Promise<void>,
  ): Promise<void> {
    const existing = this.activeRuns.get(modelId)
    if (existing) {
      throw new IndexingInProgressError(modelId, existing.mode)
    }

    const controller = new AbortController()
    const run: ActiveRun = {
      modelId,
      mode: 'remove',
      scoped: false,
      progress: null,
      cancelling: false,
      controller,
      promise: Promise.resolve({ indexedFiles: 0, failedFiles: [] }),
      progressListeners: new Set(),
      activeCallers: 1,
    }

    const runPromise = (async () => {
      try {
        await execute()
        return { indexedFiles: 0, failedFiles: [] }
      } finally {
        if (this.activeRuns.get(modelId) === run) {
          this.activeRuns.delete(modelId)
          this.notify()
        }
      }
    })()

    run.promise = runPromise
    this.activeRuns.set(modelId, run)
    this.notify()

    await runPromise
  }

  private async attachToRun(
    run: ActiveRun,
    options: {
      signal?: AbortSignal
      onProgress?: (progress: IndexProgress) => void
    },
  ): Promise<UpdateVaultIndexResult> {
    const { signal, onProgress } = options
    if (signal?.aborted) {
      return { indexedFiles: 0, failedFiles: [], cancelled: true }
    }

    run.activeCallers += 1
    if (onProgress) {
      run.progressListeners.add(onProgress)
      if (run.progress) {
        onProgress(run.progress)
      }
    }

    let detachedByAbort = false
    const onCallerAbort = () => {
      detachedByAbort = true
      if (onProgress) {
        run.progressListeners.delete(onProgress)
      }
      run.activeCallers = Math.max(0, run.activeCallers - 1)
      if (run.activeCallers === 0) {
        this.cancel(run.modelId)
      }
    }

    if (signal) {
      signal.addEventListener('abort', onCallerAbort, { once: true })
    }

    try {
      return await awaitWithSignal(run.promise, signal)
    } catch (error) {
      if (detachedByAbort || signal?.aborted) {
        return { indexedFiles: 0, failedFiles: [], cancelled: true }
      }
      throw error
    } finally {
      if (signal) {
        signal.removeEventListener('abort', onCallerAbort)
      }
      if (onProgress) {
        run.progressListeners.delete(onProgress)
      }
      if (!detachedByAbort) {
        run.activeCallers = Math.max(0, run.activeCallers - 1)
      }
    }
  }
}
