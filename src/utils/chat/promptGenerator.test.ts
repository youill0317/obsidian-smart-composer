import { App, Platform, TFile, requestUrl } from 'obsidian'

import { plainTextToEditorState } from '../../components/chat-view/chat-input/utils/plain-text-to-editor-state'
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
