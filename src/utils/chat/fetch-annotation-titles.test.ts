import { Platform } from 'obsidian'

import { Annotation } from '../../types/llm/response'
import * as fetchUtils from '../fetch-utils'

import { fetchAnnotationTitles } from './fetch-annotation-titles'

describe('fetchAnnotationTitles', () => {
  const originalIsDesktop = Platform.isDesktop

  afterEach(() => {
    Platform.isDesktop = originalIsDesktop
    jest.restoreAllMocks()
  })

  it('skips automatic annotation title fetches on mobile', () => {
    Platform.isDesktop = false
    const fetchTitleSpy = jest.spyOn(fetchUtils, 'fetchUrlTitle')
    const onFetch = jest.fn()
    const annotations: Annotation[] = [
      {
        type: 'url_citation',
        url_citation: {
          url: 'https://example.com/mobile-skip',
        },
      },
    ]

    fetchAnnotationTitles(annotations, onFetch)

    expect(fetchTitleSpy).not.toHaveBeenCalled()
    expect(onFetch).not.toHaveBeenCalled()
  })
})
