import type { StreamSource } from './httpTransport'

type SseBoundary = {
  index: number
  length: number
}

const createAbortError = (signal: AbortSignal): Error => {
  if (signal.reason instanceof Error) {
    return signal.reason
  }
  const error = new Error('The operation was aborted')
  error.name = 'AbortError'
  return error
}

export async function* parseJsonSseStream<T>(
  body: StreamSource,
  signal?: AbortSignal,
): AsyncIterable<T> {
  const decoder = new TextDecoder()
  let buffer = ''

  if (isWebReadableStream(body)) {
    if (signal?.aborted) {
      void body.cancel().catch(() => {})
      throw createAbortError(signal)
    }

    const reader = body.getReader()
    let completed = false
    let onAbort: (() => void) | undefined
    let abortPromise: Promise<never> | undefined

    if (signal) {
      abortPromise = new Promise<never>((_resolve, reject) => {
        onAbort = () => {
          void reader.cancel().catch(() => {})
          reject(createAbortError(signal))
        }
        signal.addEventListener('abort', onAbort, { once: true })
      })
      abortPromise.catch(() => {})
    }

    try {
      while (true) {
        if (signal?.aborted) {
          throw createAbortError(signal)
        }
        const { value, done } = abortPromise
          ? await Promise.race([reader.read(), abortPromise])
          : await reader.read()
        if (signal?.aborted) {
          throw createAbortError(signal)
        }
        if (value) {
          buffer += decoder.decode(value, { stream: true })
        }
        yield* flushSseBuffer(buffer, (next) => {
          buffer = next
        })
        if (done) {
          completed = true
          break
        }
      }
      yield* flushSseBuffer(
        buffer,
        (next) => {
          buffer = next
        },
        true,
      )
    } finally {
      if (signal && onAbort) {
        signal.removeEventListener('abort', onAbort)
      }
      if (!completed) {
        void reader.cancel().catch(() => {})
      }
      try {
        reader.releaseLock()
      } catch {
        // Ignore if lock cannot be released while cancellation is settling
      }
    }
    return
  }

  if (signal?.aborted) {
    throw createAbortError(signal)
  }

  for await (const chunk of body) {
    if (signal?.aborted) {
      throw createAbortError(signal)
    }
    const chunkText =
      typeof chunk === 'string' ? chunk : decoder.decode(chunk as Uint8Array)
    buffer += chunkText
    yield* flushSseBuffer(buffer, (next) => {
      buffer = next
    })
  }
  if (signal?.aborted) {
    throw createAbortError(signal)
  }
  yield* flushSseBuffer(
    buffer,
    (next) => {
      buffer = next
    },
    true,
  )
}

function isWebReadableStream(
  body: StreamSource,
): body is ReadableStream<Uint8Array> {
  return typeof (body as ReadableStream<Uint8Array>).getReader === 'function'
}

function findSseBoundary(buffer: string): SseBoundary | null {
  const candidates: SseBoundary[] = []
  const lfIndex = buffer.indexOf('\n\n')
  if (lfIndex !== -1) {
    candidates.push({ index: lfIndex, length: 2 })
  }
  const crIndex = buffer.indexOf('\r\r')
  if (crIndex !== -1) {
    candidates.push({ index: crIndex, length: 2 })
  }
  const crlfIndex = buffer.indexOf('\r\n\r\n')
  if (crlfIndex !== -1) {
    candidates.push({ index: crlfIndex, length: 4 })
  }
  if (candidates.length === 0) {
    return null
  }
  return candidates.reduce((earliest, candidate) =>
    candidate.index < earliest.index ? candidate : earliest,
  )
}

function* flushSseBuffer<T>(
  buffer: string,
  updateBuffer: (next: string) => void,
  flushPartial = false,
): Iterable<T> {
  let boundary = findSseBoundary(buffer)
  while (boundary) {
    const rawEvent = buffer.slice(0, boundary.index)
    buffer = buffer.slice(boundary.index + boundary.length)
    yield* parseSseEvent<T>(rawEvent)
    boundary = findSseBoundary(buffer)
  }
  if (flushPartial && buffer.length > 0) {
    yield* parseSseEvent<T>(buffer)
    buffer = ''
  }
  updateBuffer(buffer)
}

function* parseSseEvent<T>(rawEvent: string): Iterable<T> {
  const dataLines = rawEvent
    .split(/\r\n|\n|\r/)
    .filter((line) => line.startsWith('data:'))
  if (dataLines.length === 0) {
    return
  }
  const data = dataLines.map((line) => line.replace(/^data:\s?/, '')).join('\n')
  if (data && !data.startsWith('[DONE]')) {
    yield JSON.parse(data) as T
  }
}
