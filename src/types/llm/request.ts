// These types are based on the OpenRouter API specification
// https://openrouter.ai/docs/api-reference/overview#requests

import { ChatCompletionCreateParams, ReasoningEffort } from 'openai/resources'
import { Reasoning } from 'openai/resources/shared'

import { ToolCallRequest } from '../tool-call.types'

export type LLMRequestBase = {
  messages: RequestMessage[]
  model: string

  // Tool calling
  tools?: RequestTool[]
  tool_choice?: RequestToolChoice

  // LLM Parameters (https://openrouter.ai/docs/api-reference/parameters)
  max_tokens?: number // Range: [1, context_length)
  temperature?: number // Range: [0, 2]
  top_p?: number // Range: (0, 1]
  frequency_penalty?: number // Range: [-2, 2]
  presence_penalty?: number // Range: [-2, 2]

  // Additional optional parameters
  logit_bias?: Record<number, number>

  // Same for every request of a conversation, so providers that route by it
  // can reuse the cached prefix
  prompt_cache_key?: string

  // Only available for OpenAI
  prediction?: ChatCompletionCreateParams['prediction']

  // Only available for OpenAI reasoning models
  reasoning_effort?: ReasoningEffort
  reasoning_summary?: Reasoning['summary']

  // Only available for OpenAI search models and Perplexity
  web_search_options?: ChatCompletionCreateParams.WebSearchOptions
}

export type LLMRequestNonStreaming = LLMRequestBase & {
  stream?: false | null
}

export type LLMRequestStreaming = LLMRequestBase & {
  stream: true
}

export type LLMRequest = LLMRequestNonStreaming | LLMRequestStreaming

type TextContent = {
  type: 'text'
  text: string
}

type ImageContentPart = {
  type: 'image_url'
  image_url: {
    url: string // URL or base64 encoded image data
  }
}

export type FileContentPart = {
  type: 'file'
  file: {
    filename: string
    mimeType: string
    data: string // base64 encoded file data
  }
}

export type ContentPart = TextContent | ImageContentPart | FileContentPart

type RequestSystemMessage = {
  role: 'system'
  content: string
}
type RequestUserMessage = {
  role: 'user'
  content: string | ContentPart[]
}
// Server-side compaction results. They are sent back on later requests and
// replace everything before them.
export type AnthropicCompactionBlock = {
  type: 'compaction'
  content: string
}
// Opaque Responses API item, kept verbatim
export type OpenAICompactionItem = {
  type: 'compaction'
  encrypted_content: string
  id?: string | null
}

export type RequestProviderMetadata = {
  gemini?: {
    thoughtSignature?: string
  }
  deepseek?: {
    reasoningContent?: string
  }
  anthropic?: {
    compaction?: AnthropicCompactionBlock
  }
  openai?: {
    compaction?: OpenAICompactionItem
    // Endpoint that produced the item; another endpoint cannot read it
    endpoint?: string
  }
  xai?: XaiProviderMetadata
}

// Result of xAI's /responses/compact, kept verbatim. It replaces the messages
// before the last `tailLength` messages ahead of the assistant message that
// carries it.
export type XaiCompactionItem = {
  type: 'compaction'
  encrypted_content: string
  id?: string
}
export type XaiProviderMetadata = {
  compaction?: XaiCompactionItem
  tailLength?: number
  // Input plus output tokens reported for this response
  contextTokens?: number
}

type RequestAssistantMessage = {
  role: 'assistant'
  content: string
  tool_calls?: ToolCallRequest[]
  providerMetadata?: RequestProviderMetadata
}
type RequestToolMessage = {
  role: 'tool'
  tool_call: ToolCallRequest
  content: string // tool response
}
export type RequestMessage =
  | RequestSystemMessage
  | RequestUserMessage
  | RequestAssistantMessage
  | RequestToolMessage

export type LLMOptions = {
  signal?: AbortSignal
}

export type RequestTool = {
  type: 'function'
  function: FunctionDescription
}

export type RequestToolChoice =
  | 'none'
  | 'auto'
  | 'required'
  | {
      type: 'function'
      function: {
        name: string
      }
    }

type FunctionDescription = {
  description?: string
  name: string
  parameters: {
    type: 'object'
    properties: Record<string, unknown>
  }
}
