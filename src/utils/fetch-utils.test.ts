import * as dns from 'dns'
import { EventEmitter } from 'events'
import * as http from 'http'
import * as https from 'https'
import type { AddressInfo } from 'net'

import { Platform, requestUrl } from 'obsidian'

import {
  MAX_RESPONSE_BYTES,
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
    expect(lookupSpy).toHaveBeenCalledWith('public.example.test', {
      all: true,
      order: 'verbatim',
    })
    expect(capturedOptions?.hostname).toBe('public.example.test')
    expect(capturedOptions?.servername).toBe('public.example.test')
    expect(typeof capturedOptions?.lookup).toBe('function')

    const singleResult = await new Promise<{
      address: string
      family: number | undefined
    }>((resolve, reject) => {
      capturedOptions?.lookup?.(
        'public.example.test',
        {},
        (err, address, family) => {
          if (err) reject(err)
          else
            resolve({
              address:
                typeof address === 'string' ? address : JSON.stringify(address),
              family,
            })
        },
      )
    })
    expect(singleResult).toEqual({ address: '93.184.216.34', family: 4 })

    const allResult = await new Promise<dns.LookupAddress[]>(
      (resolve, reject) => {
        capturedOptions?.lookup?.(
          'public.example.test',
          { all: true },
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
    jest.spyOn(http, 'request').mockImplementation(() => {
      const req = new EventEmitter() as http.ClientRequest
      req.write = jest.fn(() => true)
      req.end = jest.fn(() => req)
      req.destroy = destroyMock.mockImplementation(() => req)
      return req
    })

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
