import { BaseLLMProvider } from '../../core/llm/base'
import { ChatMessage } from '../../types/chat'
import { ChatModel } from '../../types/chat-model.types'
import { LLMProvider } from '../../types/provider.types'
import { ToolCallResponseStatus } from '../../types/tool-call.types'

import {
  applyClientCompactionToMessages,
  boundCompactionHistoryMessages,
  buildCompactionRequestMessages,
  formatClientCompactionSummary,
  getRequestMessageChars,
  isClientCompactionOnlyMessage,
  parseCompactCommand,
  summarizeConversation,
} from './compaction'

const testModel = {
  id: 'gemini-model',
  providerId: 'gemini',
  providerType: 'gemini',
  model: 'gemini-2.5-pro',
} as ChatModel

describe('parseCompactCommand', () => {
  it('parses /compact with and without trailing custom instructions', () => {
    expect(parseCompactCommand('/compact')).toEqual({
      customInstructions: undefined,
    })
    expect(parseCompactCommand('  /COMPACT   ')).toEqual({
      customInstructions: undefined,
    })
    expect(parseCompactCommand('/compact focus on citations')).toEqual({
      customInstructions: 'focus on citations',
    })
    expect(
      parseCompactCommand('/compact\nkeep file paths and decisions'),
    ).toEqual({
      customInstructions: 'keep file paths and decisions',
    })
  })

  it('ignores non-compact commands and mid-message occurrences', () => {
    expect(parseCompactCommand('/compaction')).toBeNull()
    expect(parseCompactCommand('please /compact this')).toBeNull()
    expect(parseCompactCommand('hello world')).toBeNull()
  })
})

describe('applyClientCompactionToMessages', () => {
  it('attaches clientCompaction to the trailing assistant message when present', () => {
    const messages: ChatMessage[] = [
      {
        role: 'user',
        id: 'u1',
        content: null,
        promptContent: 'Hi',
        mentionables: [],
      },
      {
        role: 'assistant',
        id: 'a1',
        content: 'Hello',
      },
    ]

    const result = applyClientCompactionToMessages(
      messages,
      { summary: 'Brief summary', mode: 'manual' },
      testModel,
    )

    expect(result).toHaveLength(2)
    expect(result[1].role).toBe('assistant')
    if (result[1].role === 'assistant') {
      expect(result[1].clientCompaction).toEqual({
        summary: 'Brief summary',
        mode: 'manual',
      })
    }
  })

  it('attaches to the assistant message before trailing tool messages without splitting tool pairing', () => {
    const messages: ChatMessage[] = [
      {
        role: 'user',
        id: 'u1',
        content: null,
        promptContent: 'Search',
        mentionables: [],
      },
      {
        role: 'assistant',
        id: 'a1',
        content: '',
        toolCallRequests: [{ id: 'tc1', name: 'search' }],
      },
      {
        role: 'tool',
        id: 't1',
        toolCalls: [
          {
            request: { id: 'tc1', name: 'search' },
            response: {
              status: ToolCallResponseStatus.Success,
              data: { type: 'text', text: 'result' },
            },
          },
        ],
      },
    ]

    const result = applyClientCompactionToMessages(
      messages,
      { summary: 'Tool summary', mode: 'manual' },
      testModel,
    )

    expect(result).toHaveLength(3)
    expect(result[1].role).toBe('assistant')
    if (result[1].role === 'assistant') {
      expect(result[1].clientCompaction?.summary).toBe('Tool summary')
    }
    expect(result[2].role).toBe('tool')
  })

  it('appends a compaction-only assistant message when the chat ends with a user message', () => {
    const messages: ChatMessage[] = [
      {
        role: 'user',
        id: 'u1',
        content: null,
        promptContent: 'Unanswered question',
        mentionables: [],
      },
    ]

    const result = applyClientCompactionToMessages(
      messages,
      { summary: 'Pending question', mode: 'manual' },
      testModel,
    )

    expect(result).toHaveLength(2)
    expect(isClientCompactionOnlyMessage(result[1])).toBe(true)
  })
})

describe('summarizeConversation', () => {
  it('passes active history, custom instructions, and AbortSignal to generateResponse', async () => {
    const generateResponse = jest.fn().mockResolvedValue({
      id: 'resp-1',
      model: testModel.model,
      object: 'chat.completion',
      choices: [
        {
          finish_reason: 'stop',
          message: {
            role: 'assistant',
            content: '  Summarized context  ',
          },
        },
      ],
    })
    const providerClient = {
      generateResponse,
    } as unknown as BaseLLMProvider<LLMProvider>
    const promptGenerator = {
      generateCompactionHistoryMessages: jest.fn().mockResolvedValue([
        { role: 'user', content: 'Earlier question' },
        { role: 'assistant', content: 'Earlier answer' },
      ]),
    }
    const controller = new AbortController()

    const summary = await summarizeConversation({
      providerClient,
      model: testModel,
      messages: [
        {
          role: 'user',
          id: 'u1',
          content: null,
          promptContent: 'Earlier question',
          mentionables: [],
        },
      ],
      promptGenerator,
      customInstructions: 'focus on citations',
      abortSignal: controller.signal,
    })

    expect(summary).toBe('Summarized context')
    expect(generateResponse).toHaveBeenCalledWith(
      testModel,
      expect.objectContaining({
        model: testModel.model,
        stream: false,
        messages: buildCompactionRequestMessages({
          historyMessages: [
            { role: 'user', content: 'Earlier question' },
            { role: 'assistant', content: 'Earlier answer' },
          ],
          customInstructions: 'focus on citations',
        }),
      }),
      { signal: controller.signal },
    )
  })

  it('throws when provider returns an empty summary', async () => {
    const providerClient = {
      generateResponse: jest.fn().mockResolvedValue({
        id: 'resp-1',
        model: testModel.model,
        object: 'chat.completion',
        choices: [
          {
            finish_reason: 'stop',
            message: { role: 'assistant', content: '   ' },
          },
        ],
      }),
    } as unknown as BaseLLMProvider<LLMProvider>
    const promptGenerator = {
      generateCompactionHistoryMessages: jest
        .fn()
        .mockResolvedValue([{ role: 'user', content: 'Question' }]),
    }

    await expect(
      summarizeConversation({
        providerClient,
        model: testModel,
        messages: [],
        promptGenerator,
      }),
    ).rejects.toThrow('Compaction returned an empty summary')
  })

  it('bounds oversized history to maxInputChars before sending the summarization request', async () => {
    const generateResponse = jest.fn().mockResolvedValue({
      id: 'resp-bounded',
      model: testModel.model,
      object: 'chat.completion',
      choices: [
        {
          finish_reason: 'stop',
          message: { role: 'assistant', content: 'Bounded summary' },
        },
      ],
    })
    const providerClient = {
      generateResponse,
    } as unknown as BaseLLMProvider<LLMProvider>
    const promptGenerator = {
      generateCompactionHistoryMessages: jest.fn().mockResolvedValue([
        { role: 'user', content: 'OLD_LARGE_VAULT_NOTE '.repeat(200) },
        { role: 'assistant', content: 'Old answer' },
        { role: 'user', content: 'Recent question' },
        { role: 'assistant', content: 'Recent answer' },
      ]),
    }

    const summary = await summarizeConversation({
      providerClient,
      model: testModel,
      messages: [],
      promptGenerator,
      maxInputChars: 200,
    })

    expect(summary).toBe('Bounded summary')
    const sentMessages = generateResponse.mock.calls[0][1].messages
    const serialized = JSON.stringify(sentMessages)
    expect(serialized).not.toContain('OLD_LARGE_VAULT_NOTE')
    expect(serialized).toContain('Recent question')
    expect(serialized).toContain('Recent answer')
  })
})

describe('boundCompactionHistoryMessages', () => {
  it('strips image attachments and preserves leading summary while keeping newest turns within maxChars', () => {
    const leadingSummary = {
      role: 'user' as const,
      content: formatClientCompactionSummary('Prior summary'),
    }
    const bounded = boundCompactionHistoryMessages(
      [
        leadingSummary,
        {
          role: 'user',
          content: [
            { type: 'text', text: 'Old text '.repeat(40) },
            {
              type: 'image_url',
              image_url: { url: 'data:image/png;base64,AAAA' },
            },
          ],
        },
        {
          role: 'user',
          content: [
            { type: 'text', text: 'Recent image question' },
            {
              type: 'image_url',
              image_url: { url: 'data:image/png;base64,BBBB' },
            },
          ],
        },
        { role: 'assistant', content: 'Recent reply' },
      ],
      500,
    )

    const serialized = JSON.stringify(bounded)
    expect(serialized).toContain('Prior summary')
    expect(serialized).not.toContain('Old text')
    expect(serialized).not.toContain('base64,BBBB')
    expect(serialized).toContain(
      '[Image attachment omitted from compaction summary]',
    )
    expect(serialized).toContain('Recent image question')
    expect(serialized).toContain('Recent reply')
  })

  it('truncates a single oversized message cleanly so it never exceeds maxChars', () => {
    const bounded = boundCompactionHistoryMessages(
      [{ role: 'user', content: 'X'.repeat(500) }],
      120,
    )

    expect(bounded).toHaveLength(1)
    expect(typeof bounded[0].content).toBe('string')
    const content = bounded[0].content as string
    expect(content.length).toBeLessThanOrEqual(120)
    expect(content).toContain('[... truncated for compaction ...]')
  })

  it('drops orphaned tool messages when older assistant tool calls are trimmed out', () => {
    const bounded = boundCompactionHistoryMessages(
      [
        {
          role: 'assistant',
          content: 'Calling tool '.repeat(30),
          tool_calls: [{ id: 'tc-1', name: 'read_file', arguments: '{}' }],
        },
        {
          role: 'tool',
          tool_call: { id: 'tc-1', name: 'read_file', arguments: '{}' },
          content: 'Tool output',
        },
        { role: 'user', content: 'Follow up' },
      ],
      100,
    )

    expect(bounded.some((m) => m.role === 'tool')).toBe(false)
    expect(bounded).toEqual([{ role: 'user', content: 'Follow up' }])
  })
})

describe('getRequestMessageChars', () => {
  it('counts string content length', () => {
    expect(
      getRequestMessageChars({ role: 'user', content: 'Hello world' }),
    ).toBe(11)
    expect(
      getRequestMessageChars({ role: 'system', content: 'System prompt' }),
    ).toBe(13)
  })

  it('sums text parts and excludes image parts in multipart content', () => {
    expect(
      getRequestMessageChars({
        role: 'user',
        content: [
          { type: 'text', text: 'Describe ' },
          {
            type: 'image_url',
            image_url: { url: 'data:image/png;base64,iVBORw0KGgo=' },
          },
          { type: 'text', text: 'this image' },
        ],
      }),
    ).toBe('Describe '.length + 'this image'.length)
  })

  it('includes DeepSeek reasoningContent for assistant messages', () => {
    expect(
      getRequestMessageChars({
        role: 'assistant',
        content: 'Answer',
        providerMetadata: {
          deepseek: {
            reasoningContent: 'Step-by-step thought',
          },
        },
      }),
    ).toBe('Answer'.length + 'Step-by-step thought'.length)
  })

  it('includes assistant tool_calls names and optional arguments', () => {
    expect(
      getRequestMessageChars({
        role: 'assistant',
        content: 'Calling tools',
        tool_calls: [
          { id: 'tc1', name: 'search', arguments: '{"q":"notes"}' },
          { id: 'tc2', name: 'ping' },
        ],
      }),
    ).toBe(
      'Calling tools'.length +
        'search'.length +
        '{"q":"notes"}'.length +
        'ping'.length,
    )
  })
})
