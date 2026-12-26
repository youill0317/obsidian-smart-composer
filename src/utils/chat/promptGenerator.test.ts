import { App, Notice, Platform, TFile, TFolder, requestUrl } from 'obsidian'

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

describe('PromptGenerator vault exclusions', () => {
  const noticeMock = Notice as unknown as jest.Mock

  beforeEach(() => {
    noticeMock.mockClear()
  })

  it('omits excluded files inside a mentioned @folder and shows a Notice with the skipped count', async () => {
    const publicFile = Object.assign(new TFile(), { path: 'Work/public.md' })
    const secretFile = Object.assign(new TFile(), {
      path: 'Work/Confidential/secret.md',
    })
    const hiddenFile = Object.assign(new TFile(), {
      path: 'Work/.hidden/note.md',
    })
    const confidentialFolder = Object.assign(new TFolder(), {
      path: 'Work/Confidential',
      children: [secretFile],
    })
    const hiddenFolder = Object.assign(new TFolder(), {
      path: 'Work/.hidden',
      children: [hiddenFile],
    })
    const workFolder = Object.assign(new TFolder(), {
      path: 'Work',
      children: [publicFile, confidentialFolder, hiddenFolder],
    })

    const contents: Record<string, string> = {
      'Work/public.md': 'Public project overview',
      'Work/Confidential/secret.md': 'TOP SECRET PAYLOAD',
      'Work/.hidden/note.md': 'HIDDEN PAYLOAD',
    }
    const cachedRead = jest.fn(async (file: TFile) => contents[file.path] ?? '')
    const app = {
      vault: { cachedRead },
      workspace: { getLeavesOfType: () => [] },
    } as unknown as App

    const settings = smartComposerSettingsSchema.parse({
      ragOptions: {
        excludePatterns: ['Work/Confidential/**'],
        excludeHiddenFiles: true,
      },
    })
    const generator = new PromptGenerator(jest.fn(), app, settings)

    const message: ChatUserMessage = {
      role: 'user',
      id: 'folder-mention-msg',
      content: plainTextToEditorState('Summarize @Work'),
      promptContent: null,
      mentionables: [{ type: 'folder', folder: workFolder }],
    }

    const compiled = await generator.compileUserMessage({
      message,
      previousMessages: [],
    })

    const promptText = JSON.stringify(compiled.promptContent)
    expect(promptText).toContain('Public project overview')
    expect(promptText).not.toContain('TOP SECRET PAYLOAD')
    expect(promptText).not.toContain('HIDDEN PAYLOAD')
    expect(cachedRead).toHaveBeenCalledTimes(1)
    expect(cachedRead).toHaveBeenCalledWith(publicFile)
    expect(noticeMock).toHaveBeenCalledWith(
      'Skipped 2 excluded files from mentioned folder.',
    )
  })

  it('returns undefined from captureCurrentFile when the active file is excluded', async () => {
    const cachedRead = jest.fn(async () => 'Private journal entry')
    const app = {
      vault: { cachedRead },
      workspace: { getLeavesOfType: () => [] },
    } as unknown as App

    const settings = smartComposerSettingsSchema.parse({
      ragOptions: {
        excludePatterns: ['Private/Journal/**'],
        excludeHiddenFiles: true,
      },
    })
    const generator = new PromptGenerator(jest.fn(), app, settings)

    const excludedMessage: ChatUserMessage = {
      role: 'user',
      id: 'active-excluded-msg',
      content: plainTextToEditorState('What am I looking at?'),
      promptContent: null,
      mentionables: [
        {
          type: 'current-file',
          file: Object.assign(new TFile(), {
            path: 'Private/Journal/2026-01-01.md',
          }),
        },
      ],
    }

    const captured = await generator.captureCurrentFile({
      message: excludedMessage,
      previousMessages: [],
    })

    expect(captured).toBeUndefined()
    expect(cachedRead).not.toHaveBeenCalled()
  })

  it('handles explicit single-file @file mentions safely even if the file is later excluded', async () => {
    const mentionedFile = Object.assign(new TFile(), {
      path: 'Private/legacy.md',
    })
    const app = {
      vault: { cachedRead: jest.fn(async () => 'Legacy note content') },
      workspace: { getLeavesOfType: () => [] },
    } as unknown as App

    const settings = smartComposerSettingsSchema.parse({
      ragOptions: {
        excludePatterns: ['Private/**'],
      },
    })
    const generator = new PromptGenerator(jest.fn(), app, settings)

    const message: ChatUserMessage = {
      role: 'user',
      id: 'historical-file-msg',
      content: plainTextToEditorState('Review legacy note'),
      promptContent: null,
      mentionables: [{ type: 'file', file: mentionedFile }],
    }

    const compiled = await generator.compileUserMessage({
      message,
      previousMessages: [],
    })

    expect(JSON.stringify(compiled.promptContent)).toContain(
      'Review legacy note',
    )
  })

  it('respects live Obsidian userIgnoreFilters updates in captureCurrentFile without settings changes', async () => {
    const ignoreFilters: string[] = []
    const cachedRead = jest.fn(async () => 'Sensitive journal entry')
    const app = {
      vault: {
        cachedRead,
        getConfig: jest.fn((key: string) =>
          key === 'userIgnoreFilters' ? ignoreFilters : undefined,
        ),
      },
      workspace: { getLeavesOfType: () => [] },
    } as unknown as App

    const settings = smartComposerSettingsSchema.parse({
      ragOptions: {
        excludePatterns: [],
        excludeHiddenFiles: true,
        respectObsidianIgnoreFilters: true,
      },
    })
    const generator = new PromptGenerator(jest.fn(), app, settings)

    const activeMessage: ChatUserMessage = {
      role: 'user',
      id: 'live-obsidian-ignore-msg',
      content: plainTextToEditorState('What am I looking at?'),
      promptContent: null,
      mentionables: [
        {
          type: 'current-file',
          file: Object.assign(new TFile(), {
            path: 'Personal/secret.md',
          }),
        },
      ],
    }

    // Initially not excluded -> captured normally (warms the matcher cache).
    const firstCapture = await generator.captureCurrentFile({
      message: activeMessage,
      previousMessages: [],
    })
    expect(firstCapture).toEqual({
      path: 'Personal/secret.md',
      content: 'Sensitive journal entry',
    })
    expect(cachedRead).toHaveBeenCalledTimes(1)

    // User adds Personal/ to Obsidian's Excluded files without changing Smart Composer settings.
    ignoreFilters.push('Personal/')

    const secondCapture = await generator.captureCurrentFile({
      message: activeMessage,
      previousMessages: [],
    })
    expect(secondCapture).toBeUndefined()
    expect(cachedRead).toHaveBeenCalledTimes(1)
  })
})
