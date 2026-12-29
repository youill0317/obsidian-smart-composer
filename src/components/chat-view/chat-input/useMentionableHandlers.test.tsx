import { $createTextNode, $nodesOfType, LexicalEditor } from 'lexical'
import { App, EventRef, TFile, TFolder } from 'obsidian'
import { StrictMode, act, useRef, useState } from 'react'
import { Root, createRoot } from 'react-dom/client'

import {
  Mentionable,
  MentionableBlock,
  MentionableCurrentFile,
  MentionableFile,
  MentionableImage,
  MentionableUrl,
  SerializedMentionable,
} from '../../../types/mentionable'
import {
  getMentionableKey,
  serializeMentionable,
} from '../../../utils/chat/mentionable'
import { openMarkdownFile } from '../../../utils/obsidian'

import { MentionNode } from './plugins/mention/MentionNode'
import { NodeMutations } from './plugins/on-mutation/OnMutationPlugin'
import {
  useMentionableHandlers,
  useMentionablePreview,
} from './useMentionableHandlers'

jest.mock('lexical', () => ({
  ...jest.requireActual<typeof import('lexical')>('lexical'),
  $createTextNode: jest.fn((text: string) => ({ __text: text })),
  $nodesOfType: jest.fn(),
}))

jest.mock('../../../utils/obsidian', () => ({
  openMarkdownFile: jest.fn(),
}))

const mockCreateTextNode = $createTextNode as jest.Mock
const mockNodesOfType = $nodesOfType as jest.Mock
const mockOpenMarkdownFile = openMarkdownFile as jest.Mock

// Minimal DOM shim so React 18 createRoot can run in Jest's node environment.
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

type FakeMentionNode = {
  getMentionable: () => SerializedMentionable
  setMentionable: jest.Mock
  remove: jest.Mock
  replace: jest.Mock
}

function createFakeMentionNode(
  initialMentionable: SerializedMentionable,
): FakeMentionNode {
  let currentMentionable = initialMentionable
  const node: FakeMentionNode = {
    getMentionable: () => currentMentionable,
    setMentionable: jest.fn(
      (_mentionName: string, nextMentionable: SerializedMentionable) => {
        currentMentionable = nextMentionable
        return node
      },
    ),
    remove: jest.fn(),
    replace: jest.fn(),
  }
  return node
}

function createMockEditor(nodes: FakeMentionNode[] = []): LexicalEditor {
  mockNodesOfType.mockReturnValue(nodes)
  return {
    read: (cb: () => unknown) => cb(),
    update: (cb: () => void) => cb(),
  } as unknown as LexicalEditor
}

const mockFileA = { name: 'alpha.md', path: 'notes/alpha.md' } as TFile
const mockFileB = { name: 'beta.md', path: 'notes/beta.md' } as TFile
const mockFolder = { name: 'docs', path: 'docs' } as TFolder

function createMockApp(files: Record<string, TFile> = {}): App {
  return {
    vault: {
      getFileByPath: (path: string) => files[path] ?? null,
      getFolderByPath: (path: string) =>
        path === mockFolder.path ? mockFolder : null,
    },
  } as unknown as App
}

function createImageMentionable(name: string, data: string): MentionableImage {
  return {
    type: 'image',
    name,
    mimeType: 'image/png',
    data,
  }
}

describe('useMentionablePreview', () => {
  let doc: DocumentShim
  let root: Root

  beforeEach(() => {
    doc = installDomShim()
    mockOpenMarkdownFile.mockReset()
    const container = doc.createElement('div') as unknown as HTMLElement
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => {
      root.unmount()
    })
  })

  it('syncs displayedMentionableKey with addedBlockKey', () => {
    const app = createMockApp()
    let hookResult!: ReturnType<typeof useMentionablePreview>

    function Harness({ addedBlockKey }: { addedBlockKey?: string | null }) {
      hookResult = useMentionablePreview({ app, addedBlockKey })
      return null
    }

    act(() => {
      root.render(<Harness addedBlockKey="block:initial" />)
    })
    expect(hookResult.displayedMentionableKey).toBe('block:initial')

    act(() => {
      root.render(<Harness addedBlockKey="block:updated" />)
    })
    expect(hookResult.displayedMentionableKey).toBe('block:updated')
  })

  it('focuses on first click and opens markdown file on second click for file, current-file, and block badges', () => {
    const app = createMockApp()
    let hookResult!: ReturnType<typeof useMentionablePreview>

    function Harness() {
      hookResult = useMentionablePreview({ app })
      return null
    }

    act(() => {
      root.render(<Harness />)
    })

    const fileMentionable: MentionableFile = { type: 'file', file: mockFileA }
    const currentFileMentionable: MentionableCurrentFile = {
      type: 'current-file',
      file: mockFileB,
    }
    const blockMentionable: MentionableBlock = {
      type: 'block',
      file: mockFileA,
      content: 'snippet',
      startLine: 12,
      endLine: 20,
    }

    // File badge: first click focuses, second click opens file
    act(() => {
      hookResult.handleMentionableClick(fileMentionable)
    })
    expect(hookResult.displayedMentionableKey).toBe(
      getMentionableKey(serializeMentionable(fileMentionable)),
    )
    expect(mockOpenMarkdownFile).not.toHaveBeenCalled()

    act(() => {
      hookResult.handleMentionableClick(fileMentionable)
    })
    expect(mockOpenMarkdownFile).toHaveBeenCalledWith(
      app,
      'notes/alpha.md',
      undefined,
    )

    // Current-file badge: first click focuses, second click opens file
    act(() => {
      hookResult.handleMentionableClick(currentFileMentionable)
    })
    expect(hookResult.displayedMentionableKey).toBe(
      getMentionableKey(serializeMentionable(currentFileMentionable)),
    )

    act(() => {
      hookResult.handleMentionableClick(currentFileMentionable)
    })
    expect(mockOpenMarkdownFile).toHaveBeenCalledWith(
      app,
      'notes/beta.md',
      undefined,
    )

    // Block badge: first click focuses, second click opens file at startLine
    act(() => {
      hookResult.handleMentionableClick(blockMentionable)
    })
    expect(hookResult.displayedMentionableKey).toBe(
      getMentionableKey(serializeMentionable(blockMentionable)),
    )

    act(() => {
      hookResult.handleMentionableClick(blockMentionable)
    })
    expect(mockOpenMarkdownFile).toHaveBeenCalledWith(app, 'notes/alpha.md', 12)
  })

  it.each<{ name: string; mentionable: Mentionable }>([
    { name: 'vault', mentionable: { type: 'vault' } },
    { name: 'folder', mentionable: { type: 'folder', folder: mockFolder } },
    { name: 'url', mentionable: { type: 'url', url: 'https://example.com' } },
    {
      name: 'image',
      mentionable: createImageMentionable('shot.png', 'base64data'),
    },
    {
      name: 'current-file with null file',
      mentionable: { type: 'current-file', file: null },
    },
  ])(
    'collapses preview on second click for focused non-file badge ($name)',
    ({ mentionable }) => {
      const app = createMockApp()
      let hookResult!: ReturnType<typeof useMentionablePreview>

      function Harness() {
        hookResult = useMentionablePreview({ app })
        return null
      }

      act(() => {
        root.render(<Harness />)
      })

      act(() => {
        hookResult.handleMentionableClick(mentionable)
      })
      expect(hookResult.displayedMentionableKey).toBe(
        getMentionableKey(serializeMentionable(mentionable)),
      )

      act(() => {
        hookResult.handleMentionableClick(mentionable)
      })
      expect(hookResult.displayedMentionableKey).toBeNull()
      expect(mockOpenMarkdownFile).not.toHaveBeenCalled()
    },
  )
})

describe('useMentionableHandlers', () => {
  let doc: DocumentShim
  let root: Root

  beforeEach(() => {
    doc = installDomShim()
    mockCreateTextNode.mockClear()
    mockNodesOfType.mockReset()
    mockOpenMarkdownFile.mockReset()
    const container = doc.createElement('div') as unknown as HTMLElement
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => {
      root.unmount()
    })
  })

  it('deduplicates images within the same batch and against existing items without invoking state updates inside updaters', () => {
    const app = createMockApp()
    const editor = createMockEditor()
    const imgA = createImageMentionable('a.png', 'data-a')
    const imgB = createImageMentionable('b.png', 'data-b')

    let currentMentionables: Mentionable[] = []
    let hookResult!: ReturnType<typeof useMentionableHandlers>
    const setMentionablesSpy = jest.fn()

    function Harness() {
      const editorRef = useRef<LexicalEditor | null>(editor)
      const [mentionables, setMentionablesState] = useState<Mentionable[]>([])
      currentMentionables = mentionables

      const trackedSetMentionables: typeof setMentionablesState = (action) => {
        setMentionablesSpy(action)
        setMentionablesState(action)
      }

      hookResult = useMentionableHandlers({
        app,
        editorRef,
        mentionables,
        setMentionables: trackedSetMentionables,
      })
      return null
    }

    act(() => {
      root.render(
        <StrictMode>
          <Harness />
        </StrictMode>,
      )
    })

    // Paste duplicate images in one batch
    act(() => {
      hookResult.handleCreateImageMentionables([imgA, imgA])
    })

    expect(currentMentionables).toEqual([imgA])
    expect(hookResult.displayedMentionableKey).toBe(
      getMentionableKey(serializeMentionable(imgA)),
    )

    // Verify the functional updater passed to setMentionables is pure (does not call setDisplayedMentionableKey)
    expect(setMentionablesSpy).toHaveBeenCalledTimes(1)
    const updater = setMentionablesSpy.mock.calls[0][0] as (
      prev: Mentionable[],
    ) => Mentionable[]
    expect(typeof updater).toBe('function')
    expect(updater([])).toEqual([imgA])
    expect(updater([imgA])).toEqual([imgA])

    // Paste a batch containing an already-existing image and duplicates of a new image
    act(() => {
      hookResult.handleCreateImageMentionables([imgA, imgB, imgB])
    })

    expect(currentMentionables).toEqual([imgA, imgB])
    expect(hookResult.displayedMentionableKey).toBe(
      getMentionableKey(serializeMentionable(imgB)),
    )

    // Paste only duplicates of existing images -> no state update
    setMentionablesSpy.mockClear()
    act(() => {
      hookResult.handleCreateImageMentionables([imgA, imgB])
    })
    expect(setMentionablesSpy).not.toHaveBeenCalled()
    expect(currentMentionables).toEqual([imgA, imgB])
  })

  it('handles sequential addMentionables calls in the same tick without stale closures', () => {
    const app = createMockApp()
    const editor = createMockEditor()
    const imgA = createImageMentionable('a.png', 'data-a')
    const imgB = createImageMentionable('b.png', 'data-b')

    let currentMentionables: Mentionable[] = []
    let hookResult!: ReturnType<typeof useMentionableHandlers>

    function Harness() {
      const editorRef = useRef<LexicalEditor | null>(editor)
      const [mentionables, setMentionables] = useState<Mentionable[]>([])
      currentMentionables = mentionables
      hookResult = useMentionableHandlers({
        app,
        editorRef,
        mentionables,
        setMentionables,
      })
      return null
    }

    act(() => {
      root.render(<Harness />)
    })

    act(() => {
      hookResult.addMentionables([imgA])
      hookResult.addMentionables([imgB])
      hookResult.addMentionables([imgA])
    })

    expect(currentMentionables).toEqual([imgA, imgB])
  })

  it('syncs mention node created and destroyed mutations with mentionables and preview key', () => {
    const app = createMockApp({
      'notes/alpha.md': mockFileA,
      'notes/beta.md': mockFileB,
    })
    const serializedA: SerializedMentionable = {
      type: 'file',
      file: 'notes/alpha.md',
    }
    const serializedB: SerializedMentionable = {
      type: 'file',
      file: 'notes/beta.md',
    }

    const nodeA = createFakeMentionNode(serializedA)
    const nodeB = createFakeMentionNode(serializedB)
    const editor = createMockEditor([nodeA, nodeB])

    let currentMentionables: Mentionable[] = []
    let hookResult!: ReturnType<typeof useMentionableHandlers>

    function Harness() {
      const editorRef = useRef<LexicalEditor | null>(editor)
      const [mentionables, setMentionables] = useState<Mentionable[]>([])
      currentMentionables = mentionables
      hookResult = useMentionableHandlers({
        app,
        editorRef,
        mentionables,
        setMentionables,
      })
      return null
    }

    act(() => {
      root.render(<Harness />)
    })

    // Create A twice and B once in a single mutation batch
    const createMutations = new Map([
      ['1', { mutation: 'created' as const, node: nodeA }],
      ['2', { mutation: 'created' as const, node: nodeA }],
      ['3', { mutation: 'created' as const, node: nodeB }],
    ]) as unknown as NodeMutations<MentionNode>

    act(() => {
      hookResult.handleMentionNodeMutation(createMutations)
    })

    expect(currentMentionables).toEqual([
      { type: 'file', file: mockFileA },
      { type: 'file', file: mockFileB },
    ])
    expect(hookResult.displayedMentionableKey).toBe(
      getMentionableKey(serializedB),
    )

    // Destroy A while another nodeA still exists in editor -> should NOT remove A
    mockNodesOfType.mockReturnValue([nodeA, nodeB])
    const destroyStillPresent = new Map([
      ['1', { mutation: 'destroyed' as const, node: nodeA }],
    ]) as unknown as NodeMutations<MentionNode>

    act(() => {
      hookResult.handleMentionNodeMutation(destroyStillPresent)
    })
    expect(currentMentionables).toHaveLength(2)

    // Destroy A when no nodeA remains in editor -> should remove A
    mockNodesOfType.mockReturnValue([nodeB])
    act(() => {
      hookResult.handleMentionNodeMutation(destroyStillPresent)
    })
    expect(currentMentionables).toEqual([{ type: 'file', file: mockFileB }])
  })

  it('removes mentionables from state and removes matching MentionNodes from Lexical editor', () => {
    const app = createMockApp()
    const fileA: MentionableFile = { type: 'file', file: mockFileA }
    const fileB: MentionableFile = { type: 'file', file: mockFileB }

    const nodeA = createFakeMentionNode(serializeMentionable(fileA))
    const nodeB = createFakeMentionNode(serializeMentionable(fileB))
    const editor = createMockEditor([nodeA, nodeB])

    let currentMentionables: Mentionable[] = []
    let hookResult!: ReturnType<typeof useMentionableHandlers>

    function Harness() {
      const editorRef = useRef<LexicalEditor | null>(editor)
      const [mentionables, setMentionables] = useState<Mentionable[]>([
        fileA,
        fileB,
      ])
      currentMentionables = mentionables
      hookResult = useMentionableHandlers({
        app,
        editorRef,
        mentionables,
        setMentionables,
      })
      return null
    }

    act(() => {
      root.render(<Harness />)
    })

    act(() => {
      hookResult.handleMentionableDelete(fileA)
    })

    expect(currentMentionables).toEqual([fileB])
    expect(nodeA.remove).toHaveBeenCalledTimes(1)
    expect(nodeB.remove).not.toHaveBeenCalled()
  })

  it('converts a URL mention to plain text, clears its preview, and keeps other mentions intact', () => {
    const app = createMockApp()
    const urlMentionable: MentionableUrl = {
      type: 'url',
      url: 'https://example.com/article',
    }
    const fileA: MentionableFile = { type: 'file', file: mockFileA }

    const urlNode = createFakeMentionNode(serializeMentionable(urlMentionable))
    const fileNode = createFakeMentionNode(serializeMentionable(fileA))
    const editor = createMockEditor([urlNode, fileNode])

    let currentMentionables: Mentionable[] = []
    let hookResult!: ReturnType<typeof useMentionableHandlers>

    function Harness() {
      const editorRef = useRef<LexicalEditor | null>(editor)
      const [mentionables, setMentionables] = useState<Mentionable[]>([
        urlMentionable,
        fileA,
      ])
      currentMentionables = mentionables
      hookResult = useMentionableHandlers({
        app,
        editorRef,
        mentionables,
        setMentionables,
      })
      return null
    }

    act(() => {
      root.render(<Harness />)
    })

    act(() => {
      hookResult.handleMentionableClick(urlMentionable)
    })
    expect(hookResult.displayedMentionableKey).toBe(
      getMentionableKey(serializeMentionable(urlMentionable)),
    )

    act(() => {
      hookResult.handleConvertUrlToPlainText(urlMentionable)
    })

    expect(currentMentionables).toEqual([fileA])
    expect(hookResult.displayedMentionableKey).toBeNull()
    expect(mockCreateTextNode).toHaveBeenCalledWith(
      'https://example.com/article',
    )
    expect(urlNode.replace).toHaveBeenCalledWith({
      __text: 'https://example.com/article',
    })
    expect(fileNode.replace).not.toHaveBeenCalled()
  })

  it('removes matching file, block, and current-file mentionables, clears previews, suppresses mutation feedback loops, and unregisters vault listeners on unmount', () => {
    const vaultListeners = new Map<string, Set<(...args: unknown[]) => void>>()
    const offref = jest.fn((ref: EventRef) => {
      const { event, cb } = ref as unknown as {
        event: string
        cb: (...args: unknown[]) => void
      }
      vaultListeners.get(event)?.delete(cb)
    })
    const on = jest.fn(
      (event: string, cb: (...args: unknown[]) => void): EventRef => {
        if (!vaultListeners.has(event)) {
          vaultListeners.set(event, new Set())
        }
        vaultListeners.get(event)?.add(cb)
        return { event, cb }
      },
    )

    const deletedFile = {
      name: 'alpha.md',
      path: 'notes/alpha.md',
    } as TFile
    const keptFile = {
      name: 'beta.md',
      path: 'notes/beta.md',
    } as TFile

    const app = {
      vault: {
        getFileByPath: (path: string) =>
          path === keptFile.path ? keptFile : null,
        getFolderByPath: () => null,
        on,
        offref,
      },
    } as unknown as App

    const fileA: MentionableFile = { type: 'file', file: deletedFile }
    const fileB: MentionableFile = { type: 'file', file: keptFile }
    const blockA: MentionableBlock = {
      type: 'block',
      file: deletedFile,
      content: 'excerpt',
      startLine: 1,
      endLine: 3,
    }
    const currentFileA: MentionableCurrentFile = {
      type: 'current-file',
      file: deletedFile,
    }

    const nodeA = createFakeMentionNode(serializeMentionable(fileA))
    const nodeB = createFakeMentionNode(serializeMentionable(fileB))
    let hookResult!: ReturnType<typeof useMentionableHandlers>

    // Simulate Lexical firing handleMentionNodeMutation synchronously during editor.update
    const nodes = [nodeA, nodeB]
    mockNodesOfType.mockReturnValue(nodes)
    nodeA.remove.mockImplementation(() => {
      const destroyMutations = new Map([
        ['1', { mutation: 'destroyed' as const, node: nodeA }],
      ]) as unknown as NodeMutations<MentionNode>
      hookResult.handleMentionNodeMutation(destroyMutations)
    })
    const editor = {
      read: (cb: () => unknown) => cb(),
      update: (cb: () => void) => cb(),
    } as unknown as LexicalEditor

    let currentMentionables: Mentionable[] = []
    const setMentionablesSpy = jest.fn()

    function Harness() {
      const editorRef = useRef<LexicalEditor | null>(editor)
      const [mentionables, setMentionablesState] = useState<Mentionable[]>([
        currentFileA,
        fileA,
        blockA,
        fileB,
      ])
      currentMentionables = mentionables
      const trackedSetMentionables: typeof setMentionablesState = (action) => {
        setMentionablesSpy(action)
        setMentionablesState(action)
      }
      hookResult = useMentionableHandlers({
        app,
        editorRef,
        mentionables,
        setMentionables: trackedSetMentionables,
      })
      return null
    }

    act(() => {
      root.render(<Harness />)
    })

    act(() => {
      hookResult.handleMentionableClick(fileA)
    })
    expect(hookResult.displayedMentionableKey).toBe('file:notes/alpha.md')

    setMentionablesSpy.mockClear()
    act(() => {
      vaultListeners.get('delete')?.forEach((cb) => cb(deletedFile))
    })

    expect(currentMentionables).toEqual([fileB])
    expect(hookResult.displayedMentionableKey).toBeNull()
    expect(nodeA.remove).toHaveBeenCalledTimes(1)
    expect(nodeB.remove).not.toHaveBeenCalled()
    // Suppressed mutation callback must not trigger a redundant setMentionables call
    expect(setMentionablesSpy).toHaveBeenCalledTimes(1)

    act(() => {
      root.unmount()
    })
    expect(offref).toHaveBeenCalledTimes(2)
    expect(vaultListeners.get('delete')?.size).toBe(0)
    expect(vaultListeners.get('rename')?.size).toBe(0)
  })

  it('removes folder mentionables and nested file/block mentionables on folder delete', () => {
    const vaultListeners = new Map<string, Set<(...args: unknown[]) => void>>()
    const app = {
      vault: {
        getFileByPath: () => null,
        getFolderByPath: () => null,
        on: jest.fn((event: string, cb: (...args: unknown[]) => void) => {
          if (!vaultListeners.has(event)) {
            vaultListeners.set(event, new Set())
          }
          vaultListeners.get(event)?.add(cb)
          return { event, cb }
        }),
        offref: jest.fn((ref: EventRef) => {
          const { event, cb } = ref as unknown as {
            event: string
            cb: (...args: unknown[]) => void
          }
          vaultListeners.get(event)?.delete(cb)
        }),
      },
    } as unknown as App

    const deletedFolder = {
      name: 'docs',
      path: 'docs',
      children: [],
    } as unknown as TFolder
    const nestedFile = { name: 'guide.md', path: 'docs/guide.md' } as TFile
    const outsideFile = { name: 'beta.md', path: 'notes/beta.md' } as TFile

    const folderMentionable: Mentionable = {
      type: 'folder',
      folder: deletedFolder,
    }
    const nestedFileMentionable: MentionableFile = {
      type: 'file',
      file: nestedFile,
    }
    const outsideFileMentionable: MentionableFile = {
      type: 'file',
      file: outsideFile,
    }

    const folderNode = createFakeMentionNode(
      serializeMentionable(folderMentionable),
    )
    const nestedNode = createFakeMentionNode(
      serializeMentionable(nestedFileMentionable),
    )
    const outsideNode = createFakeMentionNode(
      serializeMentionable(outsideFileMentionable),
    )
    const editor = createMockEditor([folderNode, nestedNode, outsideNode])

    let currentMentionables: Mentionable[] = []
    let hookResult!: ReturnType<typeof useMentionableHandlers>

    function Harness() {
      const editorRef = useRef<LexicalEditor | null>(editor)
      const [mentionables, setMentionables] = useState<Mentionable[]>([
        folderMentionable,
        nestedFileMentionable,
        outsideFileMentionable,
      ])
      currentMentionables = mentionables
      hookResult = useMentionableHandlers({
        app,
        editorRef,
        mentionables,
        setMentionables,
      })
      return null
    }

    act(() => {
      root.render(<Harness />)
    })

    act(() => {
      hookResult.handleMentionableClick(nestedFileMentionable)
    })
    expect(hookResult.displayedMentionableKey).toBe('file:docs/guide.md')

    act(() => {
      vaultListeners.get('delete')?.forEach((cb) => cb(deletedFolder))
    })

    expect(currentMentionables).toEqual([outsideFileMentionable])
    expect(hookResult.displayedMentionableKey).toBeNull()
    expect(folderNode.remove).toHaveBeenCalledTimes(1)
    expect(nestedNode.remove).toHaveBeenCalledTimes(1)
    expect(outsideNode.remove).not.toHaveBeenCalled()
  })

  it('updates MentionNode and draft state on file rename so subsequent badge deletion removes the inline token cleanly', () => {
    const vaultListeners = new Map<string, Set<(...args: unknown[]) => void>>()
    const app = {
      vault: {
        getFileByPath: () => null,
        getFolderByPath: () => null,
        on: jest.fn((event: string, cb: (...args: unknown[]) => void) => {
          if (!vaultListeners.has(event)) {
            vaultListeners.set(event, new Set())
          }
          vaultListeners.get(event)?.add(cb)
          return { event, cb }
        }),
        offref: jest.fn((ref: EventRef) => {
          const { event, cb } = ref as unknown as {
            event: string
            cb: (...args: unknown[]) => void
          }
          vaultListeners.get(event)?.delete(cb)
        }),
      },
    } as unknown as App

    const renamedFile = {
      name: 'old-name.md',
      path: 'notes/old-name.md',
    } as TFile
    const fileMentionable: MentionableFile = {
      type: 'file',
      file: renamedFile,
    }
    const mentionNode = createFakeMentionNode(
      serializeMentionable(fileMentionable),
    )
    const editor = createMockEditor([mentionNode])

    let currentMentionables: Mentionable[] = []
    let hookResult!: ReturnType<typeof useMentionableHandlers>

    function Harness() {
      const editorRef = useRef<LexicalEditor | null>(editor)
      const [mentionables, setMentionables] = useState<Mentionable[]>([
        fileMentionable,
      ])
      currentMentionables = mentionables
      hookResult = useMentionableHandlers({
        app,
        editorRef,
        mentionables,
        setMentionables,
      })
      return null
    }

    act(() => {
      root.render(<Harness />)
    })

    act(() => {
      hookResult.handleMentionableClick(fileMentionable)
    })
    expect(hookResult.displayedMentionableKey).toBe('file:notes/old-name.md')

    // Obsidian mutates TFile path/name in place before emitting 'rename'
    renamedFile.name = 'new-name.md'
    renamedFile.path = 'notes/new-name.md'

    act(() => {
      vaultListeners
        .get('rename')
        ?.forEach((cb) => cb(renamedFile, 'notes/old-name.md'))
    })

    expect(mentionNode.setMentionable).toHaveBeenCalledWith('new-name.md', {
      type: 'file',
      file: 'notes/new-name.md',
    })
    expect(hookResult.displayedMentionableKey).toBe('file:notes/new-name.md')
    expect(currentMentionables).toHaveLength(1)
    expect(
      getMentionableKey(serializeMentionable(currentMentionables[0])),
    ).toBe('file:notes/new-name.md')

    // Deleting the renamed badge must remove both the badge and the updated MentionNode
    act(() => {
      hookResult.handleMentionableDelete(currentMentionables[0])
    })

    expect(currentMentionables).toEqual([])
    expect(hookResult.displayedMentionableKey).toBeNull()
    expect(mentionNode.remove).toHaveBeenCalledTimes(1)
  })

  it('updates folder and nested file MentionNodes on folder rename so badge deletion removes renamed tokens', () => {
    const vaultListeners = new Map<string, Set<(...args: unknown[]) => void>>()
    const app = {
      vault: {
        getFileByPath: () => null,
        getFolderByPath: () => null,
        on: jest.fn((event: string, cb: (...args: unknown[]) => void) => {
          if (!vaultListeners.has(event)) {
            vaultListeners.set(event, new Set())
          }
          vaultListeners.get(event)?.add(cb)
          return { event, cb }
        }),
        offref: jest.fn((ref: EventRef) => {
          const { event, cb } = ref as unknown as {
            event: string
            cb: (...args: unknown[]) => void
          }
          vaultListeners.get(event)?.delete(cb)
        }),
      },
    } as unknown as App

    const renamedFolder = {
      name: 'docs',
      path: 'docs',
      children: [],
    } as unknown as TFolder
    const nestedFile = { name: 'guide.md', path: 'docs/guide.md' } as TFile

    const folderMentionable: Mentionable = {
      type: 'folder',
      folder: renamedFolder,
    }
    const nestedFileMentionable: MentionableFile = {
      type: 'file',
      file: nestedFile,
    }

    const folderNode = createFakeMentionNode(
      serializeMentionable(folderMentionable),
    )
    const nestedNode = createFakeMentionNode(
      serializeMentionable(nestedFileMentionable),
    )
    const editor = createMockEditor([folderNode, nestedNode])

    let currentMentionables: Mentionable[] = []
    let hookResult!: ReturnType<typeof useMentionableHandlers>

    function Harness() {
      const editorRef = useRef<LexicalEditor | null>(editor)
      const [mentionables, setMentionables] = useState<Mentionable[]>([
        folderMentionable,
        nestedFileMentionable,
      ])
      currentMentionables = mentionables
      hookResult = useMentionableHandlers({
        app,
        editorRef,
        mentionables,
        setMentionables,
      })
      return null
    }

    act(() => {
      root.render(<Harness />)
    })

    // Obsidian mutates folder and descendant paths in place before emitting 'rename'
    renamedFolder.name = 'guides'
    renamedFolder.path = 'guides'
    nestedFile.path = 'guides/guide.md'

    act(() => {
      vaultListeners.get('rename')?.forEach((cb) => cb(renamedFolder, 'docs'))
    })

    expect(folderNode.setMentionable).toHaveBeenCalledWith('guides', {
      type: 'folder',
      folder: 'guides',
    })
    expect(nestedNode.setMentionable).toHaveBeenCalledWith('guide.md', {
      type: 'file',
      file: 'guides/guide.md',
    })

    act(() => {
      hookResult.handleMentionableDelete(currentMentionables[0])
    })

    expect(folderNode.remove).toHaveBeenCalledTimes(1)
    expect(nestedNode.remove).not.toHaveBeenCalled()
    expect(currentMentionables).toHaveLength(1)
  })

  it('preserves explicit current-file exclusion across vault rename and delete events', () => {
    const vaultListeners = new Map<string, Set<(...args: unknown[]) => void>>()
    const app = {
      vault: {
        getFileByPath: () => null,
        getFolderByPath: () => null,
        on: jest.fn(
          (event: string, cb: (...args: unknown[]) => void): EventRef => {
            if (!vaultListeners.has(event)) {
              vaultListeners.set(event, new Set())
            }
            vaultListeners.get(event)?.add(cb)
            return { event, cb }
          },
        ),
        offref: jest.fn(),
      },
    } as unknown as App

    const activeFile = {
      name: 'active.md',
      path: 'notes/active.md',
    } as TFile
    const keptFile = {
      name: 'kept.md',
      path: 'notes/kept.md',
    } as TFile

    const currentFileMentionable: MentionableCurrentFile = {
      type: 'current-file',
      file: activeFile,
    }
    const keptMentionable: MentionableFile = {
      type: 'file',
      file: keptFile,
    }

    mockNodesOfType.mockReturnValue([])
    const editor = {
      read: (cb: () => unknown) => cb(),
      update: (cb: () => void) => cb(),
    } as unknown as LexicalEditor

    let currentMentionables: Mentionable[] = []
    let hookResult!: ReturnType<typeof useMentionableHandlers>

    function Harness() {
      const editorRef = useRef<LexicalEditor | null>(editor)
      const [mentionables, setMentionables] = useState<Mentionable[]>([
        currentFileMentionable,
        keptMentionable,
      ])
      currentMentionables = mentionables
      hookResult = useMentionableHandlers({
        app,
        editorRef,
        mentionables,
        setMentionables,
      })
      return null
    }

    act(() => {
      root.render(<Harness />)
    })

    // User explicitly removes current-file
    act(() => {
      hookResult.handleMentionableDelete(currentFileMentionable)
    })
    expect(currentMentionables).toEqual([keptMentionable])

    // Renaming the excluded active file must not re-attach it
    activeFile.name = 'active-renamed.md'
    activeFile.path = 'notes/active-renamed.md'
    act(() => {
      vaultListeners
        .get('rename')
        ?.forEach((cb) => cb(activeFile, 'notes/active.md'))
    })
    expect(currentMentionables).toEqual([keptMentionable])

    // Deleting the excluded active file must also keep only the remaining attachment
    act(() => {
      vaultListeners.get('delete')?.forEach((cb) => cb(activeFile))
    })
    expect(currentMentionables).toEqual([keptMentionable])
  })
})
