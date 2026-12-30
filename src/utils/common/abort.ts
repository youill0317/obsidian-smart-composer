export function createAbortError(message = 'Aborted'): Error {
  const error = new Error(message)
  error.name = 'AbortError'
  return error
}

export function isAbortError(error: unknown, signal?: AbortSignal): boolean {
  if (signal?.aborted) {
    return true
  }
  if (typeof error !== 'object' || error === null) {
    return false
  }
  const candidate = error as {
    name?: unknown
    constructor?: { name?: unknown }
  }
  if (
    candidate.name === 'AbortError' ||
    candidate.name === 'APIUserAbortError'
  ) {
    return true
  }
  return candidate.constructor?.name === 'APIUserAbortError'
}
