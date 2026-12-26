import OpenAI from 'openai'

import { NoStainlessOpenAI } from './NoStainlessOpenAI'

const getHeaderKeys = (headers: Headers): string[] => {
  const keys: string[] = []
  headers.forEach((_value, key) => {
    keys.push(key)
  })
  return keys
}

describe('NoStainlessOpenAI.buildRequest', () => {
  it('removes all x-stainless-* headers while preserving standard and custom headers', async () => {
    const baseClient = new OpenAI({ apiKey: 'test-api-key' })
    const client = new NoStainlessOpenAI({ apiKey: 'test-api-key' })

    const requestOptions = {
      method: 'post' as const,
      path: '/chat/completions',
      body: {
        model: 'gpt-4o',
        messages: [{ role: 'user', content: 'hello' }],
      },
      headers: {
        'X-Custom-Header': 'custom-value',
        'X-Stainless-Custom': 'should-be-removed',
      },
    }

    const baseResult = await baseClient.buildRequest(requestOptions)
    const baseHeaderKeys = getHeaderKeys(baseResult.req.headers)
    expect(baseHeaderKeys.some((key) => key.startsWith('x-stainless'))).toBe(
      true,
    )

    const result = await client.buildRequest(requestOptions)
    const headers = result.req.headers

    expect(headers).toBeInstanceOf(Headers)

    const headerKeys = getHeaderKeys(headers)
    expect(headerKeys.filter((key) => key.startsWith('x-stainless'))).toEqual(
      [],
    )
    expect(headers.get('authorization')).toBe('Bearer test-api-key')
    expect(headers.get('content-type')).toBe('application/json')
    expect(headers.get('x-custom-header')).toBe('custom-value')
  })
})
