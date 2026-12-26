import { LLMRequest } from '../../types/llm/request'

import { OpenAIMessageAdapter } from './openaiMessageAdapter'

/**
 * Mistral's API is not compatible with the `stream_options` parameter.
 * This adapter overrides the default behavior to exclude `stream_options`
 * from streaming requests, preventing errors when using Mistral models.
 */
export class MistralMessageAdapter extends OpenAIMessageAdapter {
  protected override buildChatCompletionCreateParams<
    TStream extends boolean,
  >(params: { request: LLMRequest; stream: TStream }) {
    const createParams = super.buildChatCompletionCreateParams(params)
    if ('stream_options' in createParams) {
      delete createParams.stream_options
    }
    createParams.prompt_cache_key = params.request.prompt_cache_key
    return createParams
  }
}
