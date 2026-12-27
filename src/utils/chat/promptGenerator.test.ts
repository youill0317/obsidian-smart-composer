import { App, Platform, TFile, TFolder, requestUrl } from 'obsidian'

import { plainTextToEditorState } from '../../components/chat-view/chat-input/utils/plain-text-to-editor-state'
import { AnthropicProvider } from '../../core/llm/anthropic'
import { GeminiProvider } from '../../core/llm/gemini'
import { OpenAIMessageAdapter } from '../../core/llm/openaiMessageAdapter'
import { RAGException } from '../../core/rag/ragErrors'
import { smartComposerSettingsSchema } from '../../settings/schema/setting.types'
import { ChatMessage, ChatUserMessage } from '../../types/chat'
import { ToolCallResponseStatus } from '../../types/tool-call.types'
import * as fetchUtils from '../fetch-utils'

import { PromptGenerator } from './promptGenerator'
import { YoutubeTranscript } from './youtube-transcript'

it('keeps the current file stable during a response and refreshes it on the next turn', async () => {
  let note = 'original note content'
  const app = {
    vault: { cachedRead: async () => note },
    workspace: { getLeavesOfType: () => [] },
  } as unknown as App
  const generator = new PromptGenerator(
    jest.fn(),
    app,
    smartComposerSettingsSchema.parse({}),
  )
  const messages: ChatMessage[] = []
  const send = async (text: string) => {
    const message: ChatUserMessage = {
      role: 'user',
      id: text,
      content: plainTextToEditorState(text),
      promptContent: null,
      mentionables: [
        { type: 'current-file', file: { path: 'note.md' } as TFile },
      ],
    }
    const compiled = await generator.compileUserMessage({
      message,
      previousMessages: messages,
    })
    messages.push({ ...message, ...compiled })
  }
  const request = async () =>
    (
      await generator.generateRequestMessages({
        messages,
        model: { providerType: 'openai-compatible', model: 'local' },
      })
    ).requestMessages

  await send('Summarize')
  const first = await request()
  expect(JSON.stringify(first)).toContain(note)

  note = 'revised note content'
  messages.push({ role: 'assistant', id: 'answer', content: 'Summary' })
  expect((await request()).slice(0, first.length)).toEqual(first)

  await send('What changed?')
  const next = JSON.stringify(await request())
  expect(next).toContain(note)
  expect(next).not.toContain('original note content')
})

describe('PromptGenerator mobile URL handling', () => {
  const originalIsDesktop = Platform.isDesktop
  const requestUrlMock = requestUrl as jest.Mock

  afterEach(() => {
    Platform.isDesktop = originalIsDesktop
    jest.restoreAllMocks()
  })

  it('omits the websearch fallback block for mentioned URLs on mobile without fetching', async () => {
    Platform.isDesktop = false
    requestUrlMock.mockClear()
    const requestPublicUrlSpy = jest.spyOn(fetchUtils, 'requestPublicUrl')
    const youtubeSpy = jest.spyOn(
      YoutubeTranscript,
      'fetchTranscriptAndMetadata',
    )

    const app = {
      vault: { cachedRead: async () => '' },
      workspace: { getLeavesOfType: () => [] },
    } as unknown as App
    const generator = new PromptGenerator(
      jest.fn(),
      app,
      smartComposerSettingsSchema.parse({}),
    )

    const message: ChatUserMessage = {
      role: 'user',
      id: 'mobile-url-msg',
      content: plainTextToEditorState('Summarize these links'),
      promptContent: null,
      mentionables: [
        { type: 'url', url: 'https://example.com/article' },
        { type: 'url', url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' },
      ],
    }

    const compiled = await generator.compileUserMessage({
      message,
      previousMessages: [],
    })

    const promptText = JSON.stringify(compiled.promptContent)
    expect(promptText).toContain('Summarize these links')
    expect(promptText).not.toContain('Potentially Relevant Websearch Results')
    expect(promptText).not.toContain('only supported on desktop')
    expect(requestPublicUrlSpy).not.toHaveBeenCalled()
    expect(youtubeSpy).not.toHaveBeenCalled()
    expect(requestUrlMock).not.toHaveBeenCalled()
  })

  it('fetches and compiles mentioned URLs on desktop', async () => {
    Platform.isDesktop = true
    const requestPublicUrlSpy = jest
      .spyOn(fetchUtils, 'requestPublicUrl')
      .mockResolvedValue({
        text: '<p>Example page body</p>',
      } as Awaited<ReturnType<typeof fetchUtils.requestPublicUrl>>)

    const app = {
      vault: { cachedRead: async () => '' },
      workspace: { getLeavesOfType: () => [] },
    } as unknown as App
    const generator = new PromptGenerator(
      jest.fn(),
      app,
      smartComposerSettingsSchema.parse({}),
    )

    const message: ChatUserMessage = {
      role: 'user',
      id: 'desktop-url-msg',
      content: plainTextToEditorState('Summarize this link'),
      promptContent: null,
      mentionables: [{ type: 'url', url: 'https://example.com/article' }],
    }

    const compiled = await generator.compileUserMessage({
      message,
      previousMessages: [],
    })

    const promptText = JSON.stringify(compiled.promptContent)
    expect(promptText).toContain('Potentially Relevant Websearch Results')
    expect(promptText).toContain('https://example.com/article')
    expect(promptText).toContain('Example page body')
    expect(requestPublicUrlSpy).toHaveBeenCalledWith({
      url: 'https://example.com/article',
    })
  })
})

describe('PromptGenerator tool-call pairing and history trimming', () => {
  const createGenerator = () => {
    const app = {
      vault: { cachedRead: async () => '' },
      workspace: { getLeavesOfType: () => [] },
    } as unknown as App
    return new PromptGenerator(
      jest.fn(),
      app,
      smartComposerSettingsSchema.parse({}),
    )
  }

  const userMsg = (id: string, text: string): ChatUserMessage => ({
    role: 'user',
    id,
    content: null,
    promptContent: text,
    mentionables: [],
  })

  it('pairs matching tool calls and drops orphaned tool calls and unmatched tool responses', async () => {
    const generator = createGenerator()
    const messages: ChatMessage[] = [
      userMsg('u1', 'Run tools'),
      {
        role: 'assistant',
        id: 'a1',
        content: 'Calling two tools',
        toolCallRequests: [
          { id: 'tc-matched', name: 'read_file', arguments: '{"path":"a.md"}' },
          {
            id: 'tc-orphan',
            name: 'read_file',
            arguments: '{"path":"missing.md"}',
          },
        ],
      },
      {
        role: 'tool',
        id: 't1',
        toolCalls: [
          {
            request: {
              id: 'tc-matched',
              name: 'read_file',
              arguments: '{"path":"a.md"}',
            },
            response: {
              status: ToolCallResponseStatus.Success,
              data: { type: 'text', text: 'content of a.md' },
            },
          },
          {
            request: {
              id: 'tc-unmatched-result',
              name: 'search',
              arguments: '{"q":"orphan"}',
            },
            response: {
              status: ToolCallResponseStatus.Success,
              data: { type: 'text', text: 'should be dropped' },
            },
          },
        ],
      },
      {
        role: 'assistant',
        id: 'a2',
        content: 'All tool calls here are orphaned',
        toolCallRequests: [
          { id: 'tc-all-orphan', name: 'search', arguments: '{}' },
        ],
      },
      userMsg('u2', 'Thanks'),
    ]

    const { requestMessages } = await generator.generateRequestMessages({
      messages,
      model: { providerType: 'ollama', model: 'qwen2.5:14b' },
    })

    const assistantMessages = requestMessages.filter(
      (m) => m.role === 'assistant',
    )
    const toolMessages = requestMessages.filter((m) => m.role === 'tool')

    expect(assistantMessages).toHaveLength(2)
    expect(assistantMessages[0].tool_calls).toEqual([
      { id: 'tc-matched', name: 'read_file', arguments: '{"path":"a.md"}' },
    ])
    // Keep tool_calls as undefined when all tool calls on an assistant message are filtered out
    expect(assistantMessages[1].tool_calls).toBeUndefined()

    expect(toolMessages).toHaveLength(1)
    expect(toolMessages[0].tool_call.id).toBe('tc-matched')
    expect(toolMessages[0].content).toBe('content of a.md')
  })

  it('selects the exact earliest user turn fitting historyLimit.target using binary search without trailing rebuild', async () => {
    const generator = createGenerator()
    const buildRequestSpy = jest.spyOn(
      generator as unknown as { buildRequest: (...args: unknown[]) => unknown },
      'buildRequest',
    )

    // 16 turns, each with a 100-char user message and a 100-char assistant reply.
    // tokensPerChar = 1.0 (prompt_tokens === requestChars).
    const messages: ChatMessage[] = []
    for (let i = 0; i < 16; i++) {
      messages.push(userMsg(`u-${i}`, `U${i}:` + 'a'.repeat(100)))
      if (i < 15) {
        messages.push({
          role: 'assistant',
          id: `a-${i}`,
          content: `A${i}:` + 'b'.repeat(100),
          requestChars: 1000,
          metadata: {
            usage: {
              prompt_tokens: 1000,
              completion_tokens: 10,
              total_tokens: 1010,
            },
          },
        })
      }
    }

    // Measure exact requestChars for suffix starting at u-10 (index 20) and u-9 (index 18)
    const atU10 = await generator.generateRequestMessages({
      messages: messages.slice(20),
      model: { providerType: 'ollama', model: 'qwen2.5:14b' },
      contextWindow: 100_000,
    })
    const atU9 = await generator.generateRequestMessages({
      messages: messages.slice(18),
      model: { providerType: 'ollama', model: 'qwen2.5:14b' },
      contextWindow: 100_000,
    })

    // Choose contextWindow so that target = 0.7 * contextWindow equals atU10.requestChars exactly.
    // Since tokensPerChar === 1, u-10 fits (<= target) while u-9 exceeds target.
    const contextWindow = atU10.requestChars / 0.7
    expect(atU9.requestChars).toBeGreaterThan(contextWindow * 0.7)

    buildRequestSpy.mockClear()
    const result = await generator.generateRequestMessages({
      messages,
      model: { providerType: 'ollama', model: 'qwen2.5:14b' },
      contextWindow,
    })

    expect(result.requestStartId).toBe('u-10')
    expect(result.requestChars).toBe(atU10.requestChars)
    expect(result.requestMessages).toEqual(atU10.requestMessages)
    // 1 initial build + ceil(log2(14)) = 4 binary search probes = 5 calls (no trailing rebuild)
    expect(buildRequestSpy).toHaveBeenCalledTimes(5)
  })

  it('reuses the initial build when start === currentTurn and falls back to currentTurn on single-turn overflow', async () => {
    const generator = createGenerator()
    const buildRequestSpy = jest.spyOn(
      generator as unknown as { buildRequest: (...args: unknown[]) => unknown },
      'buildRequest',
    )

    // Case 1: start === currentTurn because prior assistant already cut to currentTurn (u-1)
    const messagesAtCurrentTurn: ChatMessage[] = [
      userMsg('u-0', 'x'.repeat(500)),
      {
        role: 'assistant',
        id: 'a-0',
        content: 'y'.repeat(500),
        requestChars: 1000,
        requestStartId: 'u-1',
        metadata: {
          usage: {
            prompt_tokens: 1000,
            completion_tokens: 10,
            total_tokens: 1010,
          },
        },
      },
      userMsg('u-1', 'z'.repeat(500)),
    ]

    buildRequestSpy.mockClear()
    const reused = await generator.generateRequestMessages({
      messages: messagesAtCurrentTurn,
      model: { providerType: 'ollama', model: 'qwen2.5:14b' },
      contextWindow: 100, // forces overflow even for a single turn
    })

    expect(reused.requestStartId).toBe('u-1')
    expect(buildRequestSpy).toHaveBeenCalledTimes(1)

    // Case 2: Multiple turns, but even the latest turn alone exceeds historyLimit.target
    const overflowMessages: ChatMessage[] = [
      userMsg('u-0', 'x'.repeat(400)),
      {
        role: 'assistant',
        id: 'a-0',
        content: 'y'.repeat(400),
      },
      userMsg('u-1', 'x'.repeat(400)),
      {
        role: 'assistant',
        id: 'a-1',
        content: 'y'.repeat(400),
        requestChars: 1000,
        metadata: {
          usage: {
            prompt_tokens: 1000,
            completion_tokens: 10,
            total_tokens: 1010,
          },
        },
      },
      userMsg('u-2', 'z'.repeat(400)),
    ]

    buildRequestSpy.mockClear()
    const fallback = await generator.generateRequestMessages({
      messages: overflowMessages,
      model: { providerType: 'ollama', model: 'qwen2.5:14b' },
      contextWindow: 100,
    })

    expect(fallback.requestStartId).toBe('u-2')
    // 1 initial build + 1 candidate probe (u-1) + 1 fallback build (currentTurn = u-2)
    expect(buildRequestSpy).toHaveBeenCalledTimes(3)
  })

  it('ignores missing or non-user requestStartId and preserves first-match semantics for duplicate IDs', async () => {
    const generator = createGenerator()

    // Missing and non-user requestStartId should fall back to start = 0
    const invalidCutMessages: ChatMessage[] = [
      userMsg('u-0', 'first'),
      {
        role: 'assistant',
        id: 'a-0',
        content: 'reply 0',
        requestStartId: 'non-existent-id',
      },
      userMsg('u-1', 'second'),
      {
        role: 'assistant',
        id: 'a-1',
        content: 'reply 1',
        requestStartId: 'a-0', // points to an assistant message, not a user message
        requestChars: 1000,
        metadata: {
          usage: {
            prompt_tokens: 100,
            completion_tokens: 10,
            total_tokens: 110,
          },
        },
      },
      userMsg('u-2', 'third'),
    ]

    const invalidCutResult = await generator.generateRequestMessages({
      messages: invalidCutMessages,
      model: { providerType: 'ollama', model: 'qwen2.5:14b' },
      contextWindow: 100_000,
    })
    expect(invalidCutResult.requestStartId).toBeUndefined()
    expect(
      invalidCutResult.requestMessages.some((m) => m.content === 'first'),
    ).toBe(true)

    // Duplicate ID: first occurrence is at index 2 (u-dup), second at index 4 (u-dup).
    // First-match semantics must select index 2, keeping index 2's content.
    const duplicateIdMessages: ChatMessage[] = [
      userMsg('u-0', 'turn 0'),
      {
        role: 'assistant',
        id: 'a-0',
        content: 'reply 0',
      },
      userMsg('dup-id', 'first dup'),
      {
        role: 'assistant',
        id: 'a-1',
        content: 'reply 1',
        requestStartId: 'dup-id',
        requestChars: 1000,
        metadata: {
          usage: {
            prompt_tokens: 100,
            completion_tokens: 10,
            total_tokens: 110,
          },
        },
      },
      userMsg('dup-id', 'second dup'),
    ]

    const duplicateResult = await generator.generateRequestMessages({
      messages: duplicateIdMessages,
      model: { providerType: 'ollama', model: 'qwen2.5:14b' },
      contextWindow: 100_000,
    })
    expect(duplicateResult.requestStartId).toBe('dup-id')
    expect(
      duplicateResult.requestMessages.some((m) => m.content === 'first dup'),
    ).toBe(true)
    expect(
      duplicateResult.requestMessages.some((m) => m.content === 'turn 0'),
    ).toBe(false)
  })

  it('skips client-side trimming and builds once for provider-compacted histories', async () => {
    const generator = createGenerator()
    const buildRequestSpy = jest.spyOn(
      generator as unknown as { buildRequest: (...args: unknown[]) => unknown },
      'buildRequest',
    )

    const messages: ChatMessage[] = [
      userMsg('u-0', 'old question ' + 'a'.repeat(500)),
      {
        role: 'assistant',
        id: 'a-0',
        content: 'compacted summary reply',
        providerMetadata: {
          anthropic: {
            compaction: {
              type: 'compaction',
              content: 'compacted summary payload',
            },
          },
        },
        requestChars: 500,
        metadata: {
          usage: {
            prompt_tokens: 500_000,
            completion_tokens: 50,
            total_tokens: 500_050,
          },
        },
      },
      userMsg('u-1', 'follow-up after compaction'),
    ]

    const result = await generator.generateRequestMessages({
      messages,
      model: { providerType: 'anthropic', model: 'claude-opus-4-6' },
      contextWindow: 100,
    })

    expect(result.requestStartId).toBeUndefined()
    expect(buildRequestSpy).toHaveBeenCalledTimes(1)
    expect(
      result.requestMessages.some(
        (m) => m.content === 'follow-up after compaction',
      ),
    ).toBe(true)
    // requestChars counts system + compacted assistant + follow-up + compaction payload, not pre-compaction u-0
    expect(result.requestChars).toBeGreaterThan(
      'compacted summary payload'.length,
    )
    expect(result.requestChars).toBeLessThan(
      result.requestMessages
        .map((m) => (typeof m.content === 'string' ? m.content.length : 0))
        .reduce((a, b) => a + b, 0),
    )
  })
})

describe('PromptGenerator client compaction anchoring', () => {
  const createGenerator = (systemPrompt = '') => {
    const app = {
      vault: { cachedRead: async () => '' },
      workspace: { getLeavesOfType: () => [] },
    } as unknown as App
    return new PromptGenerator(
      jest.fn(),
      app,
      smartComposerSettingsSchema.parse({ systemPrompt }),
    )
  }

  it('omits pre-anchor history, injects summary + custom instructions + pre-cut currentFile, skips trailing tool messages, and excludes pre-anchor chars from requestChars', async () => {
    const generator = createGenerator('Be concise and cite sources.')
    const messages: ChatMessage[] = [
      {
        role: 'user',
        id: 'u1',
        content: plainTextToEditorState('Very long earlier question'),
        promptContent: 'VERY_LONG_EARLIER_QUESTION '.repeat(100),
        mentionables: [],
        currentFile: {
          path: 'research.md',
          content: 'Current note body',
        },
      },
      {
        role: 'assistant',
        id: 'a1',
        content: 'VERY_LONG_EARLIER_ANSWER '.repeat(100),
        toolCallRequests: [{ id: 'tc1', name: 'search', arguments: '{}' }],
        clientCompaction: {
          summary: 'Compacted summary of research discussion.',
          customInstructions: 'focus on citations',
          mode: 'manual',
        },
      },
      {
        role: 'tool',
        id: 't1',
        toolCalls: [
          {
            request: { id: 'tc1', name: 'search', arguments: '{}' },
            response: {
              status: ToolCallResponseStatus.Success,
              data: { type: 'text', text: 'OLD_TOOL_RESULT '.repeat(50) },
            },
          },
        ],
      },
      {
        role: 'user',
        id: 'u2',
        content: plainTextToEditorState('Next question'),
        promptContent: 'Next question',
        mentionables: [],
      },
    ]

    const result = await generator.generateRequestMessages({
      messages,
      model: { providerType: 'gemini', model: 'gemini-2.5-pro' },
    })

    const serialized = JSON.stringify(result.requestMessages)
    expect(serialized).not.toContain('VERY_LONG_EARLIER_QUESTION')
    expect(serialized).not.toContain('VERY_LONG_EARLIER_ANSWER')
    expect(serialized).not.toContain('OLD_TOOL_RESULT')
    expect(serialized).toContain('Compacted summary of research discussion.')
    expect(serialized).toContain('Be concise and cite sources.')
    expect(serialized).toContain('research.md')
    expect(serialized).toContain('Current note body')
    expect(serialized).toContain('Next question')
    // No orphaned tool messages
    expect(result.requestMessages.some((m) => m.role === 'tool')).toBe(false)
    // requestChars excludes the ~5000+ pre-anchor chars
    expect(result.requestChars).toBeLessThan(3500)
  })

  it('keeps provider-native compaction unchanged when no newer clientCompaction exists', async () => {
    const generator = createGenerator()
    const messages: ChatMessage[] = [
      {
        role: 'user',
        id: 'u1',
        content: plainTextToEditorState('Old turn'),
        promptContent: 'Old turn',
        mentionables: [],
      },
      {
        role: 'assistant',
        id: 'a1',
        content: 'Old reply',
        providerMetadata: {
          anthropic: {
            compaction: {
              type: 'compaction',
              content: 'Anthropic native compaction',
            },
          },
        },
      },
      {
        role: 'user',
        id: 'u2',
        content: plainTextToEditorState('Follow up'),
        promptContent: 'Follow up',
        mentionables: [],
      },
    ]

    const result = await generator.generateRequestMessages({
      messages,
      model: { providerType: 'anthropic', model: 'claude-sonnet-4-5' },
    })

    // Provider adapter receives full message array with anthropic providerMetadata
    expect(
      result.requestMessages.some(
        (m) =>
          m.role === 'assistant' &&
          m.providerMetadata?.anthropic?.compaction?.content ===
            'Anthropic native compaction',
      ),
    ).toBe(true)
    expect(JSON.stringify(result.requestMessages)).not.toContain(
      '<conversation_summary>',
    )
  })

  it('signals didAdvanceHistoryStart when a non-compacting provider exceeds historyLimit.limit', async () => {
    const generator = createGenerator()
    const messages: ChatMessage[] = [
      {
        role: 'user',
        id: 'u1',
        content: plainTextToEditorState('Turn 1'),
        promptContent: 'A'.repeat(2000),
        mentionables: [],
      },
      {
        role: 'assistant',
        id: 'a1',
        content: 'B'.repeat(2000),
        requestChars: 4000,
        metadata: {
          usage: {
            prompt_tokens: 4000,
            completion_tokens: 100,
            total_tokens: 4100,
          },
        },
      },
      {
        role: 'user',
        id: 'u2',
        content: plainTextToEditorState('Turn 2'),
        promptContent: 'C'.repeat(2000),
        mentionables: [],
      },
    ]

    const result = await generator.generateRequestMessages({
      messages,
      model: { providerType: 'ollama', model: 'llama3' },
      contextWindow: 5000,
    })

    expect(result.didAdvanceHistoryStart).toBe(true)
    expect(result.requestStartId).toBe('u2')
    expect(result.previousRequestStartId).toBeUndefined()
  })

  it('returns previousRequestStartId when advancing past an existing cutoff and excludes pre-cutoff turns from generateCompactionHistoryMessages', async () => {
    const generator = createGenerator()
    const messages: ChatMessage[] = [
      {
        role: 'user',
        id: 'u1',
        content: plainTextToEditorState('Turn 1 with vault note'),
        promptContent: 'EXCLUDED_VAULT_CONTEXT_TURN_1 '.repeat(60),
        mentionables: [],
      },
      {
        role: 'assistant',
        id: 'a1',
        content: 'Reply 1',
      },
      {
        role: 'user',
        id: 'u2',
        content: plainTextToEditorState('Turn 2'),
        promptContent: 'ACTIVE_TURN_2 '.repeat(150),
        mentionables: [],
      },
      {
        role: 'assistant',
        id: 'a2',
        content: 'Reply 2 '.repeat(250),
        requestStartId: 'u2',
        requestChars: 4000,
        metadata: {
          usage: {
            prompt_tokens: 4000,
            completion_tokens: 100,
            total_tokens: 4100,
          },
        },
      },
      {
        role: 'user',
        id: 'u3',
        content: plainTextToEditorState('Turn 3'),
        promptContent: 'CURRENT_TURN_3 '.repeat(150),
        mentionables: [],
      },
    ]

    const result = await generator.generateRequestMessages({
      messages,
      model: { providerType: 'ollama', model: 'llama3' },
      contextWindow: 5000,
    })

    expect(result.didAdvanceHistoryStart).toBe(true)
    expect(result.previousRequestStartId).toBe('u2')
    expect(result.requestStartId).toBe('u3')

    const compactionHistory = await generator.generateCompactionHistoryMessages(
      {
        messages,
        model: { providerType: 'ollama', model: 'llama3' },
      },
    )
    const serialized = JSON.stringify(compactionHistory)
    expect(serialized).not.toContain('EXCLUDED_VAULT_CONTEXT_TURN_1')
    expect(serialized).toContain('ACTIVE_TURN_2')
    expect(serialized).toContain('CURRENT_TURN_3')
  })
})

describe('PromptGenerator attachment-only compilation', () => {
  it('omits trailing whitespace-only text part on image-only turns and produces valid provider payloads', async () => {
    const getRagEngine = jest.fn()
    const app = {
      vault: { cachedRead: async () => '' },
      workspace: { getLeavesOfType: () => [] },
    } as unknown as App
    const generator = new PromptGenerator(
      getRagEngine,
      app,
      smartComposerSettingsSchema.parse({}),
    )

    const imageUrl = 'data:image/png;base64,iVBORw0KGgo='
    const message: ChatUserMessage = {
      role: 'user',
      id: 'img-only',
      content: plainTextToEditorState(''),
      promptContent: null,
      mentionables: [
        {
          type: 'image',
          name: 'screenshot.png',
          mimeType: 'image/png',
          data: imageUrl,
        },
      ],
    }

    const compiled = await generator.compileUserMessagePrompt({ message })
    expect(compiled.shouldUseRAG).toBe(false)
    expect(getRagEngine).not.toHaveBeenCalled()
    expect(compiled.promptContent).toEqual([
      {
        type: 'image_url',
        image_url: { url: imageUrl },
      },
    ])

    const requestMessage = {
      role: 'user' as const,
      content: compiled.promptContent ?? '',
    }

    const openAiAdapter = new (class extends OpenAIMessageAdapter {
      parse(msg: typeof requestMessage) {
        return this.parseRequestMessage(msg)
      }
    })()
    const openAiParsed = openAiAdapter.parse(requestMessage)
    expect(openAiParsed).toEqual({
      role: 'user',
      content: [{ type: 'image_url', image_url: { url: imageUrl } }],
    })

    const anthropicParsed =
      AnthropicProvider.parseRequestMessage(requestMessage)
    expect(anthropicParsed).toEqual({
      role: 'user',
      content: [
        {
          type: 'image',
          source: {
            type: 'base64',
            media_type: 'image/png',
            data: 'iVBORw0KGgo=',
          },
        },
      ],
    })

    const geminiParsed = GeminiProvider.parseRequestMessage(requestMessage)
    expect(geminiParsed).toEqual({
      role: 'user',
      parts: [
        {
          inlineData: {
            mimeType: 'image/png',
            data: 'iVBORw0KGgo=',
          },
        },
      ],
    })
  })

  it('includes small file-only attachments directly when within thresholdTokens', async () => {
    const processQuery = jest.fn()
    const getRagEngine = jest.fn().mockResolvedValue({ processQuery })
    const smallNoteContent = 'Short note content.'
    const app = {
      vault: { cachedRead: async () => smallNoteContent },
      workspace: { getLeavesOfType: () => [] },
    } as unknown as App
    const settings = smartComposerSettingsSchema.parse({
      ragOptions: {
        thresholdTokens: 1000,
      },
    })
    const generator = new PromptGenerator(getRagEngine, app, settings)

    const message: ChatUserMessage = {
      role: 'user',
      id: 'small-file-only',
      content: plainTextToEditorState('   '),
      promptContent: null,
      mentionables: [
        {
          type: 'file',
          file: { path: 'notes/small.md', name: 'small.md' } as TFile,
        },
      ],
    }

    const compiled = await generator.compileUserMessagePrompt({ message })
    expect(compiled.shouldUseRAG).toBe(false)
    expect(getRagEngine).not.toHaveBeenCalled()
    expect(processQuery).not.toHaveBeenCalled()
    expect(Array.isArray(compiled.promptContent)).toBe(true)
    expect(JSON.stringify(compiled.promptContent)).toContain('notes/small.md')
    expect(JSON.stringify(compiled.promptContent)).toContain(smallNoteContent)
  })

  it('rejects empty-query file attachments that exceed thresholdTokens instead of bypassing RAG limits', async () => {
    const processQuery = jest.fn()
    const getRagEngine = jest.fn().mockResolvedValue({ processQuery })
    const largeNoteContent = 'Long note paragraph content. '.repeat(200)
    const app = {
      vault: { cachedRead: async () => largeNoteContent },
      workspace: { getLeavesOfType: () => [] },
    } as unknown as App
    const settings = smartComposerSettingsSchema.parse({
      ragOptions: {
        thresholdTokens: 10,
      },
    })
    const generator = new PromptGenerator(getRagEngine, app, settings)

    const message: ChatUserMessage = {
      role: 'user',
      id: 'large-file-only',
      content: plainTextToEditorState('   '),
      promptContent: null,
      mentionables: [
        {
          type: 'file',
          file: { path: 'notes/large.md', name: 'large.md' } as TFile,
        },
      ],
    }

    let caught: unknown
    try {
      await generator.compileUserMessagePrompt({ message })
    } catch (error) {
      caught = error
    }

    expect(caught).toBeInstanceOf(RAGException)
    expect((caught as RAGException).summary.code).toBe('query-required')
    expect((caught as RAGException).summary.canRetry).toBe(false)
    expect((caught as RAGException).summary.canOpenSettings).toBe(true)
    expect(getRagEngine).not.toHaveBeenCalled()
    expect(processQuery).not.toHaveBeenCalled()
  })

  it('rejects empty-query image + large folder attachments that exceed thresholdTokens', async () => {
    const processQuery = jest.fn()
    const getRagEngine = jest.fn().mockResolvedValue({ processQuery })
    const largeNoteContent = 'Folder note content. '.repeat(200)
    const childFileA = Object.assign(Object.create(TFile.prototype) as TFile, {
      path: 'projects/a.md',
      name: 'a.md',
    })
    const childFileB = Object.assign(Object.create(TFile.prototype) as TFile, {
      path: 'projects/b.md',
      name: 'b.md',
    })
    const folder = Object.assign(Object.create(TFolder.prototype) as TFolder, {
      path: 'projects',
      name: 'projects',
      children: [childFileA, childFileB],
    })
    const app = {
      vault: { cachedRead: async () => largeNoteContent },
      workspace: { getLeavesOfType: () => [] },
    } as unknown as App
    const settings = smartComposerSettingsSchema.parse({
      ragOptions: {
        thresholdTokens: 10,
      },
    })
    const generator = new PromptGenerator(getRagEngine, app, settings)

    const message: ChatUserMessage = {
      role: 'user',
      id: 'image-plus-large-folder',
      content: plainTextToEditorState(''),
      promptContent: null,
      mentionables: [
        {
          type: 'image',
          name: 'diagram.png',
          mimeType: 'image/png',
          data: 'data:image/png;base64,iVBORw0KGgo=',
        },
        {
          type: 'folder',
          folder,
        },
      ],
    }

    await expect(
      generator.compileUserMessagePrompt({ message }),
    ).rejects.toThrow(RAGException)
    expect(getRagEngine).not.toHaveBeenCalled()
    expect(processQuery).not.toHaveBeenCalled()
  })
})
