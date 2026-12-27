import { requestUrl } from 'obsidian'

import * as fetchUtils from '../fetch-utils'

import {
  YoutubeTranscript,
  YoutubeTranscriptError,
  YoutubeTranscriptNotAvailableError,
  isAllowedYoutubeCaptionUrl,
} from './youtube-transcript'

describe('isAllowedYoutubeCaptionUrl', () => {
  it('allows https YouTube and GoogleVideo caption hosts', () => {
    expect(
      isAllowedYoutubeCaptionUrl(
        'https://www.youtube.com/api/timedtext?v=abc12345678',
      ),
    ).toBe(true)
    expect(
      isAllowedYoutubeCaptionUrl(
        'https://rr1---sn-4g5e6nsz.googlevideo.com/timedtext?v=abc12345678',
      ),
    ).toBe(true)
  })

  it('rejects non-https, non-YouTube, spoofed, and credentialed URLs', () => {
    expect(
      isAllowedYoutubeCaptionUrl(
        'http://www.youtube.com/api/timedtext?v=abc12345678',
      ),
    ).toBe(false)
    expect(
      isAllowedYoutubeCaptionUrl('https://youtube.com.evil.example/timedtext'),
    ).toBe(false)
    expect(isAllowedYoutubeCaptionUrl('https://127.0.0.1/ssrf-canary')).toBe(
      false,
    )
    expect(
      isAllowedYoutubeCaptionUrl(
        'https://user:pass@www.youtube.com/api/timedtext',
      ),
    ).toBe(false)
  })
})

describe('YoutubeTranscript caption URL gating', () => {
  afterEach(() => {
    jest.restoreAllMocks()
  })

  it('rejects tampered caption baseUrl without calling requestPublicUrl', async () => {
    const fakePage = `<title>Demo - YouTube</title>"captions":{"playerCaptionsTracklistRenderer":{"captionTracks":[{"baseUrl":"https://evil.example/ssrf","languageCode":"en"}]}},"videoDetails":{}`
    ;(requestUrl as jest.Mock).mockResolvedValueOnce({
      status: 200,
      text: fakePage,
    })
    const publicFetchSpy = jest.spyOn(fetchUtils, 'requestPublicUrl')

    await expect(
      YoutubeTranscript.fetchTranscriptAndMetadata('dQw4w9WgXcQ'),
    ).rejects.toThrow(YoutubeTranscriptNotAvailableError)
    expect(publicFetchSpy).not.toHaveBeenCalled()
  })

  it.each([
    {
      name: 'disabled captions without captions block',
      pageHtml:
        '<html><title>No Captions - YouTube</title>"playabilityStatus":{"status":"OK"}</html>',
      setupPublicFetch: undefined,
    },
    {
      name: 'unavailable video without playabilityStatus',
      pageHtml: '<html><title>Unavailable - YouTube</title></html>',
      setupPublicFetch: undefined,
    },
    {
      name: 'missing captionTracks',
      pageHtml:
        '<title>Empty Tracks - YouTube</title>"captions":{"playerCaptionsTracklistRenderer":{}},"videoDetails":{}',
      setupPublicFetch: undefined,
    },
    {
      name: 'rejected caption baseUrl',
      pageHtml:
        '<title>Tampered - YouTube</title>"captions":{"playerCaptionsTracklistRenderer":{"captionTracks":[{"baseUrl":"https://evil.example/ssrf","languageCode":"en"}]}},"videoDetails":{}',
      setupPublicFetch: undefined,
    },
    {
      name: 'non-200 caption fetch response',
      pageHtml:
        '<title>Non-200 - YouTube</title>"captions":{"playerCaptionsTracklistRenderer":{"captionTracks":[{"baseUrl":"https://www.youtube.com/api/timedtext?v=dQw4w9WgXcQ","languageCode":"en"}]}},"videoDetails":{}',
      setupPublicFetch: () =>
        jest.spyOn(fetchUtils, 'requestPublicUrl').mockResolvedValueOnce({
          status: 500,
          text: '',
        } as Awaited<ReturnType<typeof fetchUtils.requestPublicUrl>>),
    },
  ])(
    'attaches downloaded watch-page HTML to error on $name',
    async ({ pageHtml, setupPublicFetch }) => {
      ;(requestUrl as jest.Mock).mockResolvedValueOnce({
        status: 200,
        text: pageHtml,
      })
      setupPublicFetch?.()

      let caughtError: unknown
      try {
        await YoutubeTranscript.fetchTranscriptAndMetadata('dQw4w9WgXcQ')
      } catch (error) {
        caughtError = error
      }

      expect(caughtError).toBeInstanceOf(YoutubeTranscriptError)
      expect((caughtError as YoutubeTranscriptError).videoPageHtml).toBe(
        pageHtml,
      )
    },
  )
})
