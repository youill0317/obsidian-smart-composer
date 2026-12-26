import {
  $createParagraphNode,
  $createTextNode,
  $getRoot,
  LexicalEditor,
  createEditor,
} from 'lexical'
import { act } from 'react'
import { createRoot } from 'react-dom/client'

import { Template } from '../../../../../database/json/template/types'

import TemplatePlugin, {
  isTriggerAtStartOfEditor,
  matchesCompactCommand,
} from './TemplatePlugin'

let activeMockEditor: LexicalEditor | null = null
let capturedTriggerFn:
  | ((
      text: string,
      editor: LexicalEditor,
    ) => {
      leadOffset: number
      matchingString: string
      replaceableString: string
    } | null)
  | null = null
let capturedOnQueryChange: ((query: string | null) => void) | null = null
let capturedOptions: { key: string; name: string; kind: string }[] = []

const mockTemplates: Template[] = [
  {
    schemaVersion: 1,
    id: 'tpl-1',
    name: 'Code Review',
    content: { nodes: [] },
    createdAt: 0,
    updatedAt: 0,
  },
]
const mockSearchTemplates = jest.fn(async () => mockTemplates)

jest.mock('@lexical/react/LexicalComposerContext', () => ({
  useLexicalComposerContext: () => [activeMockEditor],
}))

jest.mock('../../../../../hooks/useJsonManagers', () => ({
  useTemplateManager: () => ({
    searchTemplates: mockSearchTemplates,
  }),
}))

jest.mock('../typeahead-menu/LexicalTypeaheadMenuPlugin', () => {
  const actual = jest.requireActual<
    typeof import('../typeahead-menu/LexicalTypeaheadMenuPlugin')
  >('../typeahead-menu/LexicalTypeaheadMenuPlugin')
  return {
    useBasicTypeaheadTriggerMatch: actual.useBasicTypeaheadTriggerMatch,
    LexicalTypeaheadMenuPlugin: ({
      triggerFn,
      onQueryChange,
      options,
    }: {
      triggerFn: typeof capturedTriggerFn
      onQueryChange: typeof capturedOnQueryChange
      options: typeof capturedOptions
    }) => {
      capturedTriggerFn = triggerFn
      capturedOnQueryChange = onQueryChange
      capturedOptions = options
      return null
    },
  }
})

class NodeShim {
  nodeType: number
  nodeName: string
  tagName?: string
  childNodes: NodeShim[] = []
  parentNode: NodeShim | null = null
  ownerDocument: DocumentShim | null = null

  constructor(nodeType: number, nodeName: string) {
    this.nodeType = nodeType
    this.nodeName = nodeName
  }

  appendChild(child: NodeShim) {
    child.parentNode = this
    this.childNodes.push(child)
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
  documentElement: NodeShim
  body: NodeShim
  activeElement: NodeShim
  defaultView: typeof globalThis

  constructor() {
    super(9, '#document')
    this.documentElement = new NodeShim(1, 'HTML')
    this.body = new NodeShim(1, 'BODY')
    this.documentElement.ownerDocument = this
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

  createElementNS(_ns: string, tag: string) {
    return this.createElement(tag)
  }

  createTextNode() {
    const t = new NodeShim(3, '#text')
    t.ownerDocument = this
    return t
  }

  createComment() {
    const c = new NodeShim(8, '#comment')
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

function setEditorParagraphs(editor: LexicalEditor, paragraphs: string[]) {
  editor.update(
    () => {
      const root = $getRoot()
      root.clear()
      paragraphs.forEach((text, index) => {
        const p = $createParagraphNode()
        const textNode = $createTextNode(text)
        p.append(textNode)
        root.append(p)
        if (index === paragraphs.length - 1) {
          textNode.selectEnd()
        }
      })
    },
    { discrete: true },
  )
}

describe('TemplatePlugin', () => {
  beforeEach(() => {
    capturedTriggerFn = null
    capturedOnQueryChange = null
    capturedOptions = []
    mockSearchTemplates.mockClear()
  })

  describe('matchesCompactCommand', () => {
    it('matches empty query and prefixes of compact case-insensitively', () => {
      expect(matchesCompactCommand('')).toBe(true)
      expect(matchesCompactCommand('c')).toBe(true)
      expect(matchesCompactCommand('COM')).toBe(true)
      expect(matchesCompactCommand('compact')).toBe(true)
      expect(matchesCompactCommand('other')).toBe(false)
      expect(matchesCompactCommand(null)).toBe(false)
    })
  })

  describe('isTriggerAtStartOfEditor', () => {
    it('returns true for slash at start of trimmed text across paragraphs', () => {
      const editor = createEditor({ namespace: 'test', onError: () => {} })

      setEditorParagraphs(editor, ['/com'])
      editor.getEditorState().read(() => {
        const textNode = $getRoot().getAllTextNodes()[0]
        expect(isTriggerAtStartOfEditor(textNode, 0)).toBe(true)
      })

      setEditorParagraphs(editor, ['   /com'])
      editor.getEditorState().read(() => {
        const textNode = $getRoot().getAllTextNodes()[0]
        expect(isTriggerAtStartOfEditor(textNode, 3)).toBe(true)
      })

      setEditorParagraphs(editor, ['   ', '  /com'])
      editor.getEditorState().read(() => {
        const textNode = $getRoot().getAllTextNodes()[1]
        expect(isTriggerAtStartOfEditor(textNode, 2)).toBe(true)
      })
    })

    it('returns false when non-whitespace text precedes the trigger', () => {
      const editor = createEditor({ namespace: 'test', onError: () => {} })

      setEditorParagraphs(editor, ['hello /com'])
      editor.getEditorState().read(() => {
        const textNode = $getRoot().getAllTextNodes()[0]
        expect(isTriggerAtStartOfEditor(textNode, 6)).toBe(false)
      })

      setEditorParagraphs(editor, ['hello', '/com'])
      editor.getEditorState().read(() => {
        const textNode = $getRoot().getAllTextNodes()[1]
        expect(isTriggerAtStartOfEditor(textNode, 0)).toBe(false)
      })

      setEditorParagraphs(editor, ['(/com'])
      editor.getEditorState().read(() => {
        const textNode = $getRoot().getAllTextNodes()[0]
        expect(isTriggerAtStartOfEditor(textNode, 1)).toBe(false)
      })
    })
  })

  it('lists /compact only when enableCompactCommand is true and trigger is at start of trimmed text', async () => {
    const doc = installDomShim()
    const container = doc.createElement('div')
    const root = createRoot(container as unknown as Element)
    const editor = createEditor({ namespace: 'test', onError: () => {} })
    activeMockEditor = editor

    // 1. Disabled by default: omits /compact even at start of editor, keeps templates
    act(() => {
      root.render(<TemplatePlugin />)
    })

    setEditorParagraphs(editor, ['/'])
    await act(async () => {
      editor.getEditorState().read(() => {
        const match = capturedTriggerFn?.('/', editor)
        expect(match).not.toBeNull()
        capturedOnQueryChange?.(match ? match.matchingString : null)
      })
      await Promise.resolve()
    })

    expect(capturedOptions.map((o) => o.name)).toEqual(['Code Review'])

    // 2. Enabled in ChatUserInput: includes /compact at start of editor
    act(() => {
      root.render(<TemplatePlugin enableCompactCommand />)
    })

    setEditorParagraphs(editor, ['  /com'])
    await act(async () => {
      editor.getEditorState().read(() => {
        const match = capturedTriggerFn?.('  /com', editor)
        expect(match).not.toBeNull()
        capturedOnQueryChange?.(match ? match.matchingString : null)
      })
      await Promise.resolve()
    })

    expect(capturedOptions.map((o) => o.name)).toEqual([
      '/compact',
      'Code Review',
    ])

    // 3. Enabled in ChatUserInput, but mid-sentence: omits /compact, keeps templates
    setEditorParagraphs(editor, ['please /com'])
    await act(async () => {
      editor.getEditorState().read(() => {
        const match = capturedTriggerFn?.('please /com', editor)
        expect(match).not.toBeNull()
        capturedOnQueryChange?.(match ? match.matchingString : null)
      })
      await Promise.resolve()
    })

    expect(capturedOptions.map((o) => o.name)).toEqual(['Code Review'])

    // 4. Enabled in ChatUserInput, second paragraph after non-empty first paragraph: omits /compact
    setEditorParagraphs(editor, ['first line', '/com'])
    await act(async () => {
      editor.getEditorState().read(() => {
        const match = capturedTriggerFn?.('/com', editor)
        expect(match).not.toBeNull()
        capturedOnQueryChange?.(match ? match.matchingString : null)
      })
      await Promise.resolve()
    })

    expect(capturedOptions.map((o) => o.name)).toEqual(['Code Review'])

    act(() => {
      root.unmount()
    })
  })
})
