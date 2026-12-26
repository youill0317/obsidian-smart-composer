import type { LookupAddress } from 'dns'
import type { ClientRequest, IncomingHttpHeaders, IncomingMessage } from 'http'
import type { RequestOptions as HttpsRequestOptions } from 'https'
import type { Readable, Transform } from 'stream'

import { Platform, RequestUrlParam, RequestUrlResponse } from 'obsidian'

export const MAX_FETCHED_TEXT_LENGTH = 500_000
export const MAX_RESPONSE_BYTES = MAX_FETCHED_TEXT_LENGTH + 64 * 1024
export const MAX_TITLE_SCAN_BYTES = 64 * 1024
export const MAX_REDIRECTS = 5
const REQUEST_TIMEOUT_MS = 30_000
const RAW_TEXT_TAGS = new Set(['title', 'script', 'style', 'textarea', 'xmp'])

const REDIRECT_STATUS_CODES = new Set([301, 302, 303, 307, 308])
const CROSS_ORIGIN_SENSITIVE_HEADERS = new Set([
  'authorization',
  'proxy-authorization',
  'cookie',
  'cookie2',
])

const parseIPv4 = (ip: string): [number, number, number, number] | null => {
  const parts = ip.split('.')
  if (parts.length !== 4) return null
  const octets: number[] = []
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null
    const value = Number(part)
    if (!Number.isInteger(value) || value < 0 || value > 255) return null
    octets.push(value)
  }
  return [octets[0], octets[1], octets[2], octets[3]]
}

const isNonPublicIPv4Octets = (
  octets: [number, number, number, number],
): boolean => {
  const [a, b, c] = octets
  return (
    a === 0 || // 0.0.0.0/8 ("this network")
    a === 10 || // 10.0.0.0/8 (RFC 1918)
    (a === 100 && b >= 64 && b <= 127) || // 100.64.0.0/10 (CGNAT)
    a === 127 || // 127.0.0.0/8 (loopback)
    (a === 169 && b === 254) || // 169.254.0.0/16 (link-local)
    (a === 172 && b >= 16 && b <= 31) || // 172.16.0.0/12 (RFC 1918)
    (a === 192 && b === 0 && c === 0) || // 192.0.0.0/24 (IETF protocol assignments)
    (a === 192 && b === 0 && c === 2) || // 192.0.2.0/24 (TEST-NET-1)
    (a === 192 && b === 88 && c === 99) || // 192.88.99.0/24 (6to4 relay)
    (a === 192 && b === 168) || // 192.168.0.0/16 (RFC 1918)
    (a === 198 && (b === 18 || b === 19)) || // 198.18.0.0/15 (benchmarking)
    (a === 198 && b === 51 && c === 100) || // 198.51.100.0/24 (TEST-NET-2)
    (a === 203 && b === 0 && c === 113) || // 203.0.113.0/24 (TEST-NET-3)
    a >= 224 // 224.0.0.0/4 (multicast) and 240.0.0.0/4 (reserved/broadcast)
  )
}

const parseIPv6 = (ip: string): number[] | null => {
  if (!ip || ip.includes('%')) return null
  const normalized =
    ip.startsWith('[') && ip.endsWith(']') ? ip.slice(1, -1) : ip
  if (!normalized.includes(':')) return null

  const doubleColonParts = normalized.split('::')
  if (doubleColonParts.length > 2) return null

  const parseSegmentList = (segmentStr: string): number[] | null => {
    if (!segmentStr) return []
    const segments = segmentStr.split(':')
    const values: number[] = []
    for (let i = 0; i < segments.length; i++) {
      const seg = segments[i]
      if (seg.includes('.')) {
        // Embedded IPv4 is only valid as the final segment.
        if (i !== segments.length - 1) return null
        const ipv4 = parseIPv4(seg)
        if (!ipv4) return null
        values.push((ipv4[0] << 8) | ipv4[1], (ipv4[2] << 8) | ipv4[3])
      } else {
        if (!/^[0-9a-f]{1,4}$/i.test(seg)) return null
        values.push(parseInt(seg, 16))
      }
    }
    return values
  }

  if (doubleColonParts.length === 1) {
    const groups = parseSegmentList(doubleColonParts[0])
    return groups && groups.length === 8 ? groups : null
  }

  const left = parseSegmentList(doubleColonParts[0])
  const right = parseSegmentList(doubleColonParts[1])
  if (!left || !right) return null
  const missing = 8 - (left.length + right.length)
  if (missing < 1) return null
  return [...left, ...new Array<number>(missing).fill(0), ...right]
}

const isNonPublicIPv6Groups = (groups: number[]): boolean => {
  const [g0, g1, g2] = groups
  // Only IANA Global Unicast (2000::/3) is publicly routable; this rejects
  // ::/128, ::1, ::ffff:0:0/96 (IPv4-mapped), ::/96, 64:ff9b::/96, 100::/64,
  // fc00::/7 (ULA), fe80::/10 (link-local), fec0::/10, ff00::/8 (multicast),
  // and all other reserved prefixes.
  if ((g0 & 0xe000) !== 0x2000) return true

  // Special-purpose ranges inside 2000::/3
  if (g0 === 0x2001 && g1 === 0x0000) return true // 2001::/32 (Teredo)
  if (g0 === 0x2001 && g1 === 0x0002 && g2 === 0x0000) return true // 2001:2::/48 (benchmarking)
  if (g0 === 0x2001 && (g1 & 0xfff0) === 0x0010) return true // 2001:10::/28 (ORCHID)
  if (g0 === 0x2001 && (g1 & 0xfff0) === 0x0020) return true // 2001:20::/28 (ORCHIDv2)
  if (g0 === 0x2001 && g1 === 0x0db8) return true // 2001:db8::/32 (documentation)
  if (g0 === 0x2002) return true // 2002::/16 (6to4)

  return false
}

export function isPublicIpAddress(ip: string): boolean {
  const ipv4 = parseIPv4(ip)
  if (ipv4) {
    return !isNonPublicIPv4Octets(ipv4)
  }
  const ipv6 = parseIPv6(ip)
  if (ipv6) {
    return !isNonPublicIPv6Groups(ipv6)
  }
  return false
}

export function toSafeHttpUrl(url: string): string | null {
  if (typeof url !== 'string') return null
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return null
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return null
  }
  return parsed.href
}

export function isHttpUrl(url: string): boolean {
  return toSafeHttpUrl(url) !== null
}

// URLs from user mentions and model output must not reach the local machine
// or private network through the plugin.
export function isPublicHttpUrl(url: string): boolean {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return false
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false
  // URL normalizes numeric IPv4 forms (e.g. 2130706433) to dotted quads.
  const host = parsed.hostname.toLowerCase().replace(/\.$/, '')
  if (host.startsWith('[')) return false // IPv6 literals
  if (!host.includes('.')) return false // localhost and intranet names
  if (/\.(localhost|local|internal|home\.arpa)$/.test(host)) return false
  const ipv4 = parseIPv4(host)
  if (ipv4) {
    return !isNonPublicIPv4Octets(ipv4)
  }
  return true
}

const normalizeHeaders = (
  headers: IncomingHttpHeaders,
): Record<string, string> => {
  const result: Record<string, string> = {}
  for (const [key, value] of Object.entries(headers)) {
    if (typeof value === 'string') {
      result[key.toLowerCase()] = value
    } else if (Array.isArray(value)) {
      result[key.toLowerCase()] = value.join(', ')
    }
  }
  return result
}

const cloneRequestHeaders = (
  headers: Record<string, string> | undefined,
  contentType: string | undefined,
): Record<string, string> => {
  const cloned: Record<string, string> = {}
  let hasContentType = false
  if (headers) {
    for (const [key, value] of Object.entries(headers)) {
      const lower = key.toLowerCase()
      if (lower === 'host') continue
      if (lower === 'content-type') hasContentType = true
      cloned[key] = value
    }
  }
  if (contentType && !hasContentType) {
    cloned['Content-Type'] = contentType
  }
  return cloned
}

const stripHeaders = (
  headers: Record<string, string>,
  namesToStrip: Set<string>,
): Record<string, string> => {
  const filtered: Record<string, string> = {}
  for (const [key, value] of Object.entries(headers)) {
    if (!namesToStrip.has(key.toLowerCase())) {
      filtered[key] = value
    }
  }
  return filtered
}

const toBodyBuffer = (
  body: string | ArrayBuffer | undefined,
): Buffer | null => {
  if (body === undefined) return null
  if (typeof body === 'string') return Buffer.from(body, 'utf8')
  return Buffer.from(new Uint8Array(body))
}

const buildRequestUrlResponse = (
  status: number,
  headers: Record<string, string>,
  buffer: Buffer,
): RequestUrlResponse => {
  const text = buffer.toString('utf8')
  const arrayBuffer = buffer.buffer.slice(
    buffer.byteOffset,
    buffer.byteOffset + buffer.byteLength,
  )
  return {
    status,
    headers,
    arrayBuffer,
    text,
    get json(): unknown {
      return JSON.parse(text) as unknown
    },
  }
}

async function resolvePublicAddresses(
  hostname: string,
  remainingMs: number,
  originalUrl: string,
): Promise<LookupAddress[]> {
  const normalizedHost = hostname.toLowerCase().replace(/\.$/, '')
  const ipv4 = parseIPv4(normalizedHost)
  if (ipv4) {
    if (isNonPublicIPv4Octets(ipv4)) {
      throw new Error(`Refusing to fetch non-public IP: ${normalizedHost}`)
    }
    return [{ address: normalizedHost, family: 4 }]
  }

  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const dns = require('dns') as typeof import('dns')

  let timer: ReturnType<typeof setTimeout> | undefined
  let addresses: LookupAddress[]
  try {
    addresses = await Promise.race([
      dns.promises.lookup(normalizedHost, { all: true, verbatim: true }),
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`Request timed out: ${originalUrl}`)),
          Math.max(1, remainingMs),
        )
      }),
    ])
  } finally {
    clearTimeout(timer)
  }

  if (addresses.length === 0) {
    throw new Error(`Failed to resolve host: ${normalizedHost}`)
  }

  for (const entry of addresses) {
    if (!isPublicIpAddress(entry.address)) {
      throw new Error(
        `Refusing to connect to non-public address ${entry.address} for host ${normalizedHost}`,
      )
    }
  }

  return addresses
}

const createPinnedLookup = (addresses: LookupAddress[]) => {
  const primary = addresses[0]
  return (
    _hostname: string,
    options: unknown,
    callback: (...args: unknown[]) => void,
  ) => {
    if (typeof options === 'function') {
      const cb = options as (
        err: NodeJS.ErrnoException | null,
        address: string,
        family: number,
      ) => void
      cb(null, primary.address, primary.family)
      return
    }
    const opts = options as { all?: boolean } | undefined
    if (opts?.all) {
      callback(null, addresses)
    } else {
      callback(null, primary.address, primary.family)
    }
  }
}

function createDecompressedStream(response: IncomingMessage): {
  stream: Readable
  decompressor: Transform | null
} {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const zlib = require('zlib') as typeof import('zlib')
  const encoding = response.headers['content-encoding']?.toLowerCase().trim()

  if (encoding === 'gzip' || encoding === 'x-gzip') {
    const decompressor = zlib.createGunzip()
    return { stream: response.pipe(decompressor), decompressor }
  }
  if (encoding === 'deflate') {
    const decompressor = zlib.createInflate()
    return { stream: response.pipe(decompressor), decompressor }
  }
  if (encoding === 'br') {
    const decompressor = zlib.createBrotliDecompress()
    return { stream: response.pipe(decompressor), decompressor }
  }
  return { stream: response, decompressor: null }
}

function readBoundedResponseBody(
  response: IncomingMessage,
  req: ClientRequest,
  remainingMs: number,
  originalUrl: string,
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const { stream, decompressor } = createDecompressedStream(response)

    const chunks: Buffer[] = []
    let totalBytes = 0
    let settled = false

    const finish = (error: Error | null, result?: Buffer) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (error) {
        reject(error)
      } else {
        resolve(result ?? Buffer.alloc(0))
      }
    }

    const timer = setTimeout(
      () => {
        const timeoutError = new Error(`Request timed out: ${originalUrl}`)
        finish(timeoutError)
        if (decompressor) {
          response.unpipe(decompressor)
          decompressor.destroy()
        }
        response.destroy()
        req.destroy(timeoutError)
      },
      Math.max(1, remainingMs),
    )

    stream.on('data', (chunk: Buffer | string) => {
      if (settled) return
      const buf = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk
      const remaining = MAX_RESPONSE_BYTES - totalBytes
      if (buf.length >= remaining) {
        if (remaining > 0) {
          chunks.push(buf.subarray(0, remaining))
          totalBytes += remaining
        }
        const bounded = Buffer.concat(chunks, totalBytes)
        finish(null, bounded)
        if (decompressor) {
          response.unpipe(decompressor)
          decompressor.destroy()
        }
        response.destroy()
        req.destroy()
        return
      }
      chunks.push(buf)
      totalBytes += buf.length
    })

    stream.on('end', () => {
      finish(null, Buffer.concat(chunks, totalBytes))
    })

    stream.on('error', (error: Error) => {
      finish(error)
    })

    if (decompressor) {
      response.on('error', (error: Error) => {
        finish(error)
        decompressor.destroy()
      })
    }
  })
}

type HtmlTitleScanResult = {
  done: boolean
  title: string | null
}

type HtmlTitleScannerState =
  | { mode: 'data' }
  | { mode: 'comment'; searchPos: number }
  | { mode: 'cdata'; searchPos: number }
  | { mode: 'declaration'; searchPos: number }
  | {
      mode: 'tag'
      tagName: string
      isClosing: boolean
      scanPos: number
      quote: '"' | "'" | null
    }
  | {
      mode: 'raw'
      tagName: string
      contentStart: number
      searchPos: number
    }

function createHtmlTitleScanner(): {
  push: (chunk: string) => HtmlTitleScanResult
} {
  let text = ''
  let pos = 0
  let state: HtmlTitleScannerState = { mode: 'data' }
  let result: HtmlTitleScanResult = { done: false, title: null }

  const scan = (): HtmlTitleScanResult => {
    while (!result.done) {
      if (state.mode === 'data') {
        const lt = text.indexOf('<', pos)
        if (lt === -1) {
          pos = text.length
          break
        }
        pos = lt
        if (pos + 1 >= text.length) {
          break
        }

        const nextChar = text[pos + 1]
        if (nextChar === '!') {
          if (text.startsWith('<!--', pos)) {
            state = { mode: 'comment', searchPos: pos + 2 }
            continue
          }
          if ('<!--'.startsWith(text.slice(pos))) {
            break
          }
          if (text.startsWith('<![CDATA[', pos)) {
            state = { mode: 'cdata', searchPos: pos + 9 }
            continue
          }
          if ('<![CDATA['.startsWith(text.slice(pos))) {
            break
          }
          state = { mode: 'declaration', searchPos: pos + 2 }
          continue
        }

        if (nextChar === '?') {
          state = { mode: 'declaration', searchPos: pos + 2 }
          continue
        }

        const isClosing = nextChar === '/'
        const nameStart = isClosing ? pos + 2 : pos + 1
        if (nameStart >= text.length) {
          break
        }
        if (!/[a-zA-Z]/.test(text[nameStart])) {
          pos += 1
          continue
        }

        let nameEnd = nameStart + 1
        while (nameEnd < text.length && !/[\s/>]/.test(text[nameEnd])) {
          nameEnd++
        }
        if (nameEnd >= text.length) {
          break
        }

        const tagName = text.slice(nameStart, nameEnd).toLowerCase()
        state = {
          mode: 'tag',
          tagName,
          isClosing,
          scanPos: nameEnd,
          quote: null,
        }
        continue
      }

      if (state.mode === 'comment') {
        const endIdx = text.indexOf('-->', state.searchPos)
        if (endIdx === -1) {
          state.searchPos = Math.max(state.searchPos, text.length - 2)
          break
        }
        pos = endIdx + 3
        state = { mode: 'data' }
        continue
      }

      if (state.mode === 'cdata') {
        const endIdx = text.indexOf(']]>', state.searchPos)
        if (endIdx === -1) {
          state.searchPos = Math.max(state.searchPos, text.length - 2)
          break
        }
        pos = endIdx + 3
        state = { mode: 'data' }
        continue
      }

      if (state.mode === 'declaration') {
        const endIdx = text.indexOf('>', state.searchPos)
        if (endIdx === -1) {
          state.searchPos = text.length
          break
        }
        pos = endIdx + 1
        state = { mode: 'data' }
        continue
      }

      if (state.mode === 'tag') {
        while (state.scanPos < text.length) {
          const ch = text[state.scanPos]
          if (state.quote !== null) {
            if (ch === state.quote) {
              state.quote = null
            }
            state.scanPos++
          } else if (ch === '"' || ch === "'") {
            state.quote = ch
            state.scanPos++
          } else if (ch === '>') {
            break
          } else {
            state.scanPos++
          }
        }

        if (state.scanPos >= text.length) {
          break
        }

        const tagEnd = state.scanPos + 1
        const { tagName, isClosing } = state
        if (isClosing && tagName === 'head') {
          result = { done: true, title: null }
          break
        }
        if (!isClosing && RAW_TEXT_TAGS.has(tagName)) {
          state = {
            mode: 'raw',
            tagName,
            contentStart: tagEnd,
            searchPos: tagEnd,
          }
          continue
        }
        pos = tagEnd
        state = { mode: 'data' }
        continue
      }

      // state.mode === 'raw'
      const closePrefix = `</${state.tagName}`
      let needMoreData = false
      while (!needMoreData && state.mode === 'raw' && !result.done) {
        const lt = text.indexOf('<', state.searchPos)
        if (lt === -1) {
          state.searchPos = text.length
          needMoreData = true
          break
        }

        const afterName = lt + closePrefix.length
        if (afterName >= text.length) {
          if (closePrefix.startsWith(text.slice(lt).toLowerCase())) {
            state.searchPos = lt
            needMoreData = true
            break
          }
          state.searchPos = lt + 1
          continue
        }

        if (
          text.slice(lt, afterName).toLowerCase() === closePrefix &&
          /[\s/>]/.test(text[afterName])
        ) {
          const gt = text.indexOf('>', afterName)
          if (gt === -1) {
            state.searchPos = lt
            needMoreData = true
            break
          }

          if (state.tagName === 'title') {
            const title = text.slice(state.contentStart, lt).trim()
            if (title.length > 0) {
              result = { done: true, title }
              break
            }
          }

          pos = gt + 1
          state = { mode: 'data' }
          break
        }

        state.searchPos = lt + 1
      }

      if (needMoreData) {
        break
      }
    }

    return result
  }

  return {
    push: (chunk: string): HtmlTitleScanResult => {
      if (result.done) return result
      if (chunk.length > 0) {
        text += chunk
      }
      return scan()
    },
  }
}

function readBoundedTitleFromResponse(
  response: IncomingMessage,
  req: ClientRequest,
  remainingMs: number,
  originalUrl: string,
): Promise<string | null> {
  const { StringDecoder } =
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    require('string_decoder') as typeof import('string_decoder')

  return new Promise((resolve, reject) => {
    const { stream, decompressor } = createDecompressedStream(response)
    const decoder = new StringDecoder('utf8')
    const scanner = createHtmlTitleScanner()

    let totalBytes = 0
    let settled = false

    const abortStreams = (destroyError?: Error) => {
      if (decompressor) {
        response.unpipe(decompressor)
        decompressor.destroy()
      }
      response.destroy()
      if (destroyError) {
        req.destroy(destroyError)
      } else {
        req.destroy()
      }
    }

    const finish = (error: Error | null, title: string | null = null) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (error) {
        reject(error)
      } else {
        resolve(title)
      }
    }

    const timer = setTimeout(
      () => {
        const timeoutError = new Error(`Request timed out: ${originalUrl}`)
        finish(timeoutError)
        abortStreams(timeoutError)
      },
      Math.max(1, remainingMs),
    )

    const pushAndMaybeFinish = (
      decodedChunk: string,
      shouldAbortOnMatch: boolean,
    ): boolean => {
      const scanResult = scanner.push(decodedChunk)
      if (scanResult.done) {
        finish(null, scanResult.title)
        if (shouldAbortOnMatch) {
          abortStreams()
        }
        return true
      }
      return false
    }

    stream.on('data', (chunk: Buffer | string) => {
      if (settled) return
      const buf = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk
      const remaining = MAX_TITLE_SCAN_BYTES - totalBytes
      const reachedCap = buf.length >= remaining
      const slice = reachedCap
        ? remaining > 0
          ? buf.subarray(0, remaining)
          : Buffer.alloc(0)
        : buf

      totalBytes += slice.length
      let decoded = slice.length > 0 ? decoder.write(slice) : ''

      if (reachedCap) {
        decoded += decoder.end()
        if (!pushAndMaybeFinish(decoded, true)) {
          finish(null, null)
          abortStreams()
        }
        return
      }

      pushAndMaybeFinish(decoded, true)
    })

    stream.on('end', () => {
      if (settled) return
      const trailing = decoder.end()
      if (!pushAndMaybeFinish(trailing, false)) {
        finish(null, null)
      }
    })

    stream.on('close', () => {
      if (settled) return
      const trailing = decoder.end()
      if (!pushAndMaybeFinish(trailing, false)) {
        finish(null, null)
      }
    })

    stream.on('error', (error: Error) => {
      if (settled) return
      finish(error)
    })

    if (decompressor) {
      response.on('error', (error: Error) => {
        if (settled) return
        finish(error)
        decompressor.destroy()
      })
    }
  })
}

async function sendPinnedDesktopRequest(
  targetUrl: URL,
  method: string,
  headers: Record<string, string>,
  body: Buffer | null,
  addresses: LookupAddress[],
  remainingMs: number,
  originalUrl: string,
): Promise<{ response: IncomingMessage; req: ClientRequest }> {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const http = require('http') as typeof import('http')
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const https = require('https') as typeof import('https')

  const isHttps = targetUrl.protocol === 'https:'
  const client = isHttps ? https : http
  const normalizedHost = targetUrl.hostname.toLowerCase().replace(/\.$/, '')
  const isIpLiteral = parseIPv4(normalizedHost) !== null

  const requestHeaders: Record<string, string> = { ...headers }
  if (
    body !== null &&
    !Object.keys(requestHeaders).some(
      (k) => k.toLowerCase() === 'content-length',
    )
  ) {
    requestHeaders['Content-Length'] = body.byteLength.toString()
  }

  const options: HttpsRequestOptions = {
    protocol: targetUrl.protocol,
    hostname: targetUrl.hostname,
    port: targetUrl.port ? Number(targetUrl.port) : undefined,
    path: `${targetUrl.pathname}${targetUrl.search}`,
    method,
    headers: requestHeaders,
    agent: false,
    lookup: createPinnedLookup(addresses) as HttpsRequestOptions['lookup'],
    ...(isHttps && !isIpLiteral ? { servername: normalizedHost } : {}),
  }

  return new Promise((resolve, reject) => {
    let settled = false
    const req = client.request(options, (response) => {
      if (settled) {
        response.destroy()
        return
      }
      settled = true
      clearTimeout(timer)
      resolve({ response, req })
    })

    const fail = (error: Error) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      reject(error)
    }

    const timer = setTimeout(
      () => {
        const timeoutError = new Error(`Request timed out: ${originalUrl}`)
        fail(timeoutError)
        req.destroy(timeoutError)
      },
      Math.max(1, remainingMs),
    )

    req.on('error', fail)

    if (body !== null) {
      req.write(body)
    }
    req.end()
  })
}

type OpenedDesktopResponse = {
  response: IncomingMessage
  req: ClientRequest
  status: number
  headers: Record<string, string>
  remainingMs: number
}

async function openPublicUrlDesktopResponse(
  request: RequestUrlParam,
): Promise<OpenedDesktopResponse> {
  const deadline = Date.now() + REQUEST_TIMEOUT_MS
  let currentUrl = new URL(request.url)
  let currentMethod = (request.method ?? 'GET').toUpperCase()
  let currentHeaders = cloneRequestHeaders(request.headers, request.contentType)
  let currentBody = toBodyBuffer(request.body)

  for (let redirectCount = 0; ; redirectCount++) {
    if (!isPublicHttpUrl(currentUrl.toString())) {
      throw new Error(
        `Refusing to fetch non-public URL: ${currentUrl.toString()}`,
      )
    }

    const remainingBeforeDns = deadline - Date.now()
    if (remainingBeforeDns <= 0) {
      throw new Error(`Request timed out: ${request.url}`)
    }

    const addresses = await resolvePublicAddresses(
      currentUrl.hostname,
      remainingBeforeDns,
      request.url,
    )

    const remainingBeforeReq = deadline - Date.now()
    if (remainingBeforeReq <= 0) {
      throw new Error(`Request timed out: ${request.url}`)
    }

    const { response, req } = await sendPinnedDesktopRequest(
      currentUrl,
      currentMethod,
      currentHeaders,
      currentBody,
      addresses,
      remainingBeforeReq,
      request.url,
    )

    const status = response.statusCode ?? 0
    const locationHeader: string | string[] | undefined =
      response.headers.location
    const location: string | undefined = Array.isArray(locationHeader)
      ? locationHeader[0]
      : locationHeader

    if (REDIRECT_STATUS_CODES.has(status) && location) {
      response.resume()
      if (redirectCount >= MAX_REDIRECTS) {
        req.destroy()
        throw new Error(`Too many redirects: ${request.url}`)
      }

      let nextUrl: URL
      try {
        nextUrl = new URL(location, currentUrl)
      } catch {
        req.destroy()
        throw new Error(`Invalid redirect location: ${location}`)
      }

      if (!isPublicHttpUrl(nextUrl.toString())) {
        req.destroy()
        throw new Error(
          `Refusing to follow redirect to non-public URL: ${nextUrl.toString()}`,
        )
      }

      if (nextUrl.origin !== currentUrl.origin) {
        currentHeaders = stripHeaders(
          currentHeaders,
          CROSS_ORIGIN_SENSITIVE_HEADERS,
        )
      }

      if (
        (status === 303 && currentMethod !== 'HEAD') ||
        ((status === 301 || status === 302) && currentMethod === 'POST')
      ) {
        currentMethod = 'GET'
        currentBody = null
        currentHeaders = stripHeaders(
          currentHeaders,
          new Set(['content-length', 'content-type', 'transfer-encoding']),
        )
      }

      currentUrl = nextUrl
      continue
    }

    const remainingMs = deadline - Date.now()
    if (remainingMs <= 0) {
      response.on('error', () => {})
      response.destroy()
      req.destroy()
      throw new Error(`Request timed out: ${request.url}`)
    }

    return {
      response,
      req,
      status,
      headers: normalizeHeaders(response.headers),
      remainingMs,
    }
  }
}

async function requestPublicUrlDesktop(
  request: RequestUrlParam,
): Promise<RequestUrlResponse> {
  const { response, req, status, headers, remainingMs } =
    await openPublicUrlDesktopResponse(request)

  const buffer = await readBoundedResponseBody(
    response,
    req,
    remainingMs,
    request.url,
  )
  const result = buildRequestUrlResponse(status, headers, buffer)

  if (request.throw !== false && status >= 400) {
    throw new Error(`Request failed, status ${status}`)
  }

  return result
}

export async function requestPublicUrl(
  request: RequestUrlParam,
): Promise<RequestUrlResponse> {
  if (!isPublicHttpUrl(request.url)) {
    throw new Error(`Refusing to fetch non-public URL: ${request.url}`)
  }

  if (!Platform.isDesktop) {
    throw new Error(
      'Fetching external URLs is only supported on desktop for security reasons.',
    )
  }

  return requestPublicUrlDesktop(request)
}

export async function fetchUrlTitle(url: string): Promise<string | null> {
  try {
    if (!isPublicHttpUrl(url)) {
      throw new Error(`Refusing to fetch non-public URL: ${url}`)
    }

    if (!Platform.isDesktop) {
      throw new Error(
        'Fetching external URLs is only supported on desktop for security reasons.',
      )
    }

    const { response, req, status, headers, remainingMs } =
      await openPublicUrlDesktopResponse({
        url,
        method: 'GET',
      })

    const contentType = headers['content-type']?.toLowerCase()
    if (status >= 400 || !contentType?.includes('text/html')) {
      response.on('error', () => {})
      response.destroy()
      req.destroy()
      return null
    }

    return await readBoundedTitleFromResponse(response, req, remainingMs, url)
  } catch (error) {
    console.warn(`Failed to fetch title for ${url}:`, error)
    return null
  }
}
