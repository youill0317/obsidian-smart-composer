import { APIUserAbortError as AnthropicAPIUserAbortError } from '@anthropic-ai/sdk'
import { App, TFile, TFolder } from 'obsidian'
import { APIUserAbortError as OpenAIAPIUserAbortError } from 'openai'

import { BaseLLMProvider } from '../../core/llm/base'
import { ChatModel } from '../../types/chat-model.types'
import { LLMProvider } from '../../types/provider.types'

import {
  applyChangesToFile,
  detectApplyTruncation,
  extractApplyResponseContent,
  isAbortError,
  isSupportedApplyTargetFile,
  resolveApplyTargetFile,
} from './apply'

function makeTFile(path: string, mtime = 1000): TFile {
  const file = Object.create(TFile.prototype) as TFile
  const name = path.split('/').pop() ?? path
  const lastDot = name.lastIndexOf('.')
  const extension = lastDot > 0 ? name.slice(lastDot + 1) : ''
  Object.assign(file, {
    path,
    name,
    extension,
    stat: { mtime, ctime: mtime, size: 10 },
  })
  return file
}

function makeTFolder(path: string): TFolder {
  const folder = Object.create(TFolder.prototype) as TFolder
  Object.assign(folder, { path, name: path.split('/').pop() ?? path })
  return folder
}

function makeMockApp({
  activeFile = null,
  vaultFiles = {},
}: {
  activeFile?: TFile | null
  vaultFiles?: Record<string, TFile | TFolder>
}): App {
  return {
    workspace: {
      getActiveFile: jest.fn(() => activeFile),
    },
    vault: {
      getAbstractFileByPath: jest.fn(
        (path: string) => vaultFiles[path] ?? null,
      ),
    },
  } as unknown as App
}

describe('resolveApplyTargetFile', () => {
  it('resolves explicit filename from vault even when another note is active', async () => {
    const targetFile = makeTFile('notes/target.md')
    const activeFile = makeTFile('notes/other.md')
    const app = makeMockApp({
      activeFile,
      vaultFiles: { 'notes/target.md': targetFile },
    })
    const confirmFallback = jest.fn()

    const result = await resolveApplyTargetFile({
      app,
      filename: 'notes/target.md',
      confirmFallback,
    })

    expect(result).toBe(targetFile)
    expect(confirmFallback).not.toHaveBeenCalled()
  })

  it('resolves explicit filename when no active markdown note is open', async () => {
    const targetFile = makeTFile('notes/target.md')
    const app = makeMockApp({
      activeFile: null,
      vaultFiles: { 'notes/target.md': targetFile },
    })
    const confirmFallback = jest.fn()

    const result = await resolveApplyTargetFile({
      app,
      filename: 'notes/target.md',
      confirmFallback,
    })

    expect(result).toBe(targetFile)
    expect(confirmFallback).not.toHaveBeenCalled()
  })

  it('falls back to active file when filename is omitted', async () => {
    const activeFile = makeTFile('notes/active.md')
    const app = makeMockApp({ activeFile })
    const confirmFallback = jest.fn()

    const result = await resolveApplyTargetFile({
      app,
      filename: undefined,
      confirmFallback,
    })

    expect(result).toBe(activeFile)
    expect(confirmFallback).not.toHaveBeenCalled()
  })

  it('throws when filename is omitted and no active file is open', async () => {
    const app = makeMockApp({ activeFile: null })

    await expect(
      resolveApplyTargetFile({
        app,
        confirmFallback: jest.fn(),
      }),
    ).rejects.toThrow('No file is currently open')
  })

  it('prompts for confirmation when explicit filename is missing and returns active file on confirm', async () => {
    const activeFile = makeTFile('notes/active.md')
    const app = makeMockApp({ activeFile })
    const confirmFallback = jest.fn().mockResolvedValue(true)

    const result = await resolveApplyTargetFile({
      app,
      filename: 'notes/missing.md',
      confirmFallback,
    })

    expect(confirmFallback).toHaveBeenCalledWith(
      expect.objectContaining({
        title: 'Target file not found',
        message: expect.stringContaining('notes/missing.md'),
      }),
    )
    expect(result).toBe(activeFile)
  })

  it('returns null when explicit filename is missing and user cancels confirmation', async () => {
    const activeFile = makeTFile('notes/active.md')
    const app = makeMockApp({ activeFile })
    const confirmFallback = jest.fn().mockResolvedValue(false)

    const result = await resolveApplyTargetFile({
      app,
      filename: 'notes/missing.md',
      confirmFallback,
    })

    expect(confirmFallback).toHaveBeenCalledTimes(1)
    expect(result).toBeNull()
  })

  it('treats a folder path as missing and prompts confirmation', async () => {
    const activeFile = makeTFile('notes/active.md')
    const folder = makeTFolder('notes')
    const app = makeMockApp({
      activeFile,
      vaultFiles: { notes: folder },
    })
    const confirmFallback = jest.fn().mockResolvedValue(false)

    const result = await resolveApplyTargetFile({
      app,
      filename: 'notes',
      confirmFallback,
    })

    expect(confirmFallback).toHaveBeenCalledTimes(1)
    expect(result).toBeNull()
  })

  it('throws when explicit filename is missing and no active file is open', async () => {
    const app = makeMockApp({ activeFile: null })
    const confirmFallback = jest.fn()

    await expect(
      resolveApplyTargetFile({
        app,
        filename: 'notes/missing.md',
        confirmFallback,
      }),
    ).rejects.toThrow('notes/missing.md')
    expect(confirmFallback).not.toHaveBeenCalled()
  })

  it('accepts uppercase .MD markdown targets case-insensitively', async () => {
    const targetFile = makeTFile('notes/README.MD')
    const app = makeMockApp({
      activeFile: null,
      vaultFiles: { 'notes/README.MD': targetFile },
    })
    const confirmFallback = jest.fn()

    const result = await resolveApplyTargetFile({
      app,
      filename: 'notes/README.MD',
      confirmFallback,
    })

    expect(result).toBe(targetFile)
    expect(confirmFallback).not.toHaveBeenCalled()
  })

  it('rejects non-markdown active files when filename is omitted', async () => {
    const activePdf = makeTFile('docs/manual.pdf')
    const app = makeMockApp({ activeFile: activePdf })
    const confirmFallback = jest.fn()

    await expect(
      resolveApplyTargetFile({
        app,
        filename: undefined,
        confirmFallback,
      }),
    ).rejects.toThrow('markdown (.md) files')
    expect(confirmFallback).not.toHaveBeenCalled()
  })

  it.each([
    'docs/report.pdf',
    'images/diagram.png',
    'notes/README',
    'scripts/config.json',
  ])('rejects explicitly named non-markdown target "%s"', async (path) => {
    const targetFile = makeTFile(path)
    const app = makeMockApp({
      activeFile: makeTFile('notes/active.md'),
      vaultFiles: { [path]: targetFile },
    })
    const confirmFallback = jest.fn()

    await expect(
      resolveApplyTargetFile({
        app,
        filename: path,
        confirmFallback,
      }),
    ).rejects.toThrow('markdown (.md) files')
    expect(confirmFallback).not.toHaveBeenCalled()
  })

  it('rejects fallback confirmation when named target is missing and active file is non-markdown', async () => {
    const activeImage = makeTFile('images/photo.png')
    const app = makeMockApp({ activeFile: activeImage })
    const confirmFallback = jest.fn()

    await expect(
      resolveApplyTargetFile({
        app,
        filename: 'notes/missing.md',
        confirmFallback,
      }),
    ).rejects.toThrow('not a markdown (.md) file')
    expect(confirmFallback).not.toHaveBeenCalled()
  })
})

describe('isSupportedApplyTargetFile', () => {
  it('returns true for .md and .MD files and false for other or missing extensions', () => {
    expect(isSupportedApplyTargetFile(makeTFile('notes/a.md'))).toBe(true)
    expect(isSupportedApplyTargetFile(makeTFile('notes/UPPER.MD'))).toBe(true)
    expect(isSupportedApplyTargetFile(makeTFile('docs/file.pdf'))).toBe(false)
    expect(isSupportedApplyTargetFile(makeTFile('images/pic.png'))).toBe(false)
    expect(isSupportedApplyTargetFile(makeTFile('notes/extensionless'))).toBe(
      false,
    )
  })
})

describe('extractApplyResponseContent', () => {
  it('strips standard outer triple-backtick fences', () => {
    const input = '```notes/target.md\n# Title\nBody line\n```'
    expect(extractApplyResponseContent(input, 'notes/target.md')).toBe(
      '# Title\nBody line',
    )
  })

  it('extracts fenced block cleanly when model adds short preamble text', () => {
    const input =
      'Here is the updated note:\n\n```notes/target.md\n# Title\nUpdated body\n```'
    expect(extractApplyResponseContent(input, 'notes/target.md')).toBe(
      '# Title\nUpdated body',
    )
  })

  it('preserves inner fenced code blocks inside markdown notes', () => {
    const input = [
      'Sure, here is the rewritten file:',
      '',
      '```notes/target.md',
      '# Guide',
      '',
      '```ts',
      'const value = 42',
      '```',
      '',
      'End of guide.',
      '```',
    ].join('\n')

    expect(extractApplyResponseContent(input, 'notes/target.md')).toBe(
      [
        '# Guide',
        '',
        '```ts',
        'const value = 42',
        '```',
        '',
        'End of guide.',
      ].join('\n'),
    )
  })

  it('strips short trailing remark after the closing fence', () => {
    const input = [
      'Here is the updated file:',
      '```markdown',
      '# Title',
      'Content',
      '```',
      '',
      'Let me know if you need more edits.',
    ].join('\n')

    expect(extractApplyResponseContent(input, 'notes/target.md')).toBe(
      '# Title\nContent',
    )
  })

  it('does not strip an unwrapped markdown note containing an inner code block', () => {
    const input = [
      '# My Note',
      '',
      '```ts',
      'const x = 1',
      '```',
      '',
      'Closing paragraph.',
    ].join('\n')

    expect(extractApplyResponseContent(input, 'notes/target.md')).toBe(input)
  })

  it('does not strip a plain prose note ending with a non-markdown code block', () => {
    const input = ['Intro sentence.', '', '```ts', 'const x = 1', '```'].join(
      '\n',
    )

    expect(extractApplyResponseContent(input, 'notes/target.md')).toBe(input)
  })

  it('strips opening fence when response was truncated without a closing fence', () => {
    const input = '```notes/target.md\n# Title\nPartial content...'
    expect(extractApplyResponseContent(input, 'notes/target.md')).toBe(
      '# Title\nPartial content...',
    )
  })
})

describe('detectApplyTruncation', () => {
  it('flags finish_reason length and max_tokens', () => {
    expect(
      detectApplyTruncation({
        originalContent: 'hello',
        newContent: 'hello world',
        finishReason: 'length',
      }),
    ).toMatchObject({
      reason: 'finish_reason_length',
      finishReason: 'length',
    })

    expect(
      detectApplyTruncation({
        originalContent: 'hello',
        newContent: 'hello world',
        finishReason: 'MAX_TOKENS',
      }),
    ).toMatchObject({
      reason: 'finish_reason_length',
      finishReason: 'MAX_TOKENS',
    })
  })

  it('flags severe unexpected length drop on substantial notes', () => {
    const original = 'a'.repeat(500)
    const truncated = 'a'.repeat(80)

    expect(
      detectApplyTruncation({
        originalContent: original,
        newContent: truncated,
        finishReason: 'stop',
      }),
    ).toMatchObject({
      reason: 'content_length_drop',
      originalLength: 500,
      newLength: 80,
    })
  })

  it('does not warn on normal edits or short notes', () => {
    expect(
      detectApplyTruncation({
        originalContent: 'a'.repeat(500),
        newContent: 'a'.repeat(450),
        finishReason: 'stop',
      }),
    ).toBeUndefined()

    expect(
      detectApplyTruncation({
        originalContent: 'Short note',
        newContent: 'Hi',
        finishReason: 'stop',
      }),
    ).toBeUndefined()
  })
})

describe('applyChangesToFile', () => {
  it('forwards AbortSignal to providerClient.generateResponse and returns truncation metadata', async () => {
    const controller = new AbortController()
    const generateResponse = jest.fn().mockResolvedValue({
      id: 'resp-1',
      model: 'gpt-4o',
      object: 'chat.completion',
      choices: [
        {
          finish_reason: 'length',
          message: {
            role: 'assistant',
            content: '```notes/target.md\n# Truncated\n',
          },
        },
      ],
    })
    const providerClient = {
      generateResponse,
    } as unknown as BaseLLMProvider<LLMProvider>
    const model = {
      id: 'test-model',
      providerId: 'openai',
      providerType: 'openai',
      model: 'gpt-4o',
    } as ChatModel

    const result = await applyChangesToFile({
      blockToApply: '# Updated',
      currentFile: makeTFile('notes/target.md'),
      currentFileContent: '# Original\nBody',
      chatMessages: [],
      providerClient,
      model,
      signal: controller.signal,
    })

    expect(generateResponse).toHaveBeenCalledWith(
      model,
      expect.objectContaining({ stream: false }),
      { signal: controller.signal },
    )
    expect(result).toMatchObject({
      content: '# Truncated\n',
      finishReason: 'length',
      truncationWarning: {
        reason: 'finish_reason_length',
      },
    })
  })

  it('streams via providerClient.streamResponse, reports incremental progress, and forwards AbortSignal', async () => {
    const controller = new AbortController()
    const chunks = [
      {
        id: 'chunk-1',
        model: 'gpt-4o',
        object: 'chat.completion.chunk' as const,
        choices: [
          {
            finish_reason: null,
            delta: { content: '```notes/target.md\n# Updated' },
          },
        ],
      },
      {
        id: 'chunk-2',
        model: 'gpt-4o',
        object: 'chat.completion.chunk' as const,
        choices: [
          {
            finish_reason: 'stop',
            delta: { content: '\nBody\n```' },
          },
        ],
      },
    ]

    const streamResponse = jest.fn().mockResolvedValue(
      (async function* () {
        for (const chunk of chunks) {
          yield chunk
        }
      })(),
    )
    const generateResponse = jest.fn()
    const providerClient = {
      streamResponse,
      generateResponse,
    } as unknown as BaseLLMProvider<LLMProvider>
    const model = {
      id: 'test-model',
      providerId: 'openai',
      providerType: 'openai',
      model: 'gpt-4o',
    } as ChatModel

    const progressUpdates: number[] = []
    const result = await applyChangesToFile({
      blockToApply: '# Updated',
      currentFile: makeTFile('notes/target.md'),
      currentFileContent: '# Original\nBody',
      chatMessages: [],
      providerClient,
      model,
      signal: controller.signal,
      onProgress: (chars) => progressUpdates.push(chars),
    })

    expect(streamResponse).toHaveBeenCalledWith(
      model,
      expect.objectContaining({ stream: true }),
      { signal: controller.signal },
    )
    expect(generateResponse).not.toHaveBeenCalled()
    expect(progressUpdates).toEqual([28, 37])
    expect(result).toMatchObject({
      content: '# Updated\nBody',
      finishReason: 'stop',
      truncationWarning: undefined,
    })
  })

  it('aborts mid-stream when AbortSignal is triggered', async () => {
    const controller = new AbortController()
    const streamResponse = jest.fn().mockResolvedValue(
      (async function* () {
        yield {
          id: 'chunk-1',
          model: 'gpt-4o',
          object: 'chat.completion.chunk' as const,
          choices: [
            {
              finish_reason: null,
              delta: { content: '```notes/target.md\n# Part 1' },
            },
          ],
        }
        controller.abort()
        yield {
          id: 'chunk-2',
          model: 'gpt-4o',
          object: 'chat.completion.chunk' as const,
          choices: [
            {
              finish_reason: 'stop',
              delta: { content: '\n# Part 2\n```' },
            },
          ],
        }
      })(),
    )
    const providerClient = {
      streamResponse,
    } as unknown as BaseLLMProvider<LLMProvider>
    const model = {
      id: 'test-model',
      providerId: 'openai',
      providerType: 'openai',
      model: 'gpt-4o',
    } as ChatModel

    await expect(
      applyChangesToFile({
        blockToApply: '# Part 1',
        currentFile: makeTFile('notes/target.md'),
        currentFileContent: '# Original',
        chatMessages: [],
        providerClient,
        model,
        signal: controller.signal,
      }),
    ).rejects.toMatchObject({ name: 'AbortError' })
  })
})

describe('isAbortError', () => {
  it('identifies AbortError, DOMException AbortError, real SDK APIUserAbortError, and aborted signals', () => {
    const abortErr = new Error('aborted')
    abortErr.name = 'AbortError'
    const sdkAbortErr = new Error('user aborted')
    sdkAbortErr.name = 'APIUserAbortError'
    const activeController = new AbortController()
    const abortedController = new AbortController()
    abortedController.abort()

    expect(isAbortError(abortErr)).toBe(true)
    expect(isAbortError(sdkAbortErr)).toBe(true)
    expect(isAbortError(new DOMException('Aborted', 'AbortError'))).toBe(true)
    expect(isAbortError(new OpenAIAPIUserAbortError())).toBe(true)
    expect(isAbortError(new AnthropicAPIUserAbortError())).toBe(true)
    expect(isAbortError(new Error('network'), abortedController.signal)).toBe(
      true,
    )
    expect(isAbortError(new Error('network'), activeController.signal)).toBe(
      false,
    )
    expect(isAbortError(new Error('network'))).toBe(false)
    expect(isAbortError('AbortError')).toBe(false)
  })
})
