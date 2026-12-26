import { BaseLLMProvider } from '../../core/llm/base'
import { ChatMessage } from '../../types/chat'
import { ChatModel } from '../../types/chat-model.types'
import { LLMProvider } from '../../types/provider.types'
import { ToolCallResponseStatus } from '../../types/tool-call.types'

import {
  applyClientCompactionToMessages,
  buildCompactionRequestMessages,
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
})
