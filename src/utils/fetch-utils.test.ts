import * as dns from 'dns'
import { EventEmitter } from 'events'
import * as http from 'http'
import * as https from 'https'
import type { AddressInfo } from 'net'
import * as zlib from 'zlib'

import { Platform, requestUrl } from 'obsidian'

import {
  MAX_RESPONSE_BYTES,
  MAX_TITLE_SCAN_BYTES,
  fetchUrlTitle,
  isHttpUrl,
  isPublicHttpUrl,
  isPublicIpAddress,
  requestPublicUrl,
  toSafeHttpUrl,
} from './fetch-utils'

describe('toSafeHttpUrl and isHttpUrl', () => {
  it('accepts valid http and https URLs', () => {
    expect(toSafeHttpUrl('https://example.com/safe-reference')).toBe(
      'https://example.com/safe-reference',
    )
    expect(toSafeHttpUrl('http://example.com/path?a=1#b')).toBe(
      'http://example.com/path?a=1#b',
    )
    expect(toSafeHttpUrl('  https://example.com/trimmed  ')).toBe(
      'https://example.com/trimmed',
    )
    expect(toSafeHttpUrl('HTTP://LOCALHOST:3000/docs')).toBe(
      'http://localhost:3000/docs',
    )
    expect(isHttpUrl('https://example.com/safe-reference')).toBe(true)
    expect(isHttpUrl('http://127.0.0.1:8080/page')).toBe(true)
  })

  it.each([
    'javascript:void("CANARY_SCHEME_CHECK")',
    'JAVASCRIPT:alert(1)',
    '  javascript:alert(1) ',
    '   JaVaScRiPt:alert(1) ',
    'java\tscript:alert(1)',
    'java\nscript:alert(1)',
    'data:text/html,<script>alert(1)</script>',
    'file:///tmp/canary-scheme-check',
    'obsidian://open?vault=my-vault',
    'vbscript:msgbox(1)',
    '/relative/path',
    'example.com/no-scheme',
    '',
    '   ',
    'not a url',
  ])('rejects disallowed or malformed URL: %p', (url) => {
    expect(toSafeHttpUrl(url)).toBeNull()
    expect(isHttpUrl(url)).toBe(false)
  })
})

it('only fetches public web links from notes', () => {
  expect(isPublicHttpUrl('https://example.com/page')).toBe(true)
  expect(isPublicHttpUrl('http://2130706433/')).toBe(false)
  expect(isPublicHttpUrl('http://[::1]/')).toBe(false)
  expect(isPublicHttpUrl('http://192.168.1.1/')).toBe(false)
  expect(isPublicHttpUrl('http://169.254.169.254/latest/meta-data/')).toBe(
    false,
  )
  expect(isPublicHttpUrl('file:///etc/passwd')).toBe(false)
})

describe('isPublicIpAddress', () => {
  it('rejects non-public IPv4 addresses', () => {
    const blocked = [
      '0.0.0.0',
      '10.0.0.1',
      '100.64.0.1',
      '100.127.255.254',
      '127.0.0.1',
      '127.255.255.254',
      '169.254.169.254',
      '172.16.0.1',
      '172.31.255.254',
      '192.0.0.1',
      '192.0.2.1',
      '192.168.1.1',
      '198.18.0.1',
      '198.51.100.1',
      '203.0.113.1',
      '224.0.0.1',
      '240.0.0.1',
      '255.255.255.255',
    ]
    for (const ip of blocked) {
      expect(isPublicIpAddress(ip)).toBe(false)
    }
  })

  it('allows public IPv4 addresses', () => {
    const allowed = [
      '1.1.1.1',
      '8.8.8.8',
      '93.184.216.34',
      '100.63.255.255',
      '100.128.0.1',
      '172.15.255.255',
      '172.32.0.1',
    ]
    for (const ip of allowed) {
      expect(isPublicIpAddress(ip)).toBe(true)
    }
  })

  it('rejects non-public IPv6 and IPv4-mapped IPv6 addresses', () => {
    const blocked = [
      '::',
      '::1',
      '[::1]',
      'fc00::1',
      'fd12:3456:789a::1',
      'fe80::1',
      'fe80::1%eth0',
      'ff02::1',
      '2001:db8::1',
      '2001::1',
      '2002:7f00:1::1',
      '64:ff9b::127.0.0.1',
      '::ffff:127.0.0.1',
      '::ffff:7f00:1',
      '::ffff:10.0.0.1',
      '::ffff:169.254.169.254',
      '::ffff:93.184.216.34',
      '',
      'not-an-ip',
      '999.1.1.1',
      '2001::1::2',
    ]
    for (const ip of blocked) {
      expect(isPublicIpAddress(ip)).toBe(false)
    }
  })

  it('allows public global unicast IPv6 addresses', () => {
    const allowed = [
      '2606:2800:220:1:248:1893:25c8:1946',
      '2001:4860:4860::8888',
      '2a00:1450:4001:81f::200e',
    ]
    for (const ip of allowed) {
      expect(isPublicIpAddress(ip)).toBe(true)
    }
  })
})

describe('desktop requestPublicUrl SSRF protections', () => {
  const originalIsDesktop = Platform.isDesktop

  beforeEach(() => {
    Platform.isDesktop = true
  })

  afterEach(() => {
    Platform.isDesktop = originalIsDesktop
    jest.restoreAllMocks()
    jest.useRealTimers()
  })

  it.each([
    ['127.0.0.1', 4],
    ['::1', 6],
    ['::ffff:127.0.0.1', 6],
    ['169.254.169.254', 4],
    ['10.0.0.1', 4],
    ['172.16.0.1', 4],
    ['192.168.1.1', 4],
  ])(
    'rejects hostname resolving to non-public address %s before connecting',
    async (address, family) => {
      jest
        .spyOn(dns.promises, 'lookup')
        .mockResolvedValue([{ address, family }] as never)
      const requestSpy = jest.spyOn(http, 'request')

      await expect(
        requestPublicUrl({ url: 'http://rebind.example.test/data' }),
      ).rejects.toThrow(/non-public address/)
      expect(requestSpy).not.toHaveBeenCalled()
    },
  )

  it('rejects dual-homed hostnames when any resolved IP is non-public', async () => {
    jest.spyOn(dns.promises, 'lookup').mockResolvedValue([
      { address: '93.184.216.34', family: 4 },
      { address: '127.0.0.1', family: 4 },
    ] as never)
    const requestSpy = jest.spyOn(http, 'request')

    await expect(
      requestPublicUrl({ url: 'http://dual.example.test/data' }),
    ).rejects.toThrow(/non-public address/)
    expect(requestSpy).not.toHaveBeenCalled()
  })

  it('pins outbound connections to validated IP and preserves TLS SNI servername', async () => {
    const lookupSpy = jest
      .spyOn(dns.promises, 'lookup')
      .mockResolvedValue([{ address: '93.184.216.34', family: 4 }] as never)

    let capturedOptions: https.RequestOptions | undefined
    jest.spyOn(https, 'request').mockImplementation(((
      options: https.RequestOptions,
      callback?: (res: http.IncomingMessage) => void,
    ) => {
      capturedOptions = options
      const req = new EventEmitter() as http.ClientRequest
      req.write = jest.fn(() => true)
      req.end = jest.fn(() => {
        const res = new EventEmitter() as http.IncomingMessage
        res.statusCode = 200
        res.headers = { 'content-type': 'text/plain' }
        res.resume = jest.fn(() => res)
        res.destroy = jest.fn(() => res)
        callback?.(res)
        process.nextTick(() => {
          res.emit('data', Buffer.from('ok'))
          res.emit('end')
        })
        return req
      })
      req.destroy = jest.fn(() => req)
      return req
    }) as typeof https.request)

    const res = await requestPublicUrl({
      url: 'https://public.example.test/page',
    })
    expect(res.text).toBe('ok')
    expect(lookupSpy).toHaveBeenCalledTimes(1)
    expect(capturedOptions?.hostname).toBe('public.example.test')
    expect(capturedOptions?.servername).toBe('public.example.test')
    expect(typeof capturedOptions?.lookup).toBe('function')

    const singleResult = await new Promise<{
      address: string
      family: number
    }>((resolve, reject) => {
      capturedOptions?.lookup?.(
        'public.example.test',
        {},
        (err, address, family) => {
          if (err) reject(err)
          else resolve({ address: String(address), family })
        },
      )
    })
    expect(singleResult).toEqual({ address: '93.184.216.34', family: 4 })

    const allResult = await new Promise<dns.LookupAddress[]>(
      (resolve, reject) => {
        capturedOptions?.lookup?.(
          'public.example.test',
          { all: true } as unknown as dns.LookupOneOptions,
          (err, addresses) => {
            if (err) reject(err)
            else resolve(addresses as unknown as dns.LookupAddress[])
          },
        )
      },
    )
    expect(allResult).toEqual([{ address: '93.184.216.34', family: 4 }])
    expect(lookupSpy).toHaveBeenCalledTimes(1)
  })

  it('aborts the underlying Node request on timeout', async () => {
    jest.useFakeTimers()
    jest
      .spyOn(dns.promises, 'lookup')
      .mockResolvedValue([{ address: '93.184.216.34', family: 4 }] as never)

    const destroyMock = jest.fn()
    jest.spyOn(http, 'request').mockImplementation((() => {
      const req = new EventEmitter() as http.ClientRequest
      req.write = jest.fn(() => true)
      req.end = jest.fn(() => req)
      req.destroy = destroyMock.mockImplementation(() => req)
      return req
    }) as typeof http.request)

    const pending = requestPublicUrl({ url: 'http://slow.example.test/' })
    const assertion = expect(pending).rejects.toThrow(/Request timed out/)
    await jest.advanceTimersByTimeAsync(30_000)
    await assertion
    expect(destroyMock).toHaveBeenCalledTimes(1)
  })

  describe('redirect, byte limit, and local SSRF canary verification', () => {
    let canaryServer: http.Server
    let redirectorServer: http.Server
    let internalPort: number
    let redirectorPort: number
    let internalHits = 0
    let lastCrossOriginHeaders: http.IncomingHttpHeaders | undefined

    beforeAll(async () => {
      canaryServer = http.createServer((_req, res) => {
        internalHits += 1
        res.writeHead(200, { 'Content-Type': 'text/html' })
        res.end(
          '<html><head><title>SSRF_CANARY_MARKER_918</title></head></html>',
        )
      })

      redirectorServer = http.createServer((req, res) => {
        if (req.url === '/hop') {
          res.writeHead(302, {
            Location: `http://127.0.0.1:${internalPort}/ssrf-canary`,
          })
          res.end()
          return
        }
        if (req.url === '/hop-rebind') {
          res.writeHead(302, {
            Location: `http://rebind.example.test:${internalPort}/ssrf-canary`,
          })
          res.end()
          return
        }
        if (req.url === '/hop-file') {
          res.writeHead(302, {
            Location: 'file:///etc/passwd',
          })
          res.end()
          return
        }
        if (req.url?.startsWith('/loop')) {
          const step = Number(req.url.split('/')[2] ?? '0')
          res.writeHead(302, {
            Location: `http://public.example.test:${redirectorPort}/loop/${step + 1}`,
          })
          res.end()
          return
        }
        if (req.url === '/cross-origin') {
          res.writeHead(302, {
            Location: `http://other.example.test:${redirectorPort}/final`,
          })
          res.end()
          return
        }
        if (req.url === '/final') {
          lastCrossOriginHeaders = req.headers
          res.writeHead(200, { 'Content-Type': 'text/html' })
          res.end('<html><head><title>Public Target</title></head></html>')
          return
        }
        if (req.url === '/oversized') {
          res.writeHead(200, { 'Content-Type': 'text/plain' })
          res.end('a'.repeat(MAX_RESPONSE_BYTES + 100_000))
          return
        }
        res.writeHead(404)
        res.end()
      })

      await new Promise<void>((resolve) =>
        canaryServer.listen(0, '127.0.0.1', resolve),
      )
      await new Promise<void>((resolve) =>
        redirectorServer.listen(0, '127.0.0.1', resolve),
      )
      internalPort = (canaryServer.address() as AddressInfo).port
      redirectorPort = (redirectorServer.address() as AddressInfo).port
    })

    afterAll(async () => {
      await new Promise<void>((resolve) => canaryServer.close(() => resolve()))
      await new Promise<void>((resolve) =>
        redirectorServer.close(() => resolve()),
      )
    })

    beforeEach(() => {
      internalHits = 0
      lastCrossOriginHeaders = undefined
    })

    const stubPublicHostToRedirector = () => {
      jest.spyOn(dns.promises, 'lookup').mockImplementation((async (
        hostname: string,
      ) => {
        if (
          hostname === 'public.example.test' ||
          hostname === 'other.example.test'
        ) {
          return [{ address: '93.184.216.34', family: 4 }]
        }
        if (hostname === 'rebind.example.test') {
          return [{ address: '127.0.0.1', family: 4 }]
        }
        throw new Error(`Unexpected DNS lookup for ${hostname}`)
      }) as unknown as typeof dns.promises.lookup)

      const realHttpRequest: typeof http.request = http.request.bind(http)
      jest.spyOn(http, 'request').mockImplementation(((
        options: http.RequestOptions,
        callback?: (res: http.IncomingMessage) => void,
      ) => {
        if (
          options.hostname === 'public.example.test' ||
          options.hostname === 'other.example.test'
        ) {
          return realHttpRequest(
            {
              ...options,
              lookup: ((
                _host: string,
                opts: unknown,
                cb: (...args: unknown[]) => void,
              ) => {
                if (typeof opts === 'function') {
                  ;(
                    opts as (err: null, address: string, family: number) => void
                  )(null, '127.0.0.1', 4)
                  return
                }
                const lookupOpts = opts as { all?: boolean } | undefined
                if (lookupOpts?.all) {
                  cb(null, [{ address: '127.0.0.1', family: 4 }])
                } else {
                  cb(null, '127.0.0.1', 4)
                }
              }) as http.RequestOptions['lookup'],
            },
            callback,
          )
        }
        return realHttpRequest(options, callback)
      }) as typeof http.request)
    }

    it('blocks HTTP 302 redirect to 127.0.0.1 in both requestPublicUrl and fetchUrlTitle', async () => {
      stubPublicHostToRedirector()
      const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {})

      const targetUrl = `http://public.example.test:${redirectorPort}/hop`
      await expect(requestPublicUrl({ url: targetUrl })).rejects.toThrow(
        /non-public URL/,
      )
      const fetchedTitle = await fetchUrlTitle(targetUrl)

      expect(fetchedTitle).toBeNull()
      expect(internalHits).toBe(0)
      warnSpy.mockRestore()
    })

    it('blocks HTTP 302 redirect to a hostname that resolves to 127.0.0.1', async () => {
      stubPublicHostToRedirector()
      const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {})

      const targetUrl = `http://public.example.test:${redirectorPort}/hop-rebind`
      await expect(requestPublicUrl({ url: targetUrl })).rejects.toThrow(
        /non-public address/,
      )
      const fetchedTitle = await fetchUrlTitle(targetUrl)

      expect(fetchedTitle).toBeNull()
      expect(internalHits).toBe(0)
      warnSpy.mockRestore()
    })

    it('rejects redirects to non-HTTP(S) schemes', async () => {
      stubPublicHostToRedirector()
      await expect(
        requestPublicUrl({
          url: `http://public.example.test:${redirectorPort}/hop-file`,
        }),
      ).rejects.toThrow(/non-public URL/)
    })

    it('enforces the redirect hop limit', async () => {
      stubPublicHostToRedirector()
      await expect(
        requestPublicUrl({
          url: `http://public.example.test:${redirectorPort}/loop/0`,
        }),
      ).rejects.toThrow(/Too many redirects/)
    })

    it('strips Authorization and Cookie headers across cross-origin redirects', async () => {
      stubPublicHostToRedirector()
      const res = await requestPublicUrl({
        url: `http://public.example.test:${redirectorPort}/cross-origin`,
        headers: {
          Authorization: 'Bearer secret-token',
          Cookie: 'session=secret',
          'X-Trace-Id': 'keep-me',
        },
      })

      expect(res.status).toBe(200)
      expect(res.text).toContain('Public Target')
      expect(lastCrossOriginHeaders?.authorization).toBeUndefined()
      expect(lastCrossOriginHeaders?.cookie).toBeUndefined()
      expect(lastCrossOriginHeaders?.['x-trace-id']).toBe('keep-me')
    })

    it('caps oversized response bodies at MAX_RESPONSE_BYTES', async () => {
      stubPublicHostToRedirector()
      const res = await requestPublicUrl({
        url: `http://public.example.test:${redirectorPort}/oversized`,
      })

      expect(res.status).toBe(200)
      expect(res.arrayBuffer.byteLength).toBe(MAX_RESPONSE_BYTES)
      expect(res.text.length).toBe(MAX_RESPONSE_BYTES)
    })
  })
})

describe('mobile requestPublicUrl fail-closed protection', () => {
  const originalIsDesktop = Platform.isDesktop
  const requestUrlMock = requestUrl as jest.Mock

  beforeEach(() => {
    Platform.isDesktop = false
    requestUrlMock.mockClear()
  })

  afterEach(() => {
    Platform.isDesktop = originalIsDesktop
    jest.restoreAllMocks()
  })

  it('rejects public-looking URLs on mobile without invoking requestUrl', async () => {
    const lookupSpy = jest.spyOn(dns.promises, 'lookup')
    const httpRequestSpy = jest.spyOn(http, 'request')

    await expect(
      requestPublicUrl({ url: 'https://example.com/public-page' }),
    ).rejects.toThrow(/only supported on desktop/i)
    await expect(
      requestPublicUrl({ url: 'http://rebind.example.test/canary' }),
    ).rejects.toThrow(/only supported on desktop/i)

    expect(requestUrlMock).not.toHaveBeenCalled()
    expect(lookupSpy).not.toHaveBeenCalled()
    expect(httpRequestSpy).not.toHaveBeenCalled()
  })

  it('returns null from fetchUrlTitle on mobile without invoking requestUrl', async () => {
    const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {})

    await expect(
      fetchUrlTitle('https://example.com/mobile-title'),
    ).resolves.toBeNull()
    expect(requestUrlMock).not.toHaveBeenCalled()

    warnSpy.mockRestore()
  })
})

describe('fetchUrlTitle bounded streaming GET', () => {
  const originalIsDesktop = Platform.isDesktop
  let server: http.Server
  let serverPort: number
  let recordedRequests: {
    method?: string
    url?: string
    headers: http.IncomingHttpHeaders
  }[]
  let activeIntervals: ReturnType<typeof setInterval>[]

  beforeAll(async () => {
    server = http.createServer((req, res) => {
      recordedRequests.push({
        method: req.method,
        url: req.url,
        headers: req.headers,
      })

      if (req.url === '/chunked-utf8') {
        res.writeHead(200, { 'Content-Type': 'Text/HTML; charset=UTF-8' })
        const utf8Title = Buffer.from('Café 日本語 🚀', 'utf8')
        const splitAt = utf8Title.indexOf(Buffer.from('日', 'utf8')) + 1
        const chunks = [
          Buffer.from('<!doctype html><html><he'),
          Buffer.from('ad><ti'),
          Buffer.from('tle>  '),
          utf8Title.subarray(0, splitAt),
          utf8Title.subarray(splitAt),
          Buffer.from('  </ti'),
          Buffer.from('tle></head><body>done</body></html>'),
        ]
        let idx = 0
        const writeNext = () => {
          if (res.destroyed || idx >= chunks.length) {
            if (!res.destroyed) res.end()
            return
          }
          res.write(chunks[idx++])
          setImmediate(writeNext)
        }
        writeNext()
        return
      }

      if (req.url === '/gzipped') {
        const html = `<html><head>${'<!-- pad -->'.repeat(2000)}<title>Gzipped Title</title></head><body>${'x'.repeat(200_000)}</body></html>`
        const compressed = zlib.gzipSync(Buffer.from(html, 'utf8'))
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Content-Encoding': 'gzip',
        })
        res.end(compressed)
        return
      }

      if (req.url === '/early-title-stream') {
        res.writeHead(200, { 'Content-Type': 'text/html' })
        res.write('<html><head><title>Early Title</title></head><body>start')
        const interval = setInterval(() => {
          if (res.destroyed) {
            clearInterval(interval)
            return
          }
          res.write('x'.repeat(16 * 1024))
        }, 5)
        activeIntervals.push(interval)
        res.on('close', () => clearInterval(interval))
        return
      }

      if (req.url === '/head-without-title') {
        res.writeHead(200, { 'Content-Type': 'text/html' })
        res.write('<html><head><meta charset="utf-8"></head><body>')
        const interval = setInterval(() => {
          if (res.destroyed) {
            clearInterval(interval)
            return
          }
          res.write('<title>Body Title Should Not Be Read</title>')
        }, 5)
        activeIntervals.push(interval)
        res.on('close', () => clearInterval(interval))
        return
      }

      if (req.url === '/exceeds-cap') {
        res.writeHead(200, { 'Content-Type': 'text/html' })
        const chunk = Buffer.alloc(16 * 1024, 'a')
        let sent = 0
        const writeNext = () => {
          if (res.destroyed) return
          if (sent < MAX_TITLE_SCAN_BYTES + 32 * 1024) {
            res.write(chunk)
            sent += chunk.length
            setImmediate(writeNext)
          } else {
            res.end('<title>Too Late Title</title></head></html>')
          }
        }
        res.write('<html><head>')
        writeNext()
        return
      }

      if (req.url === '/non-html') {
        res.writeHead(200, { 'Content-Type': 'application/pdf' })
        const interval = setInterval(() => {
          if (res.destroyed) {
            clearInterval(interval)
            return
          }
          res.write('%PDF-1.7 <title>Fake PDF Title</title>')
        }, 5)
        activeIntervals.push(interval)
        res.on('close', () => clearInterval(interval))
        return
      }

      if (req.url === '/http-error') {
        res.writeHead(404, { 'Content-Type': 'text/html' })
        res.end('<html><head><title>Not Found</title></head></html>')
        return
      }

      if (req.url === '/redirect-to-title') {
        res.writeHead(302, {
          Location: `http://public.example.test:${serverPort}/chunked-utf8`,
        })
        res.end()
        return
      }

      if (req.url?.startsWith('/custom-chunks?')) {
        const parsed = new URL(req.url, 'http://localhost')
        const mode = parsed.searchParams.get('mode')
        const html = parsed.searchParams.get('html') ?? ''
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
        const raw = Buffer.from(html, 'utf8')
        let chunks: Buffer[]
        if (mode === 'single') {
          chunks = [raw]
        } else if (mode === 'byte') {
          chunks = Array.from({ length: raw.length }, (_, i) =>
            raw.subarray(i, i + 1),
          )
        } else {
          const splitAt = Number(parsed.searchParams.get('splitAt') ?? '0')
          chunks = [raw.subarray(0, splitAt), raw.subarray(splitAt)]
        }

        let idx = 0
        const writeNext = () => {
          if (res.destroyed || idx >= chunks.length) {
            if (!res.destroyed) res.end()
            return
          }
          res.write(chunks[idx++])
          setImmediate(writeNext)
        }
        writeNext()
        return
      }

      res.writeHead(404)
      res.end()
    })

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    serverPort = (server.address() as AddressInfo).port
  })

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()))
  })

  const stubPublicHostToServer = () => {
    jest
      .spyOn(dns.promises, 'lookup')
      .mockResolvedValue([{ address: '93.184.216.34', family: 4 }] as never)

    const realHttpRequest: typeof http.request = http.request.bind(http)
    jest.spyOn(http, 'request').mockImplementation(((
      options: http.RequestOptions,
      callback?: (res: http.IncomingMessage) => void,
    ) => {
      if (options.hostname === 'public.example.test') {
        return realHttpRequest(
          {
            ...options,
            lookup: ((
              _host: string,
              opts: unknown,
              cb: (...args: unknown[]) => void,
            ) => {
              if (typeof opts === 'function') {
                ;(opts as (err: null, address: string, family: number) => void)(
                  null,
                  '127.0.0.1',
                  4,
                )
                return
              }
              const lookupOpts = opts as { all?: boolean } | undefined
              if (lookupOpts?.all) {
                cb(null, [{ address: '127.0.0.1', family: 4 }])
              } else {
                cb(null, '127.0.0.1', 4)
              }
            }) as http.RequestOptions['lookup'],
          },
          callback,
        )
      }
      return realHttpRequest(options, callback)
    }) as typeof http.request)
  }

  beforeEach(() => {
    Platform.isDesktop = true
    recordedRequests = []
    activeIntervals = []
  })

  afterEach(() => {
    for (const interval of activeIntervals) {
      clearInterval(interval)
    }
    Platform.isDesktop = originalIsDesktop
    jest.restoreAllMocks()
    jest.useRealTimers()
  })

  it('extracts title across chunked UTF-8 boundaries in a single GET without HEAD or Range', async () => {
    stubPublicHostToServer()

    const title = await fetchUrlTitle(
      `http://public.example.test:${serverPort}/chunked-utf8`,
    )

    expect(title).toBe('Café 日本語 🚀')
    expect(recordedRequests).toHaveLength(1)
    expect(recordedRequests[0].method).toBe('GET')
    expect(recordedRequests[0].headers.range).toBeUndefined()
  })

  it('extracts title from gzipped HTML in a single GET request', async () => {
    stubPublicHostToServer()

    const title = await fetchUrlTitle(
      `http://public.example.test:${serverPort}/gzipped`,
    )

    expect(title).toBe('Gzipped Title')
    expect(recordedRequests).toHaveLength(1)
    expect(recordedRequests[0].method).toBe('GET')
  })

  it('aborts streaming immediately on </title> match in a single GET', async () => {
    stubPublicHostToServer()

    const title = await fetchUrlTitle(
      `http://public.example.test:${serverPort}/early-title-stream`,
    )

    expect(title).toBe('Early Title')
    expect(recordedRequests).toHaveLength(1)
    expect(recordedRequests[0].method).toBe('GET')
  })

  it('aborts streaming immediately on </head> when no title is present', async () => {
    stubPublicHostToServer()

    const title = await fetchUrlTitle(
      `http://public.example.test:${serverPort}/head-without-title`,
    )

    expect(title).toBeNull()
    expect(recordedRequests).toHaveLength(1)
    expect(recordedRequests[0].method).toBe('GET')
  })

  it('aborts streaming at MAX_TITLE_SCAN_BYTES (64 KiB) when title appears past the cap', async () => {
    stubPublicHostToServer()

    const title = await fetchUrlTitle(
      `http://public.example.test:${serverPort}/exceeds-cap`,
    )

    expect(title).toBeNull()
    expect(recordedRequests).toHaveLength(1)
    expect(recordedRequests[0].method).toBe('GET')
  })

  it('aborts immediately on non-HTML Content-Type headers in a single GET', async () => {
    stubPublicHostToServer()

    const title = await fetchUrlTitle(
      `http://public.example.test:${serverPort}/non-html`,
    )

    expect(title).toBeNull()
    expect(recordedRequests).toHaveLength(1)
    expect(recordedRequests[0].method).toBe('GET')
  })

  it('aborts immediately on HTTP >= 400 status even with text/html body', async () => {
    stubPublicHostToServer()

    const title = await fetchUrlTitle(
      `http://public.example.test:${serverPort}/http-error`,
    )

    expect(title).toBeNull()
    expect(recordedRequests).toHaveLength(1)
    expect(recordedRequests[0].method).toBe('GET')
  })

  it('follows public redirects with GET only and zero HEAD requests', async () => {
    stubPublicHostToServer()

    const title = await fetchUrlTitle(
      `http://public.example.test:${serverPort}/redirect-to-title`,
    )

    expect(title).toBe('Café 日本語 🚀')
    expect(recordedRequests.map((r) => r.method)).toEqual(['GET', 'GET'])
  })

  it('aborts streaming title request on timeout and returns null', async () => {
    jest.useFakeTimers()
    jest
      .spyOn(dns.promises, 'lookup')
      .mockResolvedValue([{ address: '93.184.216.34', family: 4 }] as never)
    const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {})

    const resDestroyMock = jest.fn()
    const reqDestroyMock = jest.fn()
    jest.spyOn(http, 'request').mockImplementation(((
      _options: http.RequestOptions,
      callback?: (res: http.IncomingMessage) => void,
    ) => {
      const req = new EventEmitter() as http.ClientRequest
      req.write = jest.fn(() => true)
      req.end = jest.fn(() => {
        const res = new EventEmitter() as http.IncomingMessage
        res.statusCode = 200
        res.headers = { 'content-type': 'text/html' }
        res.resume = jest.fn(() => res)
        res.destroy = resDestroyMock.mockImplementation(() => res)
        callback?.(res)
        return req
      })
      req.destroy = reqDestroyMock.mockImplementation(() => req)
      return req
    }) as typeof http.request)

    const pending = fetchUrlTitle('http://slow-title.example.test/')
    await jest.advanceTimersByTimeAsync(30_000)

    await expect(pending).resolves.toBeNull()
    expect(resDestroyMock).toHaveBeenCalledTimes(1)
    expect(reqDestroyMock).toHaveBeenCalledTimes(1)
    expect(warnSpy).toHaveBeenCalledTimes(1)
    warnSpy.mockRestore()
  })

  it('ignores </head> and <title> inside HTML comments, scripts, styles, and attributes regardless of chunk splits', async () => {
    stubPublicHostToServer()

    const cases = [
      {
        name: 'comment containing </head> and fake <title>',
        html: '<html><head><!-- </head><title>Comment Title</title> --><title>Real Comment Title</title></head></html>',
        splitAfter: '<!-- </head><title>Comment Title</title> -->',
        expected: 'Real Comment Title',
      },
      {
        name: 'script containing </head> and fake <title>',
        html: '<html><head><script>const s = "</head><title>Script Title</title>"; const t = "</script";</script><title>Real Script Title</title></head></html>',
        splitAfter: 'const s = "</head><title>Script Title</title>";',
        expected: 'Real Script Title',
      },
      {
        name: 'style and meta attribute containing </head>',
        html: '<html><head><style>/* </head> */</style><meta name="desc" content="</head>"><title>Real Style Title</title></head></html>',
        splitAfter: 'content="</head>">',
        expected: 'Real Style Title',
      },
      {
        name: 'real </head> before body <title> returns null consistently',
        html: '<html><head><meta charset="utf-8"></head><body><title>Body Title</title></body></html>',
        splitAfter: '</head>',
        expected: null,
      },
    ]

    for (const testCase of cases) {
      const splitAt = Buffer.byteLength(
        testCase.html.slice(
          0,
          testCase.html.indexOf(testCase.splitAfter) +
            testCase.splitAfter.length,
        ),
        'utf8',
      )

      const encodedHtml = encodeURIComponent(testCase.html)
      const single = await fetchUrlTitle(
        `http://public.example.test:${serverPort}/custom-chunks?mode=single&html=${encodedHtml}`,
      )
      const split = await fetchUrlTitle(
        `http://public.example.test:${serverPort}/custom-chunks?mode=split&splitAt=${splitAt}&html=${encodedHtml}`,
      )
      const byteByByte = await fetchUrlTitle(
        `http://public.example.test:${serverPort}/custom-chunks?mode=byte&html=${encodedHtml}`,
      )

      expect({ case: testCase.name, single, split, byteByByte }).toEqual({
        case: testCase.name,
        single: testCase.expected,
        split: testCase.expected,
        byteByByte: testCase.expected,
      })
    }
  })
})
