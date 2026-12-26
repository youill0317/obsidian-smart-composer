import { SerializedEditorState } from 'lexical'
import { App, TFile, TFolder } from 'obsidian'
import { act, createElement } from 'react'
import { Root, createRoot } from 'react-dom/client'

import { Mentionable } from '../../../types/mentionable'
import { tokenCount } from '../../../utils/llm/token'
import { getNestedFiles, readTFileContent } from '../../../utils/obsidian'

import {
  APPROXIMATE_CHAR_THRESHOLD,
  ComposerTokenCountResult,
  TOKEN_COUNT_DEBOUNCE_MS,
  clearComposerTokenCountCache,
  useComposerTokenCount,
} from './useComposerTokenCount'

jest.mock('../../../utils/llm/token', () => ({
  tokenCount: jest.fn(),
}))

jest.mock('../../../utils/obsidian', () => ({
  getNestedFiles: jest.fn(),
  readTFileContent: jest.fn(),
}))

const mockTokenCount = tokenCount as jest.MockedFunction<typeof tokenCount>
const mockGetNestedFiles = getNestedFiles as jest.MockedFunction<
  typeof getNestedFiles
>
const mockReadTFileContent = readTFileContent as jest.MockedFunction<
  typeof readTFileContent
>

class NodeShim {
  nodeType: number
  nodeName: string
  tagName?: string
  nodeValue: string | null = null
  childNodes: NodeShim[] = []
  parentNode: NodeShim | null = null
  ownerDocument: DocumentShim | null = null
  style: Record<string, string> = {}

  constructor(nodeType: number, nodeName: string) {
    this.nodeType = nodeType
    this.nodeName = nodeName
  }

  appendChild(child: NodeShim) {
    if (child.parentNode) child.parentNode.removeChild(child)
    child.parentNode = this
    this.childNodes.push(child)
    return child
  }

  insertBefore(child: NodeShim, before: NodeShim | null) {
    if (child.parentNode) child.parentNode.removeChild(child)
    child.parentNode = this
    const idx = before ? this.childNodes.indexOf(before) : -1
    if (idx === -1) this.childNodes.push(child)
    else this.childNodes.splice(idx, 0, child)
    return child
  }

  removeChild(child: NodeShim) {
    const idx = this.childNodes.indexOf(child)
    if (idx !== -1) this.childNodes.splice(idx, 1)
    child.parentNode = null
    return child
  }

  addEventListener() {}
  removeEventListener() {}
}

class DocumentShim extends NodeShim {
  body: NodeShim
  activeElement: NodeShim
  defaultView: typeof globalThis

  constructor() {
    super(9, '#document')
    this.body = new NodeShim(1, 'BODY')
    this.body.ownerDocument = this
    this.activeElement = this.body
    this.defaultView = globalThis
  }

  createElement(tag: string) {
    const el = new NodeShim(1, tag.toUpperCase())
    el.ownerDocument = this
    el.tagName = tag.toUpperCase()
    return el
  }

  createTextNode(text: string) {
    const t = new NodeShim(3, '#text')
    t.nodeValue = String(text)
    t.ownerDocument = this
    return t
  }

  createComment(text: string) {
    const c = new NodeShim(8, '#comment')
    c.nodeValue = String(text)
    c.ownerDocument = this
    return c
  }
}

function installDomShim() {
  const doc = new DocumentShim()
  const g = globalThis as Record<string, unknown>
  g.window = globalThis
  g.document = doc
  g.HTMLElement = NodeShim
  g.Element = NodeShim
  g.Node = NodeShim
  g.HTMLIFrameElement = class HTMLIFrameElement extends NodeShim {}
  g.IS_REACT_ACT_ENVIRONMENT = true
  return doc
}

function createEditorState(text: string): SerializedEditorState {
  return {
    root: {
      children: [
        {
          children: [
            {
              detail: 0,
              format: 0,
              mode: 'normal',
              style: '',
              text,
              type: 'text',
              version: 1,
            },
          ],
          direction: 'ltr',
          format: '',
          indent: 0,
          type: 'paragraph',
          version: 1,
        },
      ],
      direction: 'ltr',
      format: '',
      indent: 0,
      type: 'root',
      version: 1,
    },
  } as unknown as SerializedEditorState
}

function createMockFile(path: string, mtime: number, size = 100): TFile {
  return {
    path,
    name: path.split('/').pop() ?? path,
    stat: { mtime, ctime: mtime, size },
  } as unknown as TFile
}

function createMockFolder(path: string): TFolder {
  return {
    path,
    name: path.split('/').pop() ?? path,
    children: [],
  } as unknown as TFolder
}

function createMockApp(): App {
  return {
    vault: {},
  } as unknown as App
}

async function flushMicrotasks(ticks = 5) {
  for (let i = 0; i < ticks; i++) {
    await Promise.resolve()
  }
}

describe('useComposerTokenCount', () => {
  let doc: DocumentShim
  let root: Root
  let app: App

  beforeEach(() => {
    jest.useFakeTimers()
    doc = installDomShim()
    clearComposerTokenCountCache()
    mockTokenCount.mockReset()
    mockGetNestedFiles.mockReset()
    mockReadTFileContent.mockReset()
    mockTokenCount.mockImplementation(async (text) =>
      Math.max(1, Math.ceil(text.length / 4)),
    )
    mockGetNestedFiles.mockReturnValue([])
    app = createMockApp()
    const container = doc.createElement('div') as unknown as HTMLElement
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => {
      root.unmount()
    })
    jest.useRealTimers()
  })

  type HarnessProps = {
    draftContent: SerializedEditorState | null
    mentionables: Mentionable[]
    thresholdTokens?: number
    onResult: (result: ComposerTokenCountResult) => void
  }

  function Harness({
    draftContent,
    mentionables,
    thresholdTokens = 8192,
    onResult,
  }: HarnessProps) {
    const result = useComposerTokenCount({
      app,
      draftContent,
      mentionables,
      thresholdTokens,
    })
    onResult(result)
    return null
  }

  it('debounces tokenCount calls by 250ms while typing', async () => {
    let latest!: ComposerTokenCountResult
    const onResult = (r: ComposerTokenCountResult) => {
      latest = r
    }

    act(() => {
      root.render(
        createElement(Harness, {
          draftContent: createEditorState('hello'),
          mentionables: [],
          onResult,
        }),
      )
    })

    expect(mockTokenCount).not.toHaveBeenCalled()

    await act(async () => {
      jest.advanceTimersByTime(TOKEN_COUNT_DEBOUNCE_MS - 50)
      await flushMicrotasks()
    })
    expect(mockTokenCount).not.toHaveBeenCalled()

    // Update draft before debounce fires
    act(() => {
      root.render(
        createElement(Harness, {
          draftContent: createEditorState('hello world from composer'),
          mentionables: [],
          onResult,
        }),
      )
    })

    await act(async () => {
      jest.advanceTimersByTime(TOKEN_COUNT_DEBOUNCE_MS - 1)
      await flushMicrotasks()
    })
    expect(mockTokenCount).not.toHaveBeenCalled()

    await act(async () => {
      jest.advanceTimersByTime(1)
      await flushMicrotasks()
    })

    expect(mockTokenCount).toHaveBeenCalledTimes(1)
    expect(mockTokenCount).toHaveBeenCalledWith('hello world from composer')
    expect(latest.draftTokens).toBe(7)
    expect(latest.isApproximate).toBe(false)
  })

  it('caches file token counts by file.path and file.stat.mtime', async () => {
    const fileV1 = createMockFile('notes/spec.md', 1000)
    mockReadTFileContent.mockResolvedValue('content version one')
    mockTokenCount.mockResolvedValue(42)

    let latest!: ComposerTokenCountResult
    const onResult = (r: ComposerTokenCountResult) => {
      latest = r
    }

    const mentionablesV1: Mentionable[] = [{ type: 'file', file: fileV1 }]

    act(() => {
      root.render(
        createElement(Harness, {
          draftContent: null,
          mentionables: mentionablesV1,
          onResult,
        }),
      )
    })

    await act(async () => {
      jest.advanceTimersByTime(TOKEN_COUNT_DEBOUNCE_MS)
      await flushMicrotasks()
    })

    expect(mockReadTFileContent).toHaveBeenCalledTimes(1)
    expect(mockTokenCount).toHaveBeenCalledTimes(1)
    expect(latest.attachedFileTokens).toBe(42)

    // Re-render with same file mtime and a new draft -> file should hit cache
    mockTokenCount.mockResolvedValueOnce(10)
    act(() => {
      root.render(
        createElement(Harness, {
          draftContent: createEditorState('question about spec'),
          mentionables: [{ type: 'file', file: fileV1 }],
          onResult,
        }),
      )
    })

    await act(async () => {
      jest.advanceTimersByTime(TOKEN_COUNT_DEBOUNCE_MS)
      await flushMicrotasks()
    })

    expect(mockReadTFileContent).toHaveBeenCalledTimes(1)
    expect(mockTokenCount).toHaveBeenCalledTimes(2) // only draft counted
    expect(latest.draftTokens).toBe(10)
    expect(latest.attachedFileTokens).toBe(42)

    // Update file mtime -> cache invalidates and file is re-read without re-counting unchanged draft
    const fileV2 = createMockFile('notes/spec.md', 2000)
    mockReadTFileContent.mockResolvedValue('updated longer content version two')
    mockTokenCount.mockResolvedValueOnce(99)

    act(() => {
      root.render(
        createElement(Harness, {
          draftContent: createEditorState('question about spec'),
          mentionables: [{ type: 'file', file: fileV2 }],
          onResult,
        }),
      )
    })

    await act(async () => {
      jest.advanceTimersByTime(TOKEN_COUNT_DEBOUNCE_MS)
      await flushMicrotasks()
    })

    expect(mockReadTFileContent).toHaveBeenCalledTimes(2)
    expect(latest.attachedFileTokens).toBe(99)
  })

  it('cancels stale async updates when input changes or component unmounts', async () => {
    let resolveSlow!: (value: number) => void
    const slowPromise = new Promise<number>((resolve) => {
      resolveSlow = resolve
    })

    mockTokenCount
      .mockImplementationOnce(() => slowPromise)
      .mockResolvedValueOnce(15)

    let latest!: ComposerTokenCountResult
    const onResult = (r: ComposerTokenCountResult) => {
      latest = r
    }

    act(() => {
      root.render(
        createElement(Harness, {
          draftContent: createEditorState('slow first draft'),
          mentionables: [],
          onResult,
        }),
      )
    })

    await act(async () => {
      jest.advanceTimersByTime(TOKEN_COUNT_DEBOUNCE_MS)
      await flushMicrotasks()
    })

    // Trigger newer draft before slowPromise settles
    act(() => {
      root.render(
        createElement(Harness, {
          draftContent: createEditorState('fast second draft'),
          mentionables: [],
          onResult,
        }),
      )
    })

    await act(async () => {
      jest.advanceTimersByTime(TOKEN_COUNT_DEBOUNCE_MS)
      await flushMicrotasks()
    })

    expect(latest.draftTokens).toBe(15)

    // Now resolve the stale first request -> must NOT overwrite newer state
    await act(async () => {
      resolveSlow(999)
      await flushMicrotasks()
    })

    expect(latest.draftTokens).toBe(15)
  })

  it('detects when attached context exceeds ragOptions.thresholdTokens', async () => {
    const fileA = createMockFile('notes/a.md', 100)
    const folder = createMockFolder('docs')
    const nestedFile = createMockFile('docs/guide.md', 200)
    const currentFile = createMockFile('notes/current.md', 300)

    mockGetNestedFiles.mockReturnValue([nestedFile])
    mockReadTFileContent.mockImplementation(async (file) => `body:${file.path}`)
    mockTokenCount
      .mockResolvedValueOnce(3000)
      .mockResolvedValueOnce(4000)
      .mockResolvedValueOnce(2000)
      .mockResolvedValueOnce(500)

    let latest!: ComposerTokenCountResult
    const onResult = (r: ComposerTokenCountResult) => {
      latest = r
    }

    const mentionables: Mentionable[] = [
      { type: 'file', file: fileA },
      { type: 'folder', folder },
      { type: 'current-file', file: currentFile },
      {
        type: 'block',
        file: fileA,
        content: 'selected block snippet',
        startLine: 1,
        endLine: 5,
      },
    ]

    act(() => {
      root.render(
        createElement(Harness, {
          draftContent: null,
          mentionables,
          thresholdTokens: 8192,
          onResult,
        }),
      )
    })

    await act(async () => {
      jest.advanceTimersByTime(TOKEN_COUNT_DEBOUNCE_MS)
      await flushMicrotasks()
    })

    expect(latest.attachedFileTokens).toBe(9500)
    expect(latest.thresholdTokens).toBe(8192)
    expect(latest.exceedsRagThreshold).toBe(true)
  })

  it('falls back to character heuristic above 100,000 characters without calling tokenCount', async () => {
    const oversizedText = 'a'.repeat(APPROXIMATE_CHAR_THRESHOLD + 5)

    let latest!: ComposerTokenCountResult
    const onResult = (r: ComposerTokenCountResult) => {
      latest = r
    }

    act(() => {
      root.render(
        createElement(Harness, {
          draftContent: createEditorState(oversizedText),
          mentionables: [],
          onResult,
        }),
      )
    })

    await act(async () => {
      jest.advanceTimersByTime(TOKEN_COUNT_DEBOUNCE_MS)
      await flushMicrotasks()
    })

    expect(mockTokenCount).not.toHaveBeenCalled()
    expect(latest.draftTokens).toBe(Math.ceil(oversizedText.length / 4))
    expect(latest.isApproximate).toBe(true)
  })

  it('tracks excluded mentionables and skips unreadable or deleted files without throwing', async () => {
    const missingFile = createMockFile('notes/deleted.md', 100)
    const readableFile = createMockFile('notes/ok.md', 200)

    mockReadTFileContent.mockImplementation(async (file) => {
      if (file.path === missingFile.path) {
        throw new Error('File not found')
      }
      return 'readable content'
    })
    mockTokenCount.mockResolvedValue(20)

    let latest!: ComposerTokenCountResult
    const onResult = (r: ComposerTokenCountResult) => {
      latest = r
    }

    const mentionables: Mentionable[] = [
      { type: 'vault' },
      { type: 'url', url: 'https://example.com' },
      {
        type: 'image',
        name: 'shot.png',
        mimeType: 'image/png',
        data: 'base64data',
      },
      { type: 'file', file: missingFile },
      { type: 'file', file: readableFile },
    ]

    act(() => {
      root.render(
        createElement(Harness, {
          draftContent: null,
          mentionables,
          onResult,
        }),
      )
    })

    await act(async () => {
      jest.advanceTimersByTime(TOKEN_COUNT_DEBOUNCE_MS)
      await flushMicrotasks()
    })

    expect(latest.attachedFileTokens).toBe(20)
    expect(latest.excludedMentionables).toEqual(['vault', 'url', 'image'])
  })

  it('does not enumerate attached folders or re-read files on draft updates', async () => {
    const folder = createMockFolder('large-folder')
    const nestedA = createMockFile('large-folder/a.md', 100, 80)
    const nestedB = createMockFile('large-folder/b.md', 200, 120)

    mockGetNestedFiles.mockReturnValue([nestedA, nestedB])
    mockReadTFileContent.mockResolvedValue('folder note content')
    mockTokenCount.mockResolvedValue(25)

    let latest!: ComposerTokenCountResult
    const onResult = (r: ComposerTokenCountResult) => {
      latest = r
    }

    const mentionables: Mentionable[] = [{ type: 'folder', folder }]

    act(() => {
      root.render(
        createElement(Harness, {
          draftContent: createEditorState('initial'),
          mentionables,
          onResult,
        }),
      )
    })

    // Folder enumeration is debounced and not executed synchronously during render/commit
    expect(mockGetNestedFiles).not.toHaveBeenCalled()

    await act(async () => {
      jest.advanceTimersByTime(TOKEN_COUNT_DEBOUNCE_MS)
      await flushMicrotasks()
    })

    expect(mockGetNestedFiles).toHaveBeenCalledTimes(1)
    expect(mockReadTFileContent).toHaveBeenCalledTimes(2)
    expect(latest.attachedFileTokens).toBe(50)

    // Subsequent draft updates must NOT re-enumerate folders or re-read files
    mockTokenCount.mockResolvedValue(12)
    for (const text of ['typing a', 'typing ab', 'typing abc']) {
      act(() => {
        root.render(
          createElement(Harness, {
            draftContent: createEditorState(text),
            mentionables: [{ type: 'folder', folder }],
            onResult,
          }),
        )
      })
    }

    await act(async () => {
      jest.advanceTimersByTime(TOKEN_COUNT_DEBOUNCE_MS)
      await flushMicrotasks()
    })

    expect(mockGetNestedFiles).toHaveBeenCalledTimes(1)
    expect(mockReadTFileContent).toHaveBeenCalledTimes(2)
    expect(latest.draftTokens).toBe(12)
    expect(latest.attachedFileTokens).toBe(50)
  })

  it('stops reading uncached files after exhausting the exact-token budget', async () => {
    const folder = createMockFolder('big-vault')
    const exactFile = createMockFile(
      'big-vault/first.md',
      100,
      APPROXIMATE_CHAR_THRESHOLD,
    )
    const uncachedAfterBudget = createMockFile('big-vault/second.md', 200, 4000)
    const anotherUncached = createMockFile('big-vault/third.md', 300, 8000)

    mockGetNestedFiles.mockReturnValue([
      exactFile,
      uncachedAfterBudget,
      anotherUncached,
    ])
    mockReadTFileContent.mockResolvedValue(
      'x'.repeat(APPROXIMATE_CHAR_THRESHOLD),
    )
    mockTokenCount.mockResolvedValueOnce(25_000)

    let latest!: ComposerTokenCountResult
    const onResult = (r: ComposerTokenCountResult) => {
      latest = r
    }

    act(() => {
      root.render(
        createElement(Harness, {
          draftContent: null,
          mentionables: [{ type: 'folder', folder }],
          onResult,
        }),
      )
    })

    await act(async () => {
      jest.advanceTimersByTime(TOKEN_COUNT_DEBOUNCE_MS)
      await flushMicrotasks()
    })

    // Only the first file within budget is read and tokenized; remaining uncached notes are estimated from stat.size
    expect(mockReadTFileContent).toHaveBeenCalledTimes(1)
    expect(mockReadTFileContent).toHaveBeenCalledWith(exactFile, app)
    expect(mockTokenCount).toHaveBeenCalledTimes(1)
    expect(latest.attachedFileTokens).toBe(25_000 + 1000 + 2000)
    expect(latest.isApproximate).toBe(true)
  })

  it('estimates oversized uncached files from file.stat.size without reading disk', async () => {
    const hugeFile = createMockFile(
      'notes/huge.md',
      100,
      APPROXIMATE_CHAR_THRESHOLD + 400,
    )

    let latest!: ComposerTokenCountResult
    const onResult = (r: ComposerTokenCountResult) => {
      latest = r
    }

    act(() => {
      root.render(
        createElement(Harness, {
          draftContent: null,
          mentionables: [{ type: 'file', file: hugeFile }],
          onResult,
        }),
      )
    })

    await act(async () => {
      jest.advanceTimersByTime(TOKEN_COUNT_DEBOUNCE_MS)
      await flushMicrotasks()
    })

    expect(mockReadTFileContent).not.toHaveBeenCalled()
    expect(mockTokenCount).not.toHaveBeenCalled()
    expect(latest.attachedFileTokens).toBe(
      Math.ceil((APPROXIMATE_CHAR_THRESHOLD + 400) / 4),
    )
    expect(latest.isApproximate).toBe(true)
  })
})
