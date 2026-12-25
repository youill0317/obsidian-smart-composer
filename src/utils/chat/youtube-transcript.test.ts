import { requestUrl } from 'obsidian'

import * as fetchUtils from '../fetch-utils'

import {
  YoutubeTranscript,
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
})
