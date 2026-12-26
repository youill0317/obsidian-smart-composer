import OpenAI from 'openai'

type BuildRequestOptions = Parameters<OpenAI['buildRequest']>[0]
type BuildRequestReturn = ReturnType<OpenAI['buildRequest']>

const stripStainlessHeaders = (headers: Headers) => {
  const keysToDelete: string[] = []
  headers.forEach((_value, key) => {
    if (key.startsWith('x-stainless')) {
      keysToDelete.push(key)
    }
  })
  keysToDelete.forEach((key) => {
    headers.delete(key)
  })
}

export class NoStainlessOpenAI extends OpenAI {
  override async buildRequest(
    options: BuildRequestOptions,
    { retryCount = 0 }: { retryCount?: number } = {},
  ): BuildRequestReturn {
    const req = await super.buildRequest(options, { retryCount })
    stripStainlessHeaders(req.req.headers)
    return req
  }
}
