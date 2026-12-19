import { ToolCallResponseStatus } from '../../types/tool-call.types'

import { toLiveHistory } from './liveVoiceInstructions'

it('leaves private reasoning, tool output and proposed file contents out of voice history', () => {
  const history = toLiveHistory([
    {
      role: 'assistant',
      id: 'reply',
      content:
        '<think>reasoning</think>Summary<smtcmp_block filename="a.md">file contents</smtcmp_block>',
    },
    {
      role: 'tool',
      id: 'tool',
      toolCalls: [
        {
          request: { id: '1', name: 'read' },
          response: {
            status: ToolCallResponseStatus.Success,
            data: { type: 'text', text: 'tool output' },
          },
        },
      ],
    },
  ])
  expect(history).toHaveLength(1)
  expect(history[0].text).toContain('Summary')
  expect(history[0].text).not.toMatch(/reasoning|tool output|file contents/)
})
