import { Readable } from 'stream'

import type { StreamSource } from './httpTransport'
import { parseJsonSseStream } from './sse'

const encoder = new TextEncoder()

function toWebStream(
  chunks: (string | Uint8Array)[],
): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(
          typeof chunk === 'string' ? encoder.encode(chunk) : chunk,
        )
      }
      controller.close()
    },
  })
}

function toNodeBufferStream(chunks: string[]): NodeJS.ReadableStream {
  return Readable.from(chunks.map((chunk) => Buffer.from(chunk, 'utf8')))
}

function toNodeStringStream(chunks: string[]): NodeJS.ReadableStream {
  return Readable.from(chunks)
}

async function collectEvents<T>(source: StreamSource): Promise<T[]> {
  const events: T[] = []
  for await (const event of parseJsonSseStream<T>(source)) {
    events.push(event)
  }
  return events
}

describe('parseJsonSseStream', () => {
  it.each(['Node', 'Web'])(
    'preserves split UTF-8 bytes on %s streams',
    async (kind) => {
      const event = { type: 'response.output_text.delta', delta: '한글🙂' }
      const bytes = Buffer.from(
        `data: ${JSON.stringify(event)}\r\n\r\ndata: "끝"`,
      )

      for (let i = 1; i < bytes.length; i++) {
        const chunks = [bytes.subarray(0, i), bytes.subarray(i)]
        const stream =
          kind === 'Node' ? Readable.from(chunks) : toWebStream(chunks)
        expect(await collectEvents(stream)).toEqual([event, '끝'])
      }
    },
  )

  it('keeps pending bytes in order when a Node stream switches to text', async () => {
    const bytes = Buffer.from('한글')
    const stream = Readable.from([
      'data: "',
      bytes.subarray(0, 1),
      '',
      // Complete 한 but leave 글 truncated before switching to text.
      bytes.subarray(1, -1),
      '끝"',
      Buffer.from('\n\ndata: "다음"'),
    ])
    expect(await collectEvents(stream)).toEqual(['한\uFFFD끝', '다음'])
  })

  const factories: Array<{
    name: string
    create: (chunks: string[]) => StreamSource
  }> = [
    { name: 'Web ReadableStream', create: toWebStream },
    { name: 'Node Buffer stream', create: toNodeBufferStream },
    { name: 'Node string stream', create: toNodeStringStream },
  ]

  describe.each(factories)('$name', ({ create }) => {
    it('parses events separated by LF, CR, and CRLF delimiters', async () => {
      const payload =
        'data: {"id":1}\n\n' + 'data: {"id":2}\r\r' + 'data: {"id":3}\r\n\r\n'

      const events = await collectEvents<{ id: number }>(create([payload]))
      expect(events).toEqual([{ id: 1 }, { id: 2 }, { id: 3 }])
    })

    it('handles mixed line endings by selecting the earliest boundary', async () => {
      // '\r\r\n\r\n' has '\r\r' at index 0 and '\r\n\r\n' at index 1.
      // Selecting index 0 leaves '\n\r\n' before the next event.
      const payload =
        'data: {"id":1}\r\r\n\r\ndata: {"id":2}\r\n\ndata: {"id":3}\r\n\r\rdata: {"id":4}\n\n'

      const events = await collectEvents<{ id: number }>(create([payload]))
      expect(events).toEqual([{ id: 1 }, { id: 2 }, { id: 3 }, { id: 4 }])
    })

    it('handles CRLF boundary split at every possible byte offset', async () => {
      const splits: string[][] = [
        ['data: {"id":1}\r', '\n\r\ndata: {"id":2}\r\n\r\n'],
        ['data: {"id":1}\r\n', '\r\ndata: {"id":2}\r\n\r\n'],
        ['data: {"id":1}\r\n\r', '\ndata: {"id":2}\r\n\r\n'],
        ['data: {"id":1}', '\r', '\n', '\r', '\n', 'data: {"id":2}\r\n\r\n'],
      ]

      for (const chunks of splits) {
        const events = await collectEvents<{ id: number }>(create(chunks))
        expect(events).toEqual([{ id: 1 }, { id: 2 }])
      }
    })

    it('handles LF and CR boundaries split across chunks', async () => {
      const lfEvents = await collectEvents<{ id: number }>(
        create(['data: {"id":1}\n', '\ndata: {"id":2}\n', '\n']),
      )
      expect(lfEvents).toEqual([{ id: 1 }, { id: 2 }])

      const crEvents = await collectEvents<{ id: number }>(
        create(['data: {"id":1}\r', '\rdata: {"id":2}\r', '\r']),
      )
      expect(crEvents).toEqual([{ id: 1 }, { id: 2 }])
    })

    it('handles multi-line data events and non-data fields', async () => {
      const chunks = [
        ': keep-alive\n\n',
        'event: message\nid: 42\ndata: {"a":\n',
        'data: 1,\n',
        'data:"b":"ok"}\n\n',
      ]

      const events = await collectEvents<{ a: number; b: string }>(
        create(chunks),
      )
      expect(events).toEqual([{ a: 1, b: 'ok' }])
    })

    it('ignores [DONE] sentinel and empty events', async () => {
      const chunks = [
        '\n\n\r\n\r\n',
        'data: {"ok":true}\n\n',
        'data: [DONE]\n\n',
        'data: {"after":true}\n\n',
      ]

      const events = await collectEvents<Record<string, boolean>>(
        create(chunks),
      )
      expect(events).toEqual([{ ok: true }, { after: true }])
    })

    it('flushes a partial trailing event when the stream closes', async () => {
      const chunks = ['data: {"id":1}\n\ndata: {"id":', '2}']

      const events = await collectEvents<{ id: number }>(create(chunks))
      expect(events).toEqual([{ id: 1 }, { id: 2 }])
    })

    it('ignores empty chunks without moving offset backwards', async () => {
      const chunks = [
        '',
        'data: {"id":1}\r\n',
        '',
        '\r',
        '',
        '\n',
        '',
        'data: {"id":2}',
        '',
      ]

      const events = await collectEvents<{ id: number }>(create(chunks))
      expect(events).toEqual([{ id: 1 }, { id: 2 }])
    })
  })

  describe('linear scaling', () => {
    function buildChunkedLargePayload(
      totalBytes: number,
      chunkSize = 4096,
    ): string[] {
      const prefix = 'data: {"text":"'
      const suffix = '"}\n\n'
      const textLen = Math.max(1, totalBytes - prefix.length - suffix.length)
      const fullPayload = `${prefix}${'a'.repeat(textLen)}${suffix}`
      const chunks: string[] = []
      for (let i = 0; i < fullPayload.length; i += chunkSize) {
        chunks.push(fullPayload.slice(i, i + chunkSize))
      }
      return chunks
    }

    it('parses a 512 KiB event split into 4 KiB chunks in linear time', async () => {
      const smallChunks = buildChunkedLargePayload(128 * 1024, 4096)
      const largeChunks = buildChunkedLargePayload(512 * 1024, 4096)

      // Warm up JIT
      await collectEvents<{ text: string }>(toWebStream(smallChunks))

      const smallStart = performance.now()
      const smallEvents = await collectEvents<{ text: string }>(
        toWebStream(smallChunks),
      )
      const smallMs = performance.now() - smallStart

      const largeStart = performance.now()
      const largeEvents = await collectEvents<{ text: string }>(
        toWebStream(largeChunks),
      )
      const largeMs = performance.now() - largeStart

      expect(smallEvents).toHaveLength(1)
      expect(largeEvents).toHaveLength(1)
      expect(largeEvents[0].text.length).toBe(
        512 * 1024 - 'data: {"text":""}\n\n'.length,
      )
      // 4x payload should stay well below quadratic (16x) growth and under generous wall-clock headroom
      expect(largeMs).toBeLessThan(Math.max(smallMs * 10, 50))
    })

    it('parses a 5,000-event single chunk in linear time', async () => {
      const makeChunk = (count: number) =>
        Array.from(
          { length: count },
          (_, i) => `data: {"index":${i},"delta":"tok"}\n\n`,
        ).join('')

      const smallChunk = makeChunk(1000)
      const largeChunk = makeChunk(5000)

      // Warm up JIT
      await collectEvents<{ index: number; delta: string }>(
        toWebStream([smallChunk]),
      )

      const smallStart = performance.now()
      const smallEvents = await collectEvents<{ index: number; delta: string }>(
        toWebStream([smallChunk]),
      )
      const smallMs = performance.now() - smallStart

      const largeStart = performance.now()
      const largeEvents = await collectEvents<{ index: number; delta: string }>(
        toWebStream([largeChunk]),
      )
      const largeMs = performance.now() - largeStart

      expect(smallEvents).toHaveLength(1000)
      expect(largeEvents).toHaveLength(5000)
      expect(largeEvents[0]).toEqual({ index: 0, delta: 'tok' })
      expect(largeEvents[4999]).toEqual({ index: 4999, delta: 'tok' })
      // 5x event count should stay well below quadratic (25x) growth
      expect(largeMs).toBeLessThan(Math.max(smallMs * 12, 100))
    })
  })
})
