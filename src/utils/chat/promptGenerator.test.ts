import {
  App,
  CachedMetadata,
  Notice,
  Platform,
  TFile,
  TFolder,
  loadPdfJs,
  requestUrl,
} from 'obsidian'

import { plainTextToEditorState } from '../../components/chat-view/chat-input/utils/plain-text-to-editor-state'
import { smartComposerSettingsSchema } from '../../settings/schema/setting.types'
import { ChatMessage, ChatUserMessage } from '../../types/chat'
import * as fetchUtils from '../fetch-utils'

import { clearPdfExtractionCache } from './pdf'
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

function createTFile(
  path: string,
  options?: { extension?: string; size?: number; mtime?: number },
): TFile {
  const file = Object.create(TFile.prototype) as TFile
  const name = path.split('/').pop() ?? path
  const extension =
    options?.extension ?? (name.includes('.') ? name.split('.').pop() : '')
  Object.assign(file, {
    path,
    name,
    basename: name.replace(/\.[^.]+$/, ''),
    extension,
    stat: {
      ctime: options?.mtime ?? 1000,
      mtime: options?.mtime ?? 1000,
      size: options?.size ?? 100,
    },
  })
  return file
}

describe('PromptGenerator tag and PDF mentionables', () => {
  const mockLoadPdfJs = loadPdfJs as jest.Mock
  const mockNotice = Notice as jest.Mock

  beforeEach(() => {
    clearPdfExtractionCache()
    mockLoadPdfJs.mockReset()
    mockNotice.mockClear()
  })

  it('resolves tag mentionables across frontmatter and nested subtags without duplicates and runs file-scoped RAG above threshold', async () => {
    const noteA = createTFile('Notes/a.md')
    const noteB = createTFile('Notes/b.md')
    const noteC = createTFile('Notes/c.md')
    const contents: Record<string, string> = {
      'Notes/a.md': 'Alpha note content '.repeat(40),
      'Notes/b.md': 'Beta subtag content '.repeat(40),
      'Notes/c.md': 'Unrelated note',
    }
    const caches = new Map<TFile, CachedMetadata>([
      [noteA, { tags: [{ tag: '#project' }] } as unknown as CachedMetadata],
      [
        noteB,
        {
          frontmatter: { tags: ['PROJECT/alpha'] },
        } as unknown as CachedMetadata,
      ],
      [noteC, { tags: [{ tag: '#other' }] } as unknown as CachedMetadata],
    ])

    const app = {
      vault: {
        getMarkdownFiles: jest.fn(() => [noteA, noteB, noteC]),
        cachedRead: jest.fn(async (file: TFile) => contents[file.path] ?? ''),
      },
      metadataCache: {
        getFileCache: jest.fn((file: TFile) => caches.get(file) ?? null),
      },
      workspace: { getLeavesOfType: () => [] },
    } as unknown as App

    const processQuery = jest.fn().mockResolvedValue([
      {
        path: 'Notes/a.md',
        content: 'Relevant snippet',
        metadata: { startLine: 1, endLine: 2 },
        similarity: 0.95,
      },
    ])
    const settings = smartComposerSettingsSchema.parse({
      ragOptions: { thresholdTokens: 10 },
    })
    const generator = new PromptGenerator(
      async () => ({ processQuery }) as never,
      app,
      settings,
    )

    const message: ChatUserMessage = {
      role: 'user',
      id: 'tag-msg',
      content: plainTextToEditorState('Summarize project status'),
      promptContent: null,
      mentionables: [
        { type: 'file', file: noteA },
        { type: 'tag', tag: '#project' },
      ],
    }

    const compiled = await generator.compileUserMessagePrompt({ message })

    expect(compiled.shouldUseRAG).toBe(true)
    expect(processQuery).toHaveBeenCalledWith(
      expect.objectContaining({
        scope: {
          files: ['Notes/a.md', 'Notes/b.md'],
          folders: [],
        },
      }),
    )
  })

  it('routes PDF mentionables to native file ContentPart for supporting providers and never calls cachedRead', async () => {
    const pdf = createTFile('Papers/paper.pdf', {
      extension: 'pdf',
      size: 1024,
    })
    const folder = Object.assign(Object.create(TFolder.prototype) as TFolder, {
      path: 'Papers',
      name: 'Papers',
      children: [pdf],
    })
    const cachedRead = jest.fn(async () => 'should not be called')
    const readBinary = jest
      .fn()
      .mockResolvedValue(new Uint8Array([37, 80, 68, 70]).buffer)

    const app = {
      vault: {
        cachedRead,
        readBinary,
        getMarkdownFiles: () => [],
      },
      metadataCache: { getFileCache: () => null },
      workspace: { getLeavesOfType: () => [] },
    } as unknown as App

    const settings = smartComposerSettingsSchema.parse({})
    const generator = new PromptGenerator(jest.fn(), app, settings)

    const message: ChatUserMessage = {
      role: 'user',
      id: 'native-pdf-msg',
      content: plainTextToEditorState('Explain figure 1'),
      promptContent: null,
      mentionables: [
        { type: 'pdf', file: pdf },
        { type: 'folder', folder },
      ],
    }

    const compiled = await generator.compileUserMessagePrompt({
      message,
      model: { providerType: 'anthropic', model: 'claude-sonnet-4' },
    })

    expect(cachedRead).not.toHaveBeenCalled()
    expect(readBinary).toHaveBeenCalledWith(pdf)
    expect(Array.isArray(compiled.promptContent)).toBe(true)
    if (Array.isArray(compiled.promptContent)) {
      expect(compiled.promptContent[0]).toEqual({
        type: 'file',
        file: {
          filename: 'paper.pdf',
          mimeType: 'application/pdf',
          data: Buffer.from([37, 80, 68, 70]).toString('base64'),
        },
      })
    }
  })

  it('falls back to local loadPdfJs extraction for non-native providers and shows OCR notice on zero text', async () => {
    const textPdf = createTFile('Papers/text.pdf', {
      extension: 'pdf',
      size: 1024,
      mtime: 100,
    })
    const scannedPdf = createTFile('Papers/scanned.pdf', {
      extension: 'pdf',
      size: 1024,
      mtime: 200,
    })

    let callIndex = 0
    mockLoadPdfJs.mockResolvedValue({
      getDocument: jest.fn(() => {
        const isFirst = callIndex++ === 0
        return {
          promise: Promise.resolve({
            numPages: 1,
            getPage: async () => ({
              getTextContent: async () => ({
                items: isFirst
                  ? [{ str: 'Extracted PDF text', hasEOL: true }]
                  : [],
              }),
            }),
            destroy: jest.fn(),
          }),
        }
      }),
    })

    const cachedRead = jest.fn()
    const app = {
      vault: {
        cachedRead,
        readBinary: jest.fn().mockResolvedValue(new ArrayBuffer(8)),
        getMarkdownFiles: () => [],
      },
      metadataCache: { getFileCache: () => null },
      workspace: { getLeavesOfType: () => [] },
    } as unknown as App

    const generator = new PromptGenerator(
      jest.fn(),
      app,
      smartComposerSettingsSchema.parse({}),
    )

    const compiled = await generator.compileUserMessagePrompt({
      message: {
        role: 'user',
        id: 'ollama-pdf-msg',
        content: plainTextToEditorState('Read these PDFs'),
        promptContent: null,
        mentionables: [
          { type: 'pdf', file: textPdf },
          { type: 'pdf', file: scannedPdf },
        ],
      },
      model: { providerType: 'ollama', model: 'llama3.2' },
    })

    expect(cachedRead).not.toHaveBeenCalled()
    expect(Array.isArray(compiled.promptContent)).toBe(true)
    if (Array.isArray(compiled.promptContent)) {
      expect(compiled.promptContent.some((part) => part.type === 'file')).toBe(
        false,
      )
      const textPart = compiled.promptContent.find((p) => p.type === 'text')
      expect(
        textPart && textPart.type === 'text' ? textPart.text : '',
      ).toContain('--- Page 1 ---\nExtracted PDF text')
    }
    expect(mockNotice).toHaveBeenCalledWith(
      expect.stringContaining('Convert PDF to Markdown (OCR)'),
      expect.any(Number),
    )
  })

  it('shows a size limit notice and avoids sending oversized native PDF payloads', async () => {
    const hugePdf = createTFile('Papers/huge.pdf', {
      extension: 'pdf',
      size: 25 * 1024 * 1024, // 25 MB > Gemini 20 MB limit
      mtime: 300,
    })

    mockLoadPdfJs.mockResolvedValue({
      getDocument: jest.fn(() => ({
        promise: Promise.resolve({
          numPages: 1,
          getPage: async () => ({
            getTextContent: async () => ({
              items: [{ str: 'Fallback text', hasEOL: true }],
            }),
          }),
          destroy: jest.fn(),
        }),
      })),
    })

    const app = {
      vault: {
        cachedRead: jest.fn(),
        readBinary: jest.fn().mockResolvedValue(new ArrayBuffer(8)),
        getMarkdownFiles: () => [],
      },
      metadataCache: { getFileCache: () => null },
      workspace: { getLeavesOfType: () => [] },
    } as unknown as App

    const generator = new PromptGenerator(
      jest.fn(),
      app,
      smartComposerSettingsSchema.parse({}),
    )

    const compiled = await generator.compileUserMessagePrompt({
      message: {
        role: 'user',
        id: 'huge-pdf-msg',
        content: plainTextToEditorState('Summarize huge PDF'),
        promptContent: null,
        mentionables: [{ type: 'pdf', file: hugePdf }],
      },
      model: { providerType: 'gemini', model: 'gemini-2.5-pro' },
    })

    expect(mockNotice).toHaveBeenCalledWith(
      expect.stringContaining('20 MB native PDF limit'),
      expect.any(Number),
    )
    expect(Array.isArray(compiled.promptContent)).toBe(true)
    if (Array.isArray(compiled.promptContent)) {
      expect(compiled.promptContent.some((part) => part.type === 'file')).toBe(
        false,
      )
    }
  })

  it('reevaluates PDF attachments against the active model when switching between native and non-native providers', async () => {
    const pdf = createTFile('Papers/paper.pdf', {
      extension: 'pdf',
      size: 1024,
      mtime: 400,
    })

    mockLoadPdfJs.mockResolvedValue({
      getDocument: jest.fn(() => ({
        promise: Promise.resolve({
          numPages: 1,
          getPage: async () => ({
            getTextContent: async () => ({
              items: [{ str: 'Extracted paper body', hasEOL: true }],
            }),
          }),
          destroy: jest.fn(),
        }),
      })),
    })

    const readBinary = jest
      .fn()
      .mockResolvedValue(new Uint8Array([37, 80, 68, 70]).buffer)
    const app = {
      vault: {
        cachedRead: jest.fn(),
        readBinary,
        getMarkdownFiles: () => [],
      },
      metadataCache: { getFileCache: () => null },
      workspace: { getLeavesOfType: () => [] },
    } as unknown as App

    const generator = new PromptGenerator(
      jest.fn(),
      app,
      smartComposerSettingsSchema.parse({}),
    )

    const baseMessage: ChatUserMessage = {
      role: 'user',
      id: 'switch-pdf-msg',
      content: plainTextToEditorState('Summarize this PDF'),
      promptContent: null,
      mentionables: [{ type: 'pdf', file: pdf }],
    }

    const compiled = await generator.compileUserMessage({
      message: baseMessage,
      previousMessages: [],
    })
    const storedMessage: ChatUserMessage = { ...baseMessage, ...compiled }

    // Stored message should not bake model-specific native PDF payloads
    expect(
      Array.isArray(storedMessage.promptContent) &&
        storedMessage.promptContent.some((part) => part.type === 'file'),
    ).toBe(false)

    // 1. Send with Anthropic (native PDF)
    const anthropicReq = await generator.generateRequestMessages({
      messages: [storedMessage],
      model: { providerType: 'anthropic', model: 'claude-sonnet-4' },
    })
    const anthropicUserMsg = anthropicReq.requestMessages.find(
      (m) => m.role === 'user',
    )
    expect(Array.isArray(anthropicUserMsg?.content)).toBe(true)
    if (Array.isArray(anthropicUserMsg?.content)) {
      expect(
        anthropicUserMsg.content.some((part) => part.type === 'file'),
      ).toBe(true)
      const text = anthropicUserMsg.content
        .filter((part) => part.type === 'text')
        .map((part) => part.text)
        .join('')
      expect(text).not.toContain('Extracted paper body')
    }

    // 2. Switch to Ollama (non-native) and send follow-up / retry
    const ollamaReq = await generator.generateRequestMessages({
      messages: [storedMessage],
      model: { providerType: 'ollama', model: 'llama3.2' },
    })
    const ollamaUserMsg = ollamaReq.requestMessages.find(
      (m) => m.role === 'user',
    )
    expect(Array.isArray(ollamaUserMsg?.content)).toBe(true)
    if (Array.isArray(ollamaUserMsg?.content)) {
      expect(ollamaUserMsg.content.some((part) => part.type === 'file')).toBe(
        false,
      )
      const text = ollamaUserMsg.content
        .filter((part) => part.type === 'text')
        .map((part) => part.text)
        .join('')
      expect(text).toContain('--- Page 1 ---\nExtracted paper body')
    }

    // 3. Switch back to Anthropic (native PDF) — no stale fallback text
    const anthropicAgainReq = await generator.generateRequestMessages({
      messages: [storedMessage],
      model: { providerType: 'anthropic', model: 'claude-sonnet-4' },
    })
    const anthropicAgainUserMsg = anthropicAgainReq.requestMessages.find(
      (m) => m.role === 'user',
    )
    expect(Array.isArray(anthropicAgainUserMsg?.content)).toBe(true)
    if (Array.isArray(anthropicAgainUserMsg?.content)) {
      expect(
        anthropicAgainUserMsg.content.some((part) => part.type === 'file'),
      ).toBe(true)
      const text = anthropicAgainUserMsg.content
        .filter((part) => part.type === 'text')
        .map((part) => part.text)
        .join('')
      expect(text).not.toContain('Extracted paper body')
    }
  })

  it('reevaluates pre-compiled PDF promptContent when switching models, including provider size limits and notice deduplication', async () => {
    const largePdf = createTFile('Papers/large.pdf', {
      extension: 'pdf',
      size: 25 * 1024 * 1024, // 25 MB: native on Anthropic (32 MB), fallback on Gemini (20 MB)
      mtime: 500,
    })

    mockLoadPdfJs.mockResolvedValue({
      getDocument: jest.fn(() => ({
        promise: Promise.resolve({
          numPages: 1,
          getPage: async () => ({
            getTextContent: async () => ({
              items: [{ str: 'Large PDF fallback text', hasEOL: true }],
            }),
          }),
          destroy: jest.fn(),
        }),
      })),
    })

    const app = {
      vault: {
        cachedRead: jest.fn(),
        readBinary: jest
          .fn()
          .mockResolvedValue(new Uint8Array([37, 80, 68, 70]).buffer),
        getMarkdownFiles: () => [],
      },
      metadataCache: { getFileCache: () => null },
      workspace: { getLeavesOfType: () => [] },
    } as unknown as App

    const generator = new PromptGenerator(
      jest.fn(),
      app,
      smartComposerSettingsSchema.parse({}),
    )

    const baseMessage: ChatUserMessage = {
      role: 'user',
      id: 'precompiled-switch-msg',
      content: plainTextToEditorState('Analyze large PDF'),
      promptContent: null,
      mentionables: [{ type: 'pdf', file: largePdf }],
    }

    // Pre-compiled under Anthropic (32 MB native)
    const compiledForAnthropic = await generator.compileUserMessagePrompt({
      message: baseMessage,
      model: { providerType: 'anthropic', model: 'claude-sonnet-4' },
    })
    const anthropicMessage: ChatUserMessage = {
      ...baseMessage,
      promptContent: compiledForAnthropic.promptContent,
    }

    // Switch to Gemini (20 MB limit) -> must strip native file part and fall back to text
    const geminiReq1 = await generator.generateRequestMessages({
      messages: [anthropicMessage],
      model: { providerType: 'gemini', model: 'gemini-2.5-pro' },
    })
    const geminiUserMsg = geminiReq1.requestMessages.find(
      (m) => m.role === 'user',
    )
    expect(Array.isArray(geminiUserMsg?.content)).toBe(true)
    if (Array.isArray(geminiUserMsg?.content)) {
      expect(geminiUserMsg.content.some((part) => part.type === 'file')).toBe(
        false,
      )
      const text = geminiUserMsg.content
        .filter((part) => part.type === 'text')
        .map((part) => part.text)
        .join('')
      expect(text).toContain('Large PDF fallback text')
    }
    expect(mockNotice).toHaveBeenCalledTimes(1)

    // Repeat request on Gemini (e.g. tool-call iteration) -> should not duplicate notice
    await generator.generateRequestMessages({
      messages: [anthropicMessage],
      model: { providerType: 'gemini', model: 'gemini-2.5-pro' },
    })
    expect(mockNotice).toHaveBeenCalledTimes(1)

    // Pre-compiled under Ollama (fallback text) -> switch to Anthropic -> native file part, no duplicate fallback text
    const compiledForOllama = await generator.compileUserMessagePrompt({
      message: baseMessage,
      model: { providerType: 'ollama', model: 'llama3.2' },
    })
    const ollamaMessage: ChatUserMessage = {
      ...baseMessage,
      promptContent: compiledForOllama.promptContent,
    }

    const anthropicReq = await generator.generateRequestMessages({
      messages: [ollamaMessage],
      model: { providerType: 'anthropic', model: 'claude-sonnet-4' },
    })
    const anthropicUserMsg = anthropicReq.requestMessages.find(
      (m) => m.role === 'user',
    )
    expect(Array.isArray(anthropicUserMsg?.content)).toBe(true)
    if (Array.isArray(anthropicUserMsg?.content)) {
      expect(
        anthropicUserMsg.content.some((part) => part.type === 'file'),
      ).toBe(true)
      const text = anthropicUserMsg.content
        .filter((part) => part.type === 'text')
        .map((part) => part.text)
        .join('')
      expect(text).not.toContain('Large PDF fallback text')
      expect(text).toContain('Analyze large PDF')
    }
  })

  it('strips incompatible PDF FileContentParts when the original PDF mentionable is missing', async () => {
    const app = {
      vault: {
        cachedRead: jest.fn(),
        readBinary: jest.fn(),
        getMarkdownFiles: () => [],
      },
      metadataCache: { getFileCache: () => null },
      workspace: { getLeavesOfType: () => [] },
    } as unknown as App

    const generator = new PromptGenerator(
      jest.fn(),
      app,
      smartComposerSettingsSchema.parse({}),
    )

    const messageWithOrphanPdfPart: ChatUserMessage = {
      role: 'user',
      id: 'orphan-pdf-part',
      content: plainTextToEditorState('Follow up'),
      promptContent: [
        {
          type: 'file',
          file: {
            filename: 'deleted.pdf',
            mimeType: 'application/pdf',
            data: Buffer.from('%PDF-1.4').toString('base64'),
          },
        },
        { type: 'text', text: '\n\nFollow up\n\n' },
      ],
      mentionables: [],
    }

    const ollamaReq = await generator.generateRequestMessages({
      messages: [messageWithOrphanPdfPart],
      model: { providerType: 'ollama', model: 'llama3.2' },
    })
    const ollamaUserMsg = ollamaReq.requestMessages.find(
      (m) => m.role === 'user',
    )
    expect(Array.isArray(ollamaUserMsg?.content)).toBe(true)
    if (Array.isArray(ollamaUserMsg?.content)) {
      expect(ollamaUserMsg.content.some((part) => part.type === 'file')).toBe(
        false,
      )
    }

    const anthropicReq = await generator.generateRequestMessages({
      messages: [messageWithOrphanPdfPart],
      model: { providerType: 'anthropic', model: 'claude-sonnet-4' },
    })
    const anthropicUserMsg = anthropicReq.requestMessages.find(
      (m) => m.role === 'user',
    )
    expect(Array.isArray(anthropicUserMsg?.content)).toBe(true)
    if (Array.isArray(anthropicUserMsg?.content)) {
      expect(
        anthropicUserMsg.content.some((part) => part.type === 'file'),
      ).toBe(true)
    }
  })
})
