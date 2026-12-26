import { App, Platform, TFile, TFolder, requestUrl } from 'obsidian'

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

  it('returns a clear desktop-only fallback message for mentioned URLs on mobile without fetching', async () => {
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
    expect(promptText).toContain('only supported on desktop')
    expect(requestPublicUrlSpy).not.toHaveBeenCalled()
    expect(youtubeSpy).not.toHaveBeenCalled()
    expect(requestUrlMock).not.toHaveBeenCalled()
  })
})

describe('PromptGenerator binary file filtering', () => {
  function createMockFile(path: string): TFile {
    const file = Object.create(TFile.prototype) as TFile
    const name = path.split('/').pop() ?? path
    Object.assign(file, {
      path,
      name,
      basename: name.replace(/\.[^.]+$/, ''),
      extension: name.includes('.') ? (name.split('.').pop() ?? '') : '',
    })
    return file
  }

  function createMockFolder(
    path: string,
    children: (TFile | TFolder)[],
  ): TFolder {
    const folder = Object.create(TFolder.prototype) as TFolder
    const name = path.split('/').pop() ?? path
    Object.assign(folder, {
      path,
      name,
      children,
    })
    return folder
  }

  it('reads only markdown files from mentioned files and folders', async () => {
    const mdFile = createMockFile('Notes/Plan.md')
    const legacyPdf = createMockFile('Docs/Report.pdf')
    const folderNote = createMockFile('Project/Spec.md')
    const folderImage = createMockFile('Project/Diagram.png')
    const folderAudio = createMockFile('Project/Memo.mp3')
    const folder = createMockFolder('Project', [
      folderNote,
      folderImage,
      folderAudio,
    ])

    const cachedRead = jest.fn(async (file: TFile) => `content of ${file.path}`)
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
      id: 'binary-filter-msg',
      content: plainTextToEditorState('Summarize these notes'),
      promptContent: null,
      mentionables: [
        { type: 'file', file: mdFile },
        { type: 'file', file: legacyPdf },
        { type: 'folder', folder },
      ],
    }

    const compiled = await generator.compileUserMessagePrompt({ message })
    const promptText = JSON.stringify(compiled.promptContent)

    expect(cachedRead).toHaveBeenCalledTimes(2)
    expect(cachedRead).toHaveBeenCalledWith(mdFile)
    expect(cachedRead).toHaveBeenCalledWith(folderNote)
    expect(promptText).toContain('content of Notes/Plan.md')
    expect(promptText).toContain('content of Project/Spec.md')
    expect(promptText).not.toContain('Docs/Report.pdf')
    expect(promptText).not.toContain('Project/Diagram.png')
    expect(promptText).not.toContain('Project/Memo.mp3')
  })
})
