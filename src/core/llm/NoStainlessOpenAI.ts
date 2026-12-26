import {
  OpenAIClient,
  OpenAIClientOptions,
  stripStainlessHeaders,
} from './openaiClient'

export class NoStainlessOpenAI extends OpenAIClient {
  constructor(options: OpenAIClientOptions = {}) {
    super({
      ...options,
      stripStainlessHeaders: true,
    })
  }

  override async buildRequest(
    options: Parameters<OpenAIClient['buildRequest']>[0],
  ): ReturnType<OpenAIClient['buildRequest']> {
    const req = await super.buildRequest(options)
    stripStainlessHeaders(req.req.headers)
    return req
  }
}
