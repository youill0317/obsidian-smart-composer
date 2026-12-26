import {
  App,
  MarkdownView,
  Platform,
  TFile,
  TFolder,
  requestUrl,
} from 'obsidian'

import { plainTextToEditorState } from '../../components/chat-view/chat-input/utils/plain-text-to-editor-state'
import { QueryProgressState } from '../../components/chat-view/QueryProgress'
import { smartComposerSettingsSchema } from '../../settings/schema/setting.types'
import { ChatMessage, ChatUserMessage } from '../../types/chat'
import * as fetchUtils from '../fetch-utils'
import * as obsidianUtils from '../obsidian'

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

describe('PromptGenerator Vault Search short-circuit and streaming reads', () => {
  function createMockFile(path: string, size = 0): TFile {
    return Object.assign(Object.create(TFile.prototype), {
      path,
      stat: { ctime: 0, mtime: 0, size },
    }) as TFile
  }

  function createMockFolder(
    path: string,
    children: (TFile | TFolder)[],
  ): TFolder {
    return Object.assign(Object.create(TFolder.prototype), {
      path,
      children,
    }) as TFolder
  }

  function createMockMarkdownView(file: TFile, content: string): MarkdownView {
    return Object.assign(Object.create(MarkdownView.prototype), {
      file,
      getViewData: jest.fn(() => content),
    }) as MarkdownView
  }

  afterEach(() => {
    jest.restoreAllMocks()
  })

  it.each([
    {
      label: 'useVaultSearch is true',
      useVaultSearch: true,
      attachVaultMention: false,
    },
    {
      label: 'MentionableVault is attached',
      useVaultSearch: false,
      attachVaultMention: true,
    },
  ])(
    'skips getNestedFiles, cachedRead, leaf scans, and reading-mentionables when $label',
    async ({ useVaultSearch, attachVaultMention }) => {
      const files = Array.from({ length: 50 }, (_, i) =>
        createMockFile(`large-folder/note-${i}.md`, 200),
      )
      const folder = createMockFolder('large-folder', files)
      const getNestedFilesSpy = jest.spyOn(obsidianUtils, 'getNestedFiles')
      const cachedRead = jest.fn(async () => 'should not be read')
      const getLeavesOfType = jest.fn(() => [])
      const processQuery = jest.fn().mockResolvedValue([
        {
          id: 1,
          path: 'large-folder/note-0.md',
          mtime: 0,
          content: 'matched snippet',
          model: 'test-model',
          dimension: 3,
          metadata: { startLine: 1, endLine: 1, fileName: 'note-0.md' },
          similarity: 0.95,
        },
      ])

      const app = {
        vault: { cachedRead },
        workspace: { getLeavesOfType },
      } as unknown as App
      const generator = new PromptGenerator(
        async () => ({ processQuery }) as never,
        app,
        smartComposerSettingsSchema.parse({}),
      )

      const progressStates: QueryProgressState[] = []
      const message: ChatUserMessage = {
        role: 'user',
        id: 'vault-search-msg',
        content: plainTextToEditorState('Find relevant notes'),
        promptContent: null,
        mentionables: [
          { type: 'folder', folder },
          ...(attachVaultMention ? [{ type: 'vault' as const }] : []),
        ],
      }

      const result = await generator.compileUserMessagePrompt({
        message,
        useVaultSearch,
        onQueryProgressChange: (state) => progressStates.push(state),
      })

      expect(result.shouldUseRAG).toBe(true)
      expect(getNestedFilesSpy).not.toHaveBeenCalled()
      expect(cachedRead).not.toHaveBeenCalled()
      expect(getLeavesOfType).not.toHaveBeenCalled()
      expect(progressStates).not.toContainEqual({
        type: 'reading-mentionables',
      })
      expect(progressStates).toContainEqual({ type: 'idle' })
      expect(processQuery).toHaveBeenCalledTimes(1)
      expect(processQuery).toHaveBeenCalledWith({
        query: 'Find relevant notes',
        onQueryProgressChange: expect.any(Function),
      })
    },
  )

  it('stops reading trailing files once accumulated tokens cross thresholdTokens', async () => {
    const noteBody = 'alpha beta gamma delta epsilon '.repeat(40) // ~200+ tokens, ~1240 bytes
    const files = Array.from({ length: 200 }, (_, i) =>
      createMockFile(
        `bulk/note-${String(i).padStart(3, '0')}.md`,
        noteBody.length,
      ),
    )
    const folder = createMockFolder('bulk', files)
    const readPaths: string[] = []
    const cachedRead = jest.fn(async (file: TFile) => {
      readPaths.push(file.path)
      return noteBody
    })
    const getLeavesOfType = jest.fn(() => [])
    const processQuery = jest.fn().mockResolvedValue([])

    const app = {
      vault: { cachedRead },
      workspace: { getLeavesOfType },
    } as unknown as App
    const generator = new PromptGenerator(
      async () => ({ processQuery }) as never,
      app,
      smartComposerSettingsSchema.parse({
        ragOptions: { thresholdTokens: 4000 },
      }),
    )

    const message: ChatUserMessage = {
      role: 'user',
      id: 'streaming-stop-msg',
      content: plainTextToEditorState('Analyze this folder'),
      promptContent: null,
      mentionables: [{ type: 'folder', folder }],
    }

    const result = await generator.compileUserMessagePrompt({
      message,
      useVaultSearch: false,
    })

    expect(result.shouldUseRAG).toBe(true)
    expect(getLeavesOfType).toHaveBeenCalledTimes(1)
    expect(readPaths.length).toBeGreaterThan(0)
    expect(readPaths.length).toBeLessThanOrEqual(32)
    expect(readPaths).not.toContain('bulk/note-199.md')
    expect(processQuery).toHaveBeenCalledWith({
      query: 'Analyze this folder',
      scope: {
        files: [],
        folders: ['bulk'],
      },
      onQueryProgressChange: undefined,
    })
  })

  it('reads actual content instead of switching to RAG when file.stat.size is stale', async () => {
    // Stale stat.size from sync or external editing might look huge on disk,
    // but the actual content returned by cachedRead fits under thresholdTokens.
    const staleFile = createMockFile('synced/shrunk-note.md', 2_000_000)
    const cachedRead = jest.fn(async () => 'short synced content')
    const getLeavesOfType = jest.fn(() => [])
    const processQuery = jest.fn()

    const app = {
      vault: { cachedRead },
      workspace: { getLeavesOfType },
    } as unknown as App
    const generator = new PromptGenerator(
      async () => ({ processQuery }) as never,
      app,
      smartComposerSettingsSchema.parse({
        ragOptions: { thresholdTokens: 8192 },
      }),
    )

    const result = await generator.compileUserMessagePrompt({
      message: {
        role: 'user',
        id: 'stale-stat-size-msg',
        content: plainTextToEditorState('Review synced note'),
        promptContent: null,
        mentionables: [{ type: 'file', file: staleFile }],
      },
      useVaultSearch: false,
    })

    expect(result.shouldUseRAG).toBe(false)
    expect(processQuery).not.toHaveBeenCalled()
    expect(getLeavesOfType).toHaveBeenCalledTimes(1)
    expect(cachedRead).toHaveBeenCalledTimes(1)
    expect(cachedRead).toHaveBeenCalledWith(staleFile)
    expect(result.promptContent).toEqual([
      {
        type: 'text',
        text: '```synced/shrunk-note.md\nshort synced content\n```\n\n\nReview synced note\n\n',
      },
    ])
  })

  it('ignores stat.size for files open in a markdown leaf so unsaved edits are never misclassified', async () => {
    // Disk stat.size alone would imply floor(2_000_000 / 128) = 15,625 > 8,192,
    // but the unsaved editor buffer is tiny.
    const openFile = createMockFile('notes/draft.md', 2_000_000)
    const openView = createMockMarkdownView(openFile, 'short unsaved draft')
    const cachedRead = jest.fn(async () => 'stale huge disk content')
    const getLeavesOfType = jest.fn(() => [{ view: openView }])
    const processQuery = jest.fn()

    const app = {
      vault: { cachedRead },
      workspace: { getLeavesOfType },
    } as unknown as App
    const generator = new PromptGenerator(
      async () => ({ processQuery }) as never,
      app,
      smartComposerSettingsSchema.parse({
        ragOptions: { thresholdTokens: 8192 },
      }),
    )

    const result = await generator.compileUserMessagePrompt({
      message: {
        role: 'user',
        id: 'open-leaf-stat-ignore-msg',
        content: plainTextToEditorState('Review draft'),
        promptContent: null,
        mentionables: [{ type: 'file', file: openFile }],
      },
      useVaultSearch: false,
    })

    expect(result.shouldUseRAG).toBe(false)
    expect(processQuery).not.toHaveBeenCalled()
    expect(cachedRead).not.toHaveBeenCalled()
    expect(getLeavesOfType).toHaveBeenCalledTimes(1)
    expect(result.promptContent).toEqual([
      {
        type: 'text',
        text: '```notes/draft.md\nshort unsaved draft\n```\n\n\nReview draft\n\n',
      },
    ])
  })

  it('scans open markdown leaves once per batch and preserves exact ordered filePrompt for under-threshold mentions', async () => {
    const directFile = createMockFile('direct.md', 20)
    const nestedFile1 = createMockFile('folder/first.md', 20)
    const nestedFile2 = createMockFile('folder/sub/second.md', 20)
    const subFolder = createMockFolder('folder/sub', [nestedFile2])
    const rootFolder = createMockFolder('folder', [nestedFile1, subFolder])

    const openView = createMockMarkdownView(
      nestedFile1,
      'unsaved nested content',
    )
    const getLeavesOfType = jest.fn(() => [{ view: openView }])
    const cachedRead = jest.fn(async (file: TFile) => {
      if (file.path === 'direct.md') return 'direct content'
      if (file.path === 'folder/sub/second.md') return 'second content'
      return 'stale disk content'
    })

    const app = {
      vault: { cachedRead },
      workspace: { getLeavesOfType },
    } as unknown as App
    const generator = new PromptGenerator(
      jest.fn(),
      app,
      smartComposerSettingsSchema.parse({
        ragOptions: { thresholdTokens: 8192 },
      }),
    )

    const result = await generator.compileUserMessagePrompt({
      message: {
        role: 'user',
        id: 'under-threshold-order-msg',
        content: plainTextToEditorState('Compare these notes'),
        promptContent: null,
        mentionables: [
          { type: 'folder', folder: rootFolder },
          { type: 'file', file: directFile },
        ],
      },
      useVaultSearch: false,
    })

    expect(result.shouldUseRAG).toBe(false)
    expect(getLeavesOfType).toHaveBeenCalledTimes(1)
    expect(cachedRead).toHaveBeenCalledTimes(2)
    expect(result.promptContent).toEqual([
      {
        type: 'text',
        text: [
          '```direct.md\ndirect content\n```\n',
          '```folder/first.md\nunsaved nested content\n```\n',
          '```folder/sub/second.md\nsecond content\n```\n',
          '\n\nCompare these notes\n\n',
        ].join(''),
      },
    ])
  })
})
