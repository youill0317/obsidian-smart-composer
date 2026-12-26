import { App, Platform, TFile, requestUrl } from 'obsidian'

import { plainTextToEditorState } from '../../components/chat-view/chat-input/utils/plain-text-to-editor-state'
import { smartComposerSettingsSchema } from '../../settings/schema/setting.types'
import { ChatMessage, ChatUserMessage } from '../../types/chat'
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

describe('PromptGenerator per-chat system prompt and AGENTS.md resolution', () => {
  const createVaultApp = (files: Record<string, string>) => {
    const fileMap = new Map(
      Object.entries(files).map(([filePath, content]) => [
        filePath,
        { file: { path: filePath } as TFile, content },
      ]),
    )
    return {
      vault: {
        getFileByPath: (filePath: string) =>
          fileMap.get(filePath)?.file ?? null,
        cachedRead: async (file: TFile) =>
          fileMap.get(file.path)?.content ?? '',
      },
      workspace: {
        getLeavesOfType: () => [],
      },
    } as unknown as App
  }

  const createUserMessage = (id: string, text: string): ChatUserMessage => ({
    role: 'user',
    id,
    content: plainTextToEditorState(text),
    promptContent: text,
    mentionables: [],
  })

  const model = { providerType: 'openai-compatible' as const, model: 'local' }

  it('includes vault-root AGENTS.md and global systemPrompt in default mode when enabled', async () => {
    const app = createVaultApp({
      'AGENTS.md': 'Always cite vault notes.',
    })
    const settings = smartComposerSettingsSchema.parse({
      systemPrompt: 'Prefer formal tone.',
      chatOptions: { useVaultAgentsFile: true },
    })
    const generator = new PromptGenerator(jest.fn(), app, settings)

    const { requestMessages } = await generator.generateRequestMessages({
      messages: [createUserMessage('u1', 'Hello')],
      model,
    })

    expect(requestMessages[0].role).toBe('system')
    expect(requestMessages[0].content).toContain('<smtcmp_block')
    expect(requestMessages[1].role).toBe('user')
    expect(requestMessages[1].content).toContain('<custom_instructions>')
    expect(requestMessages[1].content).toContain(
      'Always cite vault notes.\n\nPrefer formal tone.',
    )
  })

  it('excludes vault-root AGENTS.md by default until explicitly enabled', async () => {
    const app = createVaultApp({
      'AGENTS.md': 'Always cite vault notes.',
    })
    const settings = smartComposerSettingsSchema.parse({
      systemPrompt: 'Prefer formal tone.',
    })
    const generator = new PromptGenerator(jest.fn(), app, settings)

    const { requestMessages } = await generator.generateRequestMessages({
      messages: [createUserMessage('u1', 'Hello')],
      model,
    })

    expect(requestMessages[1].content).not.toContain('Always cite vault notes.')
    expect(requestMessages[1].content).toContain('Prefer formal tone.')
  })

  it('overrides AGENTS.md and global systemPrompt when a Markdown preset is active', async () => {
    const app = createVaultApp({
      'AGENTS.md': 'Vault instructions',
      'Prompts/Researcher.md': 'Act as an academic researcher.',
    })
    const settings = smartComposerSettingsSchema.parse({
      systemPrompt: 'Global instructions',
      chatOptions: {
        useVaultAgentsFile: true,
        systemPromptsFolder: 'Prompts',
      },
    })
    const generator = new PromptGenerator(jest.fn(), app, settings)

    const { requestMessages } = await generator.generateRequestMessages({
      messages: [createUserMessage('u1', 'Hello')],
      model,
      systemPromptConfig: {
        mode: 'preset',
        presetPath: 'Prompts/Researcher.md',
      },
    })

    const customMsg = requestMessages[1]
    expect(customMsg.content).toContain('Act as an academic researcher.')
    expect(customMsg.content).not.toContain('Vault instructions')
    expect(customMsg.content).not.toContain('Global instructions')
  })

  it('falls back cleanly to default instructions when a referenced preset file is deleted', async () => {
    const app = createVaultApp({
      'AGENTS.md': 'Vault fallback instructions',
    })
    const settings = smartComposerSettingsSchema.parse({
      systemPrompt: 'Global fallback instructions',
      chatOptions: { useVaultAgentsFile: true },
    })
    const generator = new PromptGenerator(jest.fn(), app, settings)

    const { requestMessages } = await generator.generateRequestMessages({
      messages: [createUserMessage('u1', 'Hello')],
      model,
      systemPromptConfig: {
        mode: 'preset',
        presetPath: 'Prompts/DeletedPreset.md',
      },
    })

    expect(requestMessages[1].content).toContain('Vault fallback instructions')
    expect(requestMessages[1].content).toContain('Global fallback instructions')
  })

  it('supports inline custom prompt and off mode', async () => {
    const app = createVaultApp({
      'AGENTS.md': 'Vault instructions',
    })
    const settings = smartComposerSettingsSchema.parse({
      systemPrompt: 'Global instructions',
      chatOptions: { useVaultAgentsFile: true },
    })
    const generator = new PromptGenerator(jest.fn(), app, settings)

    const customResult = await generator.generateRequestMessages({
      messages: [createUserMessage('u1', 'Hello')],
      model,
      systemPromptConfig: {
        mode: 'custom',
        customPrompt: 'Only answer in haiku.',
      },
    })
    expect(customResult.requestMessages[1].content).toContain(
      'Only answer in haiku.',
    )
    expect(customResult.requestMessages[1].content).not.toContain(
      'Vault instructions',
    )

    const offResult = await generator.generateRequestMessages({
      messages: [createUserMessage('u1', 'Hello')],
      model,
      systemPromptConfig: {
        mode: 'off',
      },
    })
    expect(offResult.requestMessages).toHaveLength(2)
    expect(offResult.requestMessages[0].role).toBe('system')
    expect(offResult.requestMessages[1].content).toBe('Hello')
  })

  it('omits built-in conciseness and <smtcmp_block> rules when disableBuiltInPrompt is true', async () => {
    const app = createVaultApp({})
    const settings = smartComposerSettingsSchema.parse({
      systemPrompt: 'Write detailed essays.',
    })
    const generator = new PromptGenerator(jest.fn(), app, settings)

    const { requestMessages } = await generator.generateRequestMessages({
      messages: [createUserMessage('u1', 'Draft an outline')],
      model,
      systemPromptConfig: {
        mode: 'default',
        disableBuiltInPrompt: true,
      },
    })

    expect(requestMessages.some((m) => m.role === 'system')).toBe(false)
    expect(JSON.stringify(requestMessages)).not.toContain('<smtcmp_block')
    expect(JSON.stringify(requestMessages)).not.toContain('concise as possible')
    expect(requestMessages[0].content).toContain('Write detailed essays.')
  })

  it('keeps compiled prefix deterministic across turns for prompt caching', async () => {
    const app = createVaultApp({
      'AGENTS.md': 'Deterministic vault instructions.',
    })
    const settings = smartComposerSettingsSchema.parse({
      systemPrompt: 'Deterministic global instructions.',
      chatOptions: { useVaultAgentsFile: true },
    })
    const generator = new PromptGenerator(jest.fn(), app, settings)

    const turn1Messages: ChatMessage[] = [createUserMessage('u1', 'First')]
    const first = (
      await generator.generateRequestMessages({
        messages: turn1Messages,
        model,
      })
    ).requestMessages

    const turn2Messages: ChatMessage[] = [
      ...turn1Messages,
      { role: 'assistant', id: 'a1', content: 'Reply' },
      createUserMessage('u2', 'Second'),
    ]
    const second = (
      await generator.generateRequestMessages({
        messages: turn2Messages,
        model,
      })
    ).requestMessages

    expect(second.slice(0, first.length)).toEqual(first)
  })
})
