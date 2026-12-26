import {
  $createParagraphNode,
  $createTextNode,
  $getRoot,
  $getSelection,
  $isElementNode,
  $isRangeSelection,
  $isTextNode,
  SerializedLexicalNode,
  TextNode,
  createEditor,
} from 'lexical'

jest.mock('../../../../../hooks/useJsonManagers', () => ({
  useTemplateManager: jest.fn(),
}))

import { insertTemplateNodes } from './TemplatePlugin'

function getFirstTextNode(): TextNode {
  const firstChild = $getRoot().getFirstChild()
  if (!$isElementNode(firstChild)) {
    throw new Error('Expected first root child to be an element node')
  }
  const textNode = firstChild.getFirstChild()
  if (!$isTextNode(textNode)) {
    throw new Error('Expected first paragraph child to be a text node')
  }
  return textNode
}

function makeSerializedParagraphs(lines: string[]): SerializedLexicalNode[] {
  const editor = createEditor()
  editor.update(
    () => {
      const root = $getRoot()
      for (const line of lines) {
        const p = $createParagraphNode()
        if (line.length > 0) {
          p.append($createTextNode(line))
        }
        root.append(p)
      }
    },
    { discrete: true },
  )
  return editor.toJSON().editorState.root.children
}

function getParagraphTexts(editor: ReturnType<typeof createEditor>): {
  types: string[]
  nestedParagraphs: boolean
  texts: string[]
} {
  const children = editor.toJSON().editorState.root.children as {
    type: string
    children?: { type: string; text?: string }[]
  }[]
  const nestedParagraphs = children.some((p) =>
    (p.children ?? []).some((child) => child.type === 'paragraph'),
  )
  const texts = children.map((p) =>
    (p.children ?? []).map((child) => child.text ?? '').join(''),
  )
  return {
    types: children.map((p) => p.type),
    nestedParagraphs,
    texts,
  }
}

describe('insertTemplateNodes', () => {
  it('inserts a single-line template and removes trigger text without nesting paragraphs', () => {
    const editor = createEditor()
    const closeMenu = jest.fn()

    editor.update(
      () => {
        const p = $createParagraphNode()
        const trigger = $createTextNode('/hello')
        p.append(trigger)
        $getRoot().append(p)
        trigger.selectEnd()
      },
      { discrete: true },
    )

    const templateNodes = makeSerializedParagraphs(['Hello world'])

    editor.update(
      () => {
        const trigger = getFirstTextNode()
        insertTemplateNodes(editor, templateNodes, trigger, closeMenu)
      },
      { discrete: true },
    )

    const result = getParagraphTexts(editor)
    expect(result.nestedParagraphs).toBe(false)
    expect(result.types).toEqual(['paragraph'])
    expect(result.texts).toEqual(['Hello world'])
    expect(closeMenu).toHaveBeenCalledTimes(1)
  })

  it('inserts a multi-paragraph template cleanly after prefix text with cursor at end', () => {
    const editor = createEditor()
    const closeMenu = jest.fn()

    editor.update(
      () => {
        const p = $createParagraphNode()
        const text = $createTextNode('Prefix /multi')
        p.append(text)
        $getRoot().append(p)
        text.selectEnd()
      },
      { discrete: true },
    )

    const templateNodes = makeSerializedParagraphs(['Line 1', 'Line 2'])
    let cursorText: string | null = null
    let cursorOffset: number | null = null

    editor.update(
      () => {
        const textNode = getFirstTextNode()
        const [, nodeToRemove] = textNode.splitText(7)
        insertTemplateNodes(editor, templateNodes, nodeToRemove, closeMenu)
      },
      { discrete: true },
    )

    editor.getEditorState().read(() => {
      const selection = $getSelection()
      if ($isRangeSelection(selection)) {
        cursorText = selection.anchor.getNode().getTextContent()
        cursorOffset = selection.anchor.offset
      }
    })

    const result = getParagraphTexts(editor)
    expect(result.nestedParagraphs).toBe(false)
    expect(result.types).toEqual(['paragraph', 'paragraph'])
    expect(result.texts).toEqual(['Prefix Line 1', 'Line 2'])
    expect(cursorText).toBe('Line 2')
    expect(cursorOffset).toBe(6)
    expect(closeMenu).toHaveBeenCalledTimes(1)
  })

  it('removes trigger text and closes menu without throwing when template has empty nodes', () => {
    const editor = createEditor()
    const closeMenu = jest.fn()

    editor.update(
      () => {
        const p = $createParagraphNode()
        const text = $createTextNode('Prefix /empty')
        p.append(text)
        $getRoot().append(p)
        text.selectEnd()
      },
      { discrete: true },
    )

    expect(() => {
      editor.update(
        () => {
          const textNode = getFirstTextNode()
          const [, nodeToRemove] = textNode.splitText(7)
          insertTemplateNodes(editor, [], nodeToRemove, closeMenu)
        },
        { discrete: true },
      )
    }).not.toThrow()

    const result = getParagraphTexts(editor)
    expect(result.nestedParagraphs).toBe(false)
    expect(result.texts).toEqual(['Prefix '])
    expect(closeMenu).toHaveBeenCalledTimes(1)
  })
})
