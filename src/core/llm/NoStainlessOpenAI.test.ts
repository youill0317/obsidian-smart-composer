import { NoStainlessOpenAI } from './NoStainlessOpenAI'
import { OpenAIClient } from './openaiClient'

const getHeaderKeys = (headers: Headers): string[] => {
  const keys: string[] = []
  headers.forEach((_value, key) => {
    keys.push(key)
  })
  return keys
}

describe('NoStainlessOpenAI.buildRequest', () => {
  it('removes all x-stainless-* headers while preserving standard and custom headers', async () => {
    const baseClient = new OpenAIClient({ apiKey: 'test-api-key' })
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

    // OpenAIClient never injects x-stainless-* headers itself, while preserving caller-supplied headers
    const baseDefaultResult = await baseClient.buildRequest({
      method: 'post',
      path: '/chat/completions',
      body: requestOptions.body,
    })
    expect(
      getHeaderKeys(baseDefaultResult.req.headers).filter((key) =>
        key.startsWith('x-stainless'),
      ),
    ).toEqual([])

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
