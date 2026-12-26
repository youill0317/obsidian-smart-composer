import {
  SerializedElementNode,
  SerializedLexicalNode,
  SerializedTextNode,
} from 'lexical'
import { App, MarkdownView, TFile } from 'obsidian'

import { editorStateToPlainText } from '../../components/chat-view/chat-input/utils/editor-state-to-plain-text'

import {
  detectTemplateVariables,
  expandTemplateNodes,
  resolveTemplateVariables,
} from './resolveTemplateVariables'

function makeTextNode(text: string): SerializedTextNode {
  return {
    detail: 0,
    format: 0,
    mode: 'normal',
    style: '',
    text,
    type: 'text',
    version: 1,
  }
}

function makeParagraph(text: string): SerializedElementNode {
  return {
    children: [makeTextNode(text)],
    direction: 'ltr',
    format: '',
    indent: 0,
    type: 'paragraph',
    version: 1,
  }
}

function createMockFile(path: string, basename: string): TFile {
  const file = Object.create(TFile.prototype) as TFile
  Object.assign(file, {
    path,
    basename,
    name: `${basename}.md`,
    extension: 'md',
  })
  return file
}

function createMockMarkdownView(options: {
  file: TFile | null
  content: string
  selection?: string
  fromLine?: number
  toLine?: number
}): MarkdownView {
  const view = Object.create(MarkdownView.prototype) as MarkdownView
  const editor = {
    getSelection: jest.fn(() => options.selection ?? ''),
    getCursor: jest.fn((which: 'from' | 'to') => ({
      line: which === 'from' ? (options.fromLine ?? 0) : (options.toLine ?? 0),
      ch: 0,
    })),
    getValue: jest.fn(() => options.content),
  }
  Object.assign(view, {
    file: options.file,
    editor,
    getViewData: jest.fn(() => options.content),
  })
  return view
}

function createMockApp(options: {
  activeView?: MarkdownView | null
  activeFile?: TFile | null
  markdownLeaves?: { view: MarkdownView }[]
  cachedRead?: (file: TFile) => Promise<string>
}): App {
  return {
    workspace: {
      getActiveViewOfType: jest.fn(() => options.activeView ?? null),
      getActiveFile: jest.fn(() => options.activeFile ?? null),
      getLeavesOfType: jest.fn(() => options.markdownLeaves ?? []),
    },
    vault: {
      cachedRead: jest.fn(options.cachedRead ?? (async () => '')),
    },
  } as unknown as App
}

describe('resolveTemplateVariables', () => {
  it('detects standard and Copilot-compatible variable tokens', () => {
    const nodes: SerializedLexicalNode[] = [
      makeParagraph('{{title}} {{date}} {} {activeNote}'),
    ]
    expect(detectTemplateVariables(nodes)).toEqual({
      usesSelection: true,
      usesActiveNote: true,
      usesTitle: true,
      usesDate: true,
    })
  })

  it('expands all supported variables, preserves unknown tokens, and handles $ safely', async () => {
    const file = createMockFile('Notes/Project Plan.md', 'Project Plan')
    const noteContent = 'Line 1: $100 budget\nLine 2: details'
    const view = createMockMarkdownView({
      file,
      content: noteContent,
      selection: '$100 budget',
      fromLine: 0,
      toLine: 0,
    })
    const app = createMockApp({
      activeView: view,
      activeFile: file,
      markdownLeaves: [{ view }],
    })

    const originalNodes: SerializedLexicalNode[] = [
      makeParagraph(
        'Title: {{title}} | Date: {{date}} | Sel: {{selection}} / {} | Note: {{activeNote}} / {activeNote} | Keep: {{unknown}}',
      ),
    ]
    const originalSnapshot = JSON.stringify(originalNodes)

    const resolved = await resolveTemplateVariables(app, originalNodes, {
      now: new Date(2026, 11, 25),
    })

    // Does not mutate input nodes
    expect(JSON.stringify(originalNodes)).toBe(originalSnapshot)
    expect(resolved.noticeMessage).toBeNull()
    expect(resolved.selectedBlock).toEqual({
      content: 'Line 1: $100 budget',
      file,
      startLine: 1,
      endLine: 1,
    })
    expect(resolved.mentionables).toEqual([
      {
        type: 'block',
        content: 'Line 1: $100 budget',
        file,
        startLine: 1,
        endLine: 1,
      },
      {
        type: 'current-file',
        file,
      },
    ])

    const plainText = editorStateToPlainText(resolved.editorState)
    expect(plainText).toContain('Title: Project Plan')
    expect(plainText).toContain('Date: 2026-12-25')
    expect(plainText).toContain(
      'Sel: Line 1: $100 budget / Line 1: $100 budget',
    )
    expect(plainText).toContain(
      'Note: Line 1: $100 budget\nLine 2: details / Line 1: $100 budget\nLine 2: details',
    )
    expect(plainText).toContain('Keep: {{unknown}}')
  })

  it('splits multiline expansions into linebreak nodes inside paragraphs', () => {
    const nodes = [makeParagraph('Summary:\n{{selection}}')]
    const expanded = expandTemplateNodes(nodes, {
      selection: 'first line\nsecond line',
      activeNote: '',
      title: '',
      date: '2026-12-25',
    })
    const paragraph = expanded[0] as SerializedElementNode
    expect(paragraph.children.map((child) => child.type)).toEqual([
      'text',
      'linebreak',
      'text',
      'linebreak',
      'text',
    ])
  })

  it('replaces {{selection}} with empty text and returns a notice when nothing is selected', async () => {
    const file = createMockFile('Notes/Draft.md', 'Draft')
    const view = createMockMarkdownView({
      file,
      content: 'Some content',
      selection: '',
    })
    const app = createMockApp({
      activeView: view,
      activeFile: file,
      markdownLeaves: [{ view }],
    })

    const resolved = await resolveTemplateVariables(app, [
      makeParagraph('Rewrite: {{selection}}'),
    ])

    expect(editorStateToPlainText(resolved.editorState)).toBe('Rewrite: ')
    expect(resolved.mentionables).toEqual([])
    expect(resolved.selectedBlock).toBeUndefined()
    expect(resolved.noticeMessage).toBe('No text selected in the active note')
  })

  it('degrades safely without throwing when no Markdown editor or active note exists', async () => {
    const app = createMockApp({
      activeView: null,
      activeFile: null,
      markdownLeaves: [],
    })

    const resolved = await resolveTemplateVariables(
      app,
      [makeParagraph('Note {{title}} on {{date}}: {{selection}}')],
      { now: new Date(2026, 11, 25) },
    )

    expect(editorStateToPlainText(resolved.editorState)).toBe(
      'Note  on 2026-12-25: ',
    )
    expect(resolved.mentionables).toEqual([])
    expect(resolved.noticeMessage).toBe(
      'No active Markdown editor or selection found',
    )
  })
})
