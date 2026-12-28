import type { StreamSource } from './httpTransport'

type SseBoundary = {
  index: number
  length: number
}

const LF = 10 // '\n'
const CR = 13 // '\r'

export async function* parseJsonSseStream<T>(
  body: StreamSource,
): AsyncIterable<T> {
  const decoder = new TextDecoder()
  const state = createSseBufferState<T>()

  if (isWebReadableStream(body)) {
    const reader = body.getReader()
    while (true) {
      const { value, done } = await reader.read()
      if (value) {
        const chunkText = decoder.decode(value, { stream: true })
        if (chunkText.length > 0) {
          yield* state.push(chunkText)
        }
      }
      if (done) {
        break
      }
    }
  } else {
    for await (const chunk of body) {
      if (chunk === '') continue
      // Finish any pending bytes before already-decoded text can overtake them.
      const chunkText =
        typeof chunk === 'string'
          ? decoder.decode() + chunk
          : decoder.decode(chunk, { stream: true })
      if (chunkText.length > 0) {
        yield* state.push(chunkText)
      }
    }
  }

  const tail = decoder.decode()
  if (tail) yield* state.push(tail)
  yield* state.flush()
}

function isWebReadableStream(
  body: StreamSource,
): body is ReadableStream<Uint8Array> {
  return typeof (body as ReadableStream<Uint8Array>).getReader === 'function'
}

function findSseBoundary(
  buffer: string,
  startIndex: number,
): SseBoundary | null {
  const len = buffer.length
  for (let i = startIndex; i < len - 1; i++) {
    const code = buffer.charCodeAt(i)
    if (code === LF) {
      if (buffer.charCodeAt(i + 1) === LF) {
        return { index: i, length: 2 }
      }
    } else if (code === CR) {
      const next = buffer.charCodeAt(i + 1)
      if (next === CR) {
        return { index: i, length: 2 }
      }
      if (
        next === LF &&
        i + 3 < len &&
        buffer.charCodeAt(i + 2) === CR &&
        buffer.charCodeAt(i + 3) === LF
      ) {
        return { index: i, length: 4 }
      }
    }
  }
  return null
}

function createSseBufferState<T>() {
  let pendingChunks: string[] = []
  let pendingLength = 0
  let pendingTail = ''

  function* drainBuffer(
    buffer: string,
    firstBoundary: SseBoundary,
  ): Iterable<T> {
    let offset = 0
    let boundary: SseBoundary | null = firstBoundary
    while (boundary) {
      const rawEvent = buffer.slice(offset, boundary.index)
      offset = boundary.index + boundary.length
      yield* parseSseEvent<T>(rawEvent)
      boundary = findSseBoundary(buffer, offset)
    }
    if (offset < buffer.length) {
      const remainder = offset === 0 ? buffer : buffer.slice(offset)
      pendingChunks = [remainder]
      pendingLength = remainder.length
      pendingTail = remainder.slice(-3)
    }
  }

  return {
    *push(chunkText: string): Iterable<T> {
      if (pendingLength === 0) {
        const boundary = findSseBoundary(chunkText, 0)
        if (!boundary) {
          pendingChunks = [chunkText]
          pendingLength = chunkText.length
          pendingTail = chunkText.slice(-3)
          return
        }
        yield* drainBuffer(chunkText, boundary)
        return
      }

      const overlap = pendingTail.length
      const scanWindow = pendingTail + chunkText
      const windowBoundary = findSseBoundary(scanWindow, 0)
      if (!windowBoundary) {
        pendingChunks.push(chunkText)
        pendingLength += chunkText.length
        pendingTail = scanWindow.slice(-3)
        return
      }

      const prevLen = pendingLength
      pendingChunks.push(chunkText)
      const buffer = pendingChunks.join('')
      pendingChunks = []
      pendingLength = 0
      pendingTail = ''

      yield* drainBuffer(buffer, {
        index: prevLen - overlap + windowBoundary.index,
        length: windowBoundary.length,
      })
    },
    *flush(): Iterable<T> {
      if (pendingLength === 0) {
        return
      }
      const remaining =
        pendingChunks.length === 1 ? pendingChunks[0] : pendingChunks.join('')
      pendingChunks = []
      pendingLength = 0
      pendingTail = ''
      yield* parseSseEvent<T>(remaining)
    },
  }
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
