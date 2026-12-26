import { App, Platform, TFile, TFolder, requestUrl } from 'obsidian'

import { plainTextToEditorState } from '../../components/chat-view/chat-input/utils/plain-text-to-editor-state'
import { smartComposerSettingsSchema } from '../../settings/schema/setting.types'
import { ChatMessage, ChatUserMessage } from '../../types/chat'
import { ToolCallResponseStatus } from '../../types/tool-call.types'
import * as fetchUtils from '../fetch-utils'
import { tokenCount } from '../llm/token'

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

describe('PromptGenerator Canvas and heading mentions', () => {
  it('formats .canvas files into readable Markdown and handles malformed JSON safely', async () => {
    const validCanvas = JSON.stringify({
      nodes: [
        {
          id: 'g1',
          type: 'group',
          x: 0,
          y: 0,
          width: 500,
          height: 400,
          label: 'Core',
        },
        {
          id: 'n1',
          type: 'text',
          x: 10,
          y: 20,
          width: 200,
          height: 100,
          text: 'Auth Service',
        },
        {
          id: 'n2',
          type: 'file',
          x: 300,
          y: 20,
          width: 200,
          height: 100,
          file: 'docs/auth.md',
        },
        {
          id: 'n3',
          type: 'link',
          x: 300,
          y: 200,
          width: 200,
          height: 100,
          url: 'https://example.com',
        },
      ],
      edges: [
        { id: 'e1', fromNode: 'n1', toNode: 'n2', label: 'documented in' },
      ],
    })
    const contents: Record<string, string> = {
      'boards/system.canvas': validCanvas,
      'boards/broken.canvas': '{ invalid json',
    }
    const app = {
      vault: {
        cachedRead: jest.fn(async (file: TFile) => contents[file.path] ?? ''),
      },
      workspace: { getLeavesOfType: () => [] },
    } as unknown as App

    const generator = new PromptGenerator(
      jest.fn(),
      app,
      smartComposerSettingsSchema.parse({}),
    )

    const message: ChatUserMessage = {
      role: 'user',
      id: 'canvas-msg',
      content: plainTextToEditorState('Explain this board'),
      promptContent: null,
      mentionables: [
        {
          type: 'file',
          file: {
            path: 'boards/system.canvas',
            name: 'system.canvas',
            extension: 'canvas',
          } as TFile,
        },
        {
          type: 'file',
          file: {
            path: 'boards/broken.canvas',
            name: 'broken.canvas',
            extension: 'canvas',
          } as TFile,
        },
      ],
    }

    const compiled = await generator.compileUserMessagePrompt({ message })
    const text = JSON.stringify(compiled.promptContent)

    expect(text).toContain('## Groups')
    expect(text).toContain('Core')
    expect(text).toContain('Auth Service')
    expect(text).toContain('[[docs/auth.md]]')
    expect(text).toContain('https://example.com')
    expect(text).toContain('Auth Service -> docs/auth.md (documented in)')
    expect(text).not.toContain('width')
    expect(text).toContain('Unable to parse Canvas file (boards/broken.canvas)')
  })

  it('excludes .canvas files from RAG scope while still embedding formatted Canvas content', async () => {
    const validCanvas = JSON.stringify({
      nodes: [{ id: 'n1', type: 'text', text: 'Canvas Summary Card' }],
      edges: [],
    })
    const longMarkdown = 'word '.repeat(5000)
    const contents: Record<string, string> = {
      'boards/board.canvas': validCanvas,
      'notes/huge.md': longMarkdown,
    }

    const processQuery = jest.fn(async () => [])
    const app = {
      vault: {
        cachedRead: jest.fn(async (file: TFile) => contents[file.path] ?? ''),
      },
      workspace: { getLeavesOfType: () => [] },
    } as unknown as App

    const settings = smartComposerSettingsSchema.parse({})
    settings.ragOptions.thresholdTokens = 100

    const generator = new PromptGenerator(
      async () => ({ processQuery }) as unknown as never,
      app,
      settings,
    )

    const message: ChatUserMessage = {
      role: 'user',
      id: 'rag-canvas-msg',
      content: plainTextToEditorState('Compare board and note'),
      promptContent: null,
      mentionables: [
        {
          type: 'file',
          file: {
            path: 'boards/board.canvas',
            name: 'board.canvas',
            extension: 'canvas',
          } as TFile,
        },
        {
          type: 'file',
          file: {
            path: 'notes/huge.md',
            name: 'huge.md',
            extension: 'md',
          } as TFile,
        },
      ],
    }

    const compiled = await generator.compileUserMessagePrompt({ message })

    expect(compiled.shouldUseRAG).toBe(true)
    expect(processQuery).toHaveBeenCalledWith(
      expect.objectContaining({
        scope: {
          files: ['notes/huge.md'],
          folders: [],
        },
      }),
    )
    expect(JSON.stringify(compiled.promptContent)).toContain(
      'Canvas Summary Card',
    )
  })

  it('slices only the targeted heading section and degrades safely for missing headings', async () => {
    const noteContent = [
      '# Title',
      'Top intro.',
      '## Target Section',
      'Target body.',
      '### Nested Sub',
      'Nested body.',
      '## Next Section',
      'Should not be included.',
    ].join('\n')

    const noteFile = {
      path: 'notes/plan.md',
      name: 'plan.md',
      extension: 'md',
    } as TFile

    const app = {
      vault: {
        cachedRead: jest.fn(async () => noteContent),
      },
      workspace: { getLeavesOfType: () => [] },
      metadataCache: {
        getFileCache: jest.fn(() => ({
          headings: [
            {
              heading: 'Title',
              level: 1,
              position: {
                start: { line: 0, col: 0, offset: 0 },
                end: { line: 0, col: 7, offset: 7 },
              },
            },
            {
              heading: 'Target Section',
              level: 2,
              position: {
                start: { line: 2, col: 0, offset: 19 },
                end: { line: 2, col: 17, offset: 36 },
              },
            },
            {
              heading: 'Nested Sub',
              level: 3,
              position: {
                start: { line: 4, col: 0, offset: 50 },
                end: { line: 4, col: 14, offset: 64 },
              },
            },
            {
              heading: 'Next Section',
              level: 2,
              position: {
                start: { line: 6, col: 0, offset: 78 },
                end: { line: 6, col: 15, offset: 93 },
              },
            },
          ],
        })),
      },
    } as unknown as App

    const generator = new PromptGenerator(
      jest.fn(),
      app,
      smartComposerSettingsSchema.parse({}),
    )

    const message: ChatUserMessage = {
      role: 'user',
      id: 'heading-msg',
      content: plainTextToEditorState('Summarize these sections'),
      promptContent: null,
      mentionables: [
        {
          type: 'heading',
          file: noteFile,
          heading: 'Target Section',
          level: 2,
          startLine: 3,
        },
        {
          type: 'heading',
          file: noteFile,
          heading: 'Missing Section',
          level: 2,
          startLine: 99,
        },
      ],
    }

    const compiled = await generator.compileUserMessagePrompt({ message })
    const textPart = Array.isArray(compiled.promptContent)
      ? compiled.promptContent.find((part) => part.type === 'text')
      : null
    const text = textPart && textPart.type === 'text' ? textPart.text : ''

    expect(text).toContain('## Target Section')
    expect(text).toContain('Target body.')
    expect(text).toContain('### Nested Sub')
    expect(text).toContain('Nested body.')
    expect(text).not.toContain('Should not be included.')
    expect(text).not.toContain('Top intro.')
    expect(text).toContain(
      '[Heading "#Missing Section" was not found in notes/plan.md]',
    )
  })

  it('does not include .canvas files discovered inside mentioned folders', async () => {
    const mdFile = Object.assign(Object.create(TFile.prototype) as TFile, {
      path: 'workspace/note.md',
      name: 'note.md',
      extension: 'md',
    })
    const nestedCanvas = Object.assign(
      Object.create(TFile.prototype) as TFile,
      {
        path: 'workspace/board.canvas',
        name: 'board.canvas',
        extension: 'canvas',
      },
    )
    const folder = Object.assign(Object.create(TFolder.prototype) as TFolder, {
      path: 'workspace',
      name: 'workspace',
      children: [mdFile, nestedCanvas],
    })

    const cachedRead = jest.fn(async (file: TFile) => {
      if (file.path === 'workspace/note.md') return 'Markdown folder note.'
      if (file.path === 'workspace/board.canvas') {
        return JSON.stringify({
          nodes: [{ id: 'n1', type: 'text', text: 'Hidden Folder Canvas' }],
          edges: [],
        })
      }
      return ''
    })
    const app = {
      vault: { cachedRead },
      workspace: { getLeavesOfType: () => [] },
    } as unknown as App

    const generator = new PromptGenerator(
      jest.fn(),
      app,
      smartComposerSettingsSchema.parse({}),
    )

    const message: ChatUserMessage = {
      role: 'user',
      id: 'folder-canvas-msg',
      content: plainTextToEditorState('Summarize this folder'),
      promptContent: null,
      mentionables: [{ type: 'folder', folder }],
    }

    const compiled = await generator.compileUserMessagePrompt({ message })
    const text = JSON.stringify(compiled.promptContent)

    expect(text).toContain('Markdown folder note.')
    expect(text).not.toContain('Hidden Folder Canvas')
    expect(text).not.toContain('workspace/board.canvas')
    expect(cachedRead).toHaveBeenCalledTimes(1)
    expect(cachedRead).toHaveBeenCalledWith(mdFile)
  })

  it('keeps captureCurrentFile unchanged for active files', async () => {
    const rawCanvas = JSON.stringify({
      nodes: [{ id: 'n1', type: 'text', text: 'Active Canvas' }],
      edges: [],
    })
    const app = {
      vault: { cachedRead: jest.fn(async () => rawCanvas) },
      workspace: { getLeavesOfType: () => [] },
    } as unknown as App

    const generator = new PromptGenerator(
      jest.fn(),
      app,
      smartComposerSettingsSchema.parse({}),
    )

    const capture = await generator.captureCurrentFile({
      message: {
        role: 'user',
        id: 'current-canvas-msg',
        content: plainTextToEditorState('Look at current file'),
        promptContent: null,
        mentionables: [
          {
            type: 'current-file',
            file: {
              path: 'boards/active.canvas',
              name: 'active.canvas',
              extension: 'canvas',
            } as TFile,
          },
        ],
      },
      previousMessages: [],
    })

    expect(capture).toEqual({
      path: 'boards/active.canvas',
      content: rawCanvas,
    })
  })

  it('counts Canvas and heading tokens toward the aggregate thresholdTokens budget and triggers RAG when combined context exceeds it', async () => {
    const mdContent = 'markdown '.repeat(60)
    const canvasContent = JSON.stringify({
      nodes: [{ id: 'n1', type: 'text', text: 'canvas '.repeat(60) }],
      edges: [],
    })
    const contents: Record<string, string> = {
      'notes/doc.md': mdContent,
      'boards/plan.canvas': canvasContent,
    }

    const processQuery = jest.fn(async () => [
      {
        id: 1,
        path: 'notes/doc.md',
        mtime: 0,
        content: 'Relevant snippet from doc.',
        model: 'test',
        dimension: 3,
        metadata: { startLine: 1, endLine: 1 },
        similarity: 0.9,
      },
    ])
    const app = {
      vault: {
        cachedRead: jest.fn(async (file: TFile) => contents[file.path] ?? ''),
      },
      workspace: { getLeavesOfType: () => [] },
    } as unknown as App

    const settings = smartComposerSettingsSchema.parse({})
    // Markdown alone (~60 tokens) is under threshold, but Markdown + Canvas (~130 tokens) exceeds it.
    settings.ragOptions.thresholdTokens = 100

    const generator = new PromptGenerator(
      async () => ({ processQuery }) as unknown as never,
      app,
      settings,
    )

    const message: ChatUserMessage = {
      role: 'user',
      id: 'combined-budget-msg',
      content: plainTextToEditorState('Compare both'),
      promptContent: null,
      mentionables: [
        {
          type: 'file',
          file: {
            path: 'notes/doc.md',
            name: 'doc.md',
            extension: 'md',
          } as TFile,
        },
        {
          type: 'file',
          file: {
            path: 'boards/plan.canvas',
            name: 'plan.canvas',
            extension: 'canvas',
          } as TFile,
        },
      ],
    }

    const compiled = await generator.compileUserMessagePrompt({ message })
    const textPart = Array.isArray(compiled.promptContent)
      ? compiled.promptContent.find((part) => part.type === 'text')
      : null
    const text = textPart && textPart.type === 'text' ? textPart.text : ''

    expect(compiled.shouldUseRAG).toBe(true)
    expect(processQuery).toHaveBeenCalledWith(
      expect.objectContaining({
        scope: {
          files: ['notes/doc.md'],
          folders: [],
        },
      }),
    )
    expect(text).toContain('Relevant snippet from doc.')
    expect(text).toContain('boards/plan.canvas')
  })

  it('enforces one aggregate token budget across multiple explicit Canvas and heading mentions without calling RAG on an empty scope', async () => {
    const canvas1 = JSON.stringify({
      nodes: [{ id: 'n1', type: 'text', text: 'alpha '.repeat(80) }],
      edges: [],
    })
    const canvas2 = JSON.stringify({
      nodes: [{ id: 'n2', type: 'text', text: 'beta '.repeat(80) }],
      edges: [],
    })
    const noteContent = [
      '# Intro',
      '## Huge Heading',
      'gamma '.repeat(80),
    ].join('\n')
    const noteFile = {
      path: 'notes/spec.md',
      name: 'spec.md',
      extension: 'md',
    } as TFile

    const contents: Record<string, string> = {
      'boards/one.canvas': canvas1,
      'boards/two.canvas': canvas2,
      'notes/spec.md': noteContent,
    }
    const getRagEngine = jest.fn()
    const app = {
      vault: {
        cachedRead: jest.fn(async (file: TFile) => contents[file.path] ?? ''),
      },
      workspace: { getLeavesOfType: () => [] },
      metadataCache: {
        getFileCache: jest.fn(() => ({
          headings: [
            {
              heading: 'Intro',
              level: 1,
              position: {
                start: { line: 0, col: 0, offset: 0 },
                end: { line: 0, col: 7, offset: 7 },
              },
            },
            {
              heading: 'Huge Heading',
              level: 2,
              position: {
                start: { line: 1, col: 0, offset: 8 },
                end: { line: 1, col: 15, offset: 23 },
              },
            },
          ],
        })),
      },
    } as unknown as App

    const settings = smartComposerSettingsSchema.parse({})
    settings.ragOptions.thresholdTokens = 100

    const generator = new PromptGenerator(getRagEngine, app, settings)

    const message: ChatUserMessage = {
      role: 'user',
      id: 'multi-canvas-heading-budget',
      content: plainTextToEditorState('Summarize'),
      promptContent: null,
      mentionables: [
        {
          type: 'file',
          file: {
            path: 'boards/one.canvas',
            name: 'one.canvas',
            extension: 'canvas',
          } as TFile,
        },
        {
          type: 'file',
          file: {
            path: 'boards/two.canvas',
            name: 'two.canvas',
            extension: 'canvas',
          } as TFile,
        },
        {
          type: 'heading',
          file: noteFile,
          heading: 'Huge Heading',
          level: 2,
          startLine: 2,
        },
      ],
    }

    const compiled = await generator.compileUserMessagePrompt({ message })
    const textPart = Array.isArray(compiled.promptContent)
      ? compiled.promptContent.find((part) => part.type === 'text')
      : null
    const text = textPart && textPart.type === 'text' ? textPart.text : ''

    expect(compiled.shouldUseRAG).toBe(false)
    expect(getRagEngine).not.toHaveBeenCalled()
    expect(text).toContain('boards/one.canvas')
    expect(text).toContain('[Content truncated due to context token budget]')
    // Aggregate budget exhausted before the third entry
    expect(text).not.toContain('notes/spec.md#Huge Heading')
    // Total prompt text (including fences + query) stays strictly bounded near the 100-token budget
    expect(await tokenCount(text)).toBeLessThanOrEqual(130)
  })
})
