/**
 * This source code is licensed under the MIT license.
 * Original source: https://github.com/Kakulukian/youtube-transcript
 *
 * Modified from the original code
 */

import { requestUrl } from 'obsidian'

import { requestPublicUrl } from '../fetch-utils'

const RE_YOUTUBE =
  /(?:youtube\.com\/(?:[^/]+\/.+\/|(?:v|e(?:mbed)?)\/|.*[?&]v=)|youtu\.be\/)([^"&?/\s]{11})/i
const USER_AGENT =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_4) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/85.0.4183.83 Safari/537.36,gzip(gfe)'
const RE_XML_TRANSCRIPT = /<text start="([^"]*)" dur="([^"]*)">([^<]*)<\/text>/g

export function isYoutubeUrl(url: string) {
  return RE_YOUTUBE.test(url)
}

export function isAllowedYoutubeCaptionUrl(url: string): boolean {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return false
  }
  if (parsed.protocol !== 'https:') return false
  if (parsed.username || parsed.password) return false
  const host = parsed.hostname.toLowerCase().replace(/\.$/, '')
  return (
    host === 'youtube.com' ||
    host.endsWith('.youtube.com') ||
    host === 'googlevideo.com' ||
    host.endsWith('.googlevideo.com')
  )
}

export class YoutubeTranscriptError extends Error {
  public readonly videoPageHtml?: string

  constructor(message: string, videoPageHtml?: string) {
    super(`[YoutubeTranscript] 🚨 ${message}`)
    if (videoPageHtml !== undefined) {
      Object.defineProperty(this, 'videoPageHtml', {
        value: videoPageHtml,
        enumerable: false,
      })
    }
  }
}

class YoutubeTranscriptTooManyRequestError extends YoutubeTranscriptError {
  constructor(videoPageHtml?: string) {
    super(
      'YouTube is receiving too many requests from this IP and now requires solving a captcha to continue',
      videoPageHtml,
    )
  }
}

class YoutubeTranscriptVideoUnavailableError extends YoutubeTranscriptError {
  constructor(videoId: string, videoPageHtml?: string) {
    super(`The video is no longer available (${videoId})`, videoPageHtml)
  }
}

class YoutubeTranscriptDisabledError extends YoutubeTranscriptError {
  constructor(videoId: string, videoPageHtml?: string) {
    super(`Transcript is disabled on this video (${videoId})`, videoPageHtml)
  }
}

export class YoutubeTranscriptNotAvailableError extends YoutubeTranscriptError {
  constructor(videoId: string, videoPageHtml?: string) {
    super(
      `No transcripts are available for this video (${videoId})`,
      videoPageHtml,
    )
  }
}

type Transcript = {
  text: string
  duration: number
  offset: number
  lang?: string
}

type TranscriptAndMetadataResponse = {
  title: string
  transcript: Transcript[]
}

/**
 * Class to retrieve transcript if exist
 */
export class YoutubeTranscript {
  /**
   * Fetch transcript from YTB Video
   * @param videoId Video url or video identifier
   */
  public static async fetchTranscriptAndMetadata(
    videoId: string,
  ): Promise<TranscriptAndMetadataResponse> {
    const identifier = this.retrieveVideoId(videoId)
    const videoPageResponse = await requestUrl({
      url: `https://www.youtube.com/watch?v=${identifier}`,
      headers: {
        'User-Agent': USER_AGENT,
      },
    })
    const videoPageBody = videoPageResponse.text

    // Extract title using regex from <title> tags
    const titleMatch = videoPageBody.match(/<title>(.*?)<\/title>/)
    const title = titleMatch
      ? titleMatch[1].replace(' - YouTube', '').trim()
      : ''

    const splittedHTML = videoPageBody.split('"captions":')

    if (splittedHTML.length <= 1) {
      if (videoPageBody.includes('class="g-recaptcha"')) {
        throw new YoutubeTranscriptTooManyRequestError(videoPageBody)
      }
      if (!videoPageBody.includes('"playabilityStatus":')) {
        throw new YoutubeTranscriptVideoUnavailableError(videoId, videoPageBody)
      }
      throw new YoutubeTranscriptDisabledError(videoId, videoPageBody)
    }

    const captions = (() => {
      try {
        // eslint-disable-next-line @typescript-eslint/no-unsafe-return
        return JSON.parse(
          splittedHTML[1].split(',"videoDetails')[0].replace('\n', ''),
        )
      } catch {
        return undefined
      }
    })()?.playerCaptionsTracklistRenderer

    if (!captions) {
      throw new YoutubeTranscriptDisabledError(videoId, videoPageBody)
    }

    if (!('captionTracks' in captions)) {
      throw new YoutubeTranscriptNotAvailableError(videoId, videoPageBody)
    }

    const selectedTrack = captions.captionTracks[0]
    const transcriptURL: unknown = selectedTrack?.baseUrl

    if (
      typeof transcriptURL !== 'string' ||
      !isAllowedYoutubeCaptionUrl(transcriptURL)
    ) {
      throw new YoutubeTranscriptNotAvailableError(videoId, videoPageBody)
    }

    const transcriptResponse = await requestPublicUrl({
      url: transcriptURL,
      headers: {
        'User-Agent': USER_AGENT,
      },
    })
    if (transcriptResponse.status !== 200) {
      throw new YoutubeTranscriptNotAvailableError(videoId, videoPageBody)
    }
    const transcriptBody = transcriptResponse.text
    const results = [...transcriptBody.matchAll(RE_XML_TRANSCRIPT)]
    return {
      title,
      transcript: results.map((result) => ({
        text: result[3],
        duration: parseFloat(result[2]),
        offset: parseFloat(result[1]),
        lang: captions.captionTracks[0].languageCode,
      })),
    }
  }

  /**
   * Retrieve video id from url or string
   * @param videoId video url or video id
   */
  private static retrieveVideoId(videoId: string) {
    if (videoId.length === 11) {
      return videoId
    }
    const matchId = videoId.match(RE_YOUTUBE)
    if (matchId?.length) {
      return matchId[1]
    }
    throw new YoutubeTranscriptError('Impossible to retrieve Youtube video ID.')
  }
}
