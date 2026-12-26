import {
  $createParagraphNode,
  $createTextNode,
  $getRoot,
  SerializedEditorState,
  createEditor,
} from 'lexical'
import { App, Notice } from 'obsidian'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

import {
  $createMentionNode,
  MentionNode,
} from '../chat-view/chat-input/plugins/mention/MentionNode'

import {
  TemplateFormComponent,
  getTemplateSaveErrorMessage,
  hasTemplateContent,
  hydrateTemplateEditor,
  isTemplateSubmitShortcut,
} from './TemplateFormModal'

const mockCreateTemplate = jest.fn()
const mockUpdateTemplate = jest.fn()
const mockFindById = jest.fn()

let lastLexicalProps: Record<string, unknown> | null = null
let lastSaveButtonProps: { onClick?: () => void | Promise<void> } | null = null

jest.mock('../../contexts/app-context', () => ({
  AppProvider: ({ children }: { children?: React.ReactNode }) => (
    <div>{children}</div>
  ),
}))

jest.mock('../../database/json/template/TemplateManager', () => ({
  TemplateManager: jest.fn().mockImplementation(() => ({
    createTemplate: mockCreateTemplate,
    updateTemplate: mockUpdateTemplate,
    findById: mockFindById,
  })),
}))

jest.mock('../chat-view/chat-input/LexicalContentEditable', () => ({
  __esModule: true,
  default: (props: Record<string, unknown>) => {
    lastLexicalProps = props
    return <div data-testid="lexical-editor" />
  },
}))

jest.mock('../common/ObsidianSetting', () => ({
  ObsidianSetting: ({ children }: { children?: React.ReactNode }) => (
    <div>{children}</div>
  ),
}))

jest.mock('../common/ObsidianTextInput', () => ({
  ObsidianTextInput: () => <input />,
}))

jest.mock('../common/ObsidianButton', () => ({
  ObsidianButton: (props: {
    text?: string
    onClick?: () => void | Promise<void>
  }) => {
    if (props.text === 'Save') {
      lastSaveButtonProps = props
    }
    return <button>{props.text}</button>
  },
}))

jest.mock('../common/ReactModal', () => ({
  ReactModal: class {},
}))

function createEditorStateFromUpdater(
  updater: () => void,
): SerializedEditorState {
  const editor = createEditor({ nodes: [MentionNode] })
  editor.update(updater, { discrete: true })
  return editor.toJSON().editorState
}

describe('TemplateFormModal helpers', () => {
  describe('hasTemplateContent', () => {
    it('returns false for an empty Lexical editor with an empty paragraph', () => {
      const state = createEditorStateFromUpdater(() => {
        $getRoot().append($createParagraphNode())
      })
      expect(hasTemplateContent(state)).toBe(false)
    })

    it('returns false for whitespace-only content across paragraphs', () => {
      const state = createEditorStateFromUpdater(() => {
        const p1 = $createParagraphNode()
        p1.append($createTextNode('   \t  '))
        const p2 = $createParagraphNode()
        p2.append($createTextNode('  \n  '))
        $getRoot().append(p1, p2)
      })
      expect(hasTemplateContent(state)).toBe(false)
    })

    it('returns true for non-empty text content', () => {
      const state = createEditorStateFromUpdater(() => {
        const p = $createParagraphNode()
        p.append($createTextNode('Summarize this note'))
        $getRoot().append(p)
      })
      expect(hasTemplateContent(state)).toBe(true)
    })

    it('returns true for a mention-only template', () => {
      const state = createEditorStateFromUpdater(() => {
        const p = $createParagraphNode()
        p.append(
          $createMentionNode('note.md', {
            type: 'file',
            file: 'note.md',
          }),
        )
        $getRoot().append(p)
      })
      expect(hasTemplateContent(state)).toBe(true)
    })

    it('returns true for a mention node even if its serialized text is blank', () => {
      const state: SerializedEditorState = {
        root: {
          type: 'root',
          version: 1,
          direction: null,
          format: '',
          indent: 0,
          children: [
            {
              type: 'paragraph',
              version: 1,
              direction: null,
              format: '',
              indent: 0,
              textFormat: 0,
              children: [
                {
                  type: 'mention',
                  version: 1,
                  text: '   ',
                },
              ],
            } as unknown as SerializedEditorState['root']['children'][number],
          ],
        },
      }
      expect(hasTemplateContent(state)).toBe(true)
    })
  })

  describe('isTemplateSubmitShortcut', () => {
    it('rejects bare Enter and Shift+Enter', () => {
      expect(
        isTemplateSubmitShortcut(
          {
            key: 'Enter',
            metaKey: false,
            ctrlKey: false,
            shiftKey: false,
            altKey: false,
          },
          true,
        ),
      ).toBe(false)
      expect(
        isTemplateSubmitShortcut(
          {
            key: 'Enter',
            metaKey: false,
            ctrlKey: false,
            shiftKey: true,
            altKey: false,
          },
          false,
        ),
      ).toBe(false)
    })

    it('accepts Cmd+Enter on macOS and rejects Ctrl+Enter on macOS', () => {
      expect(
        isTemplateSubmitShortcut(
          {
            key: 'Enter',
            metaKey: true,
            ctrlKey: false,
            shiftKey: false,
            altKey: false,
          },
          true,
        ),
      ).toBe(true)
      expect(
        isTemplateSubmitShortcut(
          {
            key: 'Enter',
            metaKey: false,
            ctrlKey: true,
            shiftKey: false,
            altKey: false,
          },
          true,
        ),
      ).toBe(false)
    })

    it('accepts Ctrl+Enter on non-macOS and rejects Cmd+Enter on non-macOS', () => {
      expect(
        isTemplateSubmitShortcut(
          {
            key: 'Enter',
            metaKey: false,
            ctrlKey: true,
            shiftKey: false,
            altKey: false,
          },
          false,
        ),
      ).toBe(true)
      expect(
        isTemplateSubmitShortcut(
          {
            key: 'Enter',
            metaKey: true,
            ctrlKey: false,
            shiftKey: false,
            altKey: false,
          },
          false,
        ),
      ).toBe(false)
    })

    it('ignores IME composing events and extra modifiers', () => {
      expect(
        isTemplateSubmitShortcut(
          {
            key: 'Enter',
            metaKey: true,
            ctrlKey: false,
            shiftKey: false,
            altKey: false,
            isComposing: true,
          },
          true,
        ),
      ).toBe(false)
      expect(
        isTemplateSubmitShortcut(
          {
            key: 'Enter',
            metaKey: true,
            ctrlKey: false,
            shiftKey: true,
            altKey: false,
          },
          true,
        ),
      ).toBe(false)
    })
  })

  describe('getTemplateSaveErrorMessage', () => {
    it('returns creation error when templateId is undefined', () => {
      expect(getTemplateSaveErrorMessage(undefined)).toBe(
        'Failed to create template',
      )
    })

    it('returns update error when templateId is defined', () => {
      expect(getTemplateSaveErrorMessage('tpl-123')).toBe(
        'Failed to update template',
      )
    })
  })

  describe('hydrateTemplateEditor', () => {
    it('clears the initial empty paragraph before inserting saved paragraphs', async () => {
      const sourceEditor = createEditor({ nodes: [MentionNode] })
      sourceEditor.update(
        () => {
          const p1 = $createParagraphNode()
          p1.append($createTextNode('First paragraph'))
          const p2 = $createParagraphNode()
          p2.append($createTextNode('Second paragraph'))
          $getRoot().append(p1, p2)
        },
        { discrete: true },
      )
      const savedNodes = sourceEditor.toJSON().editorState.root.children

      const editEditor = createEditor({ nodes: [MentionNode] })
      editEditor.update(
        () => {
          $getRoot().append($createParagraphNode())
        },
        { discrete: true },
      )

      hydrateTemplateEditor(editEditor, savedNodes)
      await Promise.resolve()

      const hydratedChildren = editEditor.toJSON().editorState.root.children
      expect(hydratedChildren).toHaveLength(2)
      expect(
        hydratedChildren.map(
          (p) => (p as { children?: { text?: string }[] }).children?.[0]?.text,
        ),
      ).toEqual(['First paragraph', 'Second paragraph'])
    })

    it('handles empty legacy template nodes without throwing', async () => {
      const editEditor = createEditor({ nodes: [MentionNode] })
      editEditor.update(
        () => {
          $getRoot().append($createParagraphNode())
        },
        { discrete: true },
      )

      expect(() => hydrateTemplateEditor(editEditor, [])).not.toThrow()
      await Promise.resolve()

      expect(editEditor.toJSON().editorState.root.children).toHaveLength(0)
    })

    it('preserves an in-progress text draft when late template hydration runs', async () => {
      const sourceEditor = createEditor({ nodes: [MentionNode] })
      sourceEditor.update(
        () => {
          const p = $createParagraphNode()
          p.append($createTextNode('Loaded template content'))
          $getRoot().append(p)
        },
        { discrete: true },
      )
      const savedNodes = sourceEditor.toJSON().editorState.root.children

      const editEditor = createEditor({ nodes: [MentionNode] })
      editEditor.update(
        () => {
          const p = $createParagraphNode()
          p.append($createTextNode('User typed draft'))
          $getRoot().append(p)
        },
        { discrete: true },
      )

      hydrateTemplateEditor(editEditor, savedNodes)
      await Promise.resolve()

      const children = editEditor.toJSON().editorState.root.children
      expect(children).toHaveLength(1)
      expect(
        (children[0] as { children?: { text?: string }[] }).children?.[0]?.text,
      ).toBe('User typed draft')
    })

    it('preserves an in-progress mention draft when late template hydration runs', async () => {
      const sourceEditor = createEditor({ nodes: [MentionNode] })
      sourceEditor.update(
        () => {
          const p = $createParagraphNode()
          p.append($createTextNode('Loaded template content'))
          $getRoot().append(p)
        },
        { discrete: true },
      )
      const savedNodes = sourceEditor.toJSON().editorState.root.children

      const editEditor = createEditor({ nodes: [MentionNode] })
      editEditor.update(
        () => {
          const p = $createParagraphNode()
          p.append(
            $createMentionNode('draft.md', {
              type: 'file',
              file: 'draft.md',
            }),
          )
          $getRoot().append(p)
        },
        { discrete: true },
      )

      hydrateTemplateEditor(editEditor, savedNodes)
      await Promise.resolve()

      const children = editEditor.toJSON().editorState.root.children as {
        children?: { type?: string; mentionName?: string }[]
      }[]
      expect(children).toHaveLength(1)
      expect(children[0].children?.[0]).toMatchObject({
        type: 'mention',
        mentionName: 'draft.md',
      })
    })

    it('preserves whitespace and multi-paragraph drafts when late template hydration runs', async () => {
      const sourceEditor = createEditor({ nodes: [MentionNode] })
      sourceEditor.update(
        () => {
          const p = $createParagraphNode()
          p.append($createTextNode('Loaded template content'))
          $getRoot().append(p)
        },
        { discrete: true },
      )
      const savedNodes = sourceEditor.toJSON().editorState.root.children

      const whitespaceEditor = createEditor({ nodes: [MentionNode] })
      whitespaceEditor.update(
        () => {
          const p = $createParagraphNode()
          p.append($createTextNode('   '))
          $getRoot().append(p)
        },
        { discrete: true },
      )

      hydrateTemplateEditor(whitespaceEditor, savedNodes)
      await Promise.resolve()

      expect(
        (
          whitespaceEditor.toJSON().editorState.root.children[0] as {
            children?: { text?: string }[]
          }
        ).children?.[0]?.text,
      ).toBe('   ')

      const multiParagraphEditor = createEditor({ nodes: [MentionNode] })
      multiParagraphEditor.update(
        () => {
          $getRoot().append($createParagraphNode(), $createParagraphNode())
        },
        { discrete: true },
      )

      hydrateTemplateEditor(multiParagraphEditor, savedNodes)
      await Promise.resolve()

      expect(
        multiParagraphEditor.toJSON().editorState.root.children,
      ).toHaveLength(2)
    })
  })
})

describe('TemplateFormComponent', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    lastLexicalProps = null
    lastSaveButtonProps = null
  })

  it('does not pass onEnter to LexicalContentEditable', () => {
    renderToStaticMarkup(
      <TemplateFormComponent app={{} as App} onClose={jest.fn()} />,
    )

    expect(lastLexicalProps).not.toBeNull()
    expect(lastLexicalProps?.onEnter).toBeUndefined()
  })

  it('skips createTemplate and shows notice when editor content is empty', async () => {
    renderToStaticMarkup(
      <TemplateFormComponent app={{} as App} onClose={jest.fn()} />,
    )

    const editor = createEditor({ nodes: [MentionNode] })
    editor.update(
      () => {
        $getRoot().append($createParagraphNode())
      },
      { discrete: true },
    )
    const editorRef = lastLexicalProps?.editorRef as {
      current: ReturnType<typeof createEditor> | null
    }
    editorRef.current = editor

    await lastSaveButtonProps?.onClick?.()

    expect(Notice).toHaveBeenCalledWith(
      'Please enter a content for your template',
    )
    expect(mockCreateTemplate).not.toHaveBeenCalled()
    expect(mockUpdateTemplate).not.toHaveBeenCalled()
  })
})
