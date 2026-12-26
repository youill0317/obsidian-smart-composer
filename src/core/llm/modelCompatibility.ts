import { ChatModel } from '../../types/chat-model.types'

// Reasoning efforts of the current OpenAI and Anthropic models
export const REASONING_EFFORTS = [
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
] as const

// Reasoning efforts of the current Grok models
export const XAI_REASONING_EFFORTS = ['low', 'medium', 'high', 'xhigh'] as const

// Reasoning efforts of the current DeepSeek models
export const DEEPSEEK_REASONING_EFFORTS = ['low', 'high', 'max'] as const

// Thinking levels of the current Gemini models
export const GEMINI_THINKING_LEVELS = [
  'low',
  'medium',
  'high',
  'xhigh',
] as const

// Other Claude models are looked up through the Models API.
const CLAUDE_MAX_OUTPUT_TOKENS: Record<string, number> = {
  'claude-opus-5-5': 128_000,
}

export function getClaudeMaxOutputTokens(model: string): number | undefined {
  return CLAUDE_MAX_OUTPUT_TOKENS[model]
}

// https://docs.x.ai/developers/models
const XAI_CONTEXT_WINDOWS: Record<string, number> = {
  'grok-4.7': 500_000,
}
export const XAI_DEFAULT_CONTEXT_WINDOW = 272_000

export function getXaiContextWindow(model: string): number | undefined {
  return XAI_CONTEXT_WINDOWS[model]
}

// Providers whose API does not report a context window; the user enters it.
export const MANUAL_CONTEXT_WINDOW_PROVIDERS: ChatModel['providerType'][] = [
  'perplexity',
  'ollama',
  'lm-studio',
  'azure-openai',
  'openai-compatible',
]

// By provider type and model: a local model can have the same name.
const CONTEXT_WINDOWS: Record<string, number> = {
  'gemini/gemini-4-neon': 1_048_576,
  'deepseek/deepseek-v4-pro': 1_048_576,
}
const DEFAULT_CONTEXT_WINDOW = 272_000

function getKnownContextWindow(
  model: Pick<ChatModel, 'providerType' | 'model'>,
): number | undefined {
  return CONTEXT_WINDOWS[`${model.providerType}/${model.model}`]
}

function hasProviderCompaction(
  providerType: ChatModel['providerType'],
): boolean {
  switch (providerType) {
    case 'openai':
    case 'anthropic':
    case 'openai-plan':
    case 'xai':
    case 'openrouter':
      return true
    default:
      return false
  }
}

/** Whether the client trims this model's history without knowing its window. */
export function needsContextWindowLookup(
  model: Pick<ChatModel, 'providerType' | 'model'>,
): boolean {
  return (
    !hasProviderCompaction(model.providerType) && !getKnownContextWindow(model)
  )
}

/**
 * Token counts at which the client drops the oldest turns from a request
 * (`limit`, the context window) and the size it drops down to (`target`,
 * 70% of it). Null when the provider compacts long conversations itself.
 * `lookedUpWindow` is the window reported by the provider's models API.
 */
export function getClientHistoryLimit(
  model: Pick<ChatModel, 'providerType' | 'model'>,
  lookedUpWindow?: number,
): { limit: number; target: number } | null {
  if (hasProviderCompaction(model.providerType)) return null
  const contextWindow =
    getKnownContextWindow(model) ?? lookedUpWindow ?? DEFAULT_CONTEXT_WINDOW
  return { limit: contextWindow, target: contextWindow * 0.7 }
}

const MB = 1024 * 1024

export function supportsNativePdf(
  providerType: ChatModel['providerType'],
): boolean {
  switch (providerType) {
    case 'anthropic':
    case 'gemini':
    case 'openai':
    case 'openai-plan':
    case 'openrouter':
      return true
    default:
      return false
  }
}

export function getNativePdfMaxBytes(
  providerType: ChatModel['providerType'],
): number {
  switch (providerType) {
    case 'gemini':
      return 20 * MB
    case 'anthropic':
    case 'openai':
    case 'openai-plan':
    case 'openrouter':
      return 32 * MB
    default:
      return 0
  }
}
