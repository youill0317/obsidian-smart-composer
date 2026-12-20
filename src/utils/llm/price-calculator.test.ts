import { ChatModel } from '../../types/chat-model.types'

import { calculateLLMCost } from './price-calculator'

const sol: ChatModel = {
  providerType: 'openai',
  providerId: 'openai',
  id: 'gpt-6.2-sol',
  model: 'gpt-6.2-sol',
}

it.each([
  ['short', 100_000, 0.02 * 2 + 0.05 * 0.1 + 0.03 * 2.5 + 0.01 * 10],
  ['long', 300_000, 0.22 * 4 + 0.05 * 0.2 + 0.03 * 5 + 0.01 * 15],
])(
  'bills cache reads and writes at their own rates (%s context)',
  (_name, promptTokens, expected) => {
    const cost = calculateLLMCost({
      model: sol,
      usage: {
        prompt_tokens: promptTokens,
        completion_tokens: 10_000,
        total_tokens: promptTokens + 10_000,
        cache_read_tokens: 50_000,
        cache_write_tokens: 30_000,
      },
    })

    expect(cost).toBeCloseTo(expected, 10)
  },
)
