import {
  $createParagraphNode,
  $createTextNode,
  $getRoot,
  $getSelection,
  $isParagraphNode,
  $isRangeSelection,
  createEditor,
} from 'lexical'

import { $createMentionNode, MentionNode } from './MentionNode'

it('discards inline styles from stored mentions', () => {
  const editor = createEditor({ nodes: [MentionNode] })
  let style: string | undefined
  editor.update(
    () => {
      const node = MentionNode.importJSON({
        type: 'mention',
        version: 1,
        text: '@note',
        mentionName: 'note',
        mentionable: { type: 'file', file: 'note.md' },
        format: 0,
        detail: 0,
        mode: 'token',
        style: 'position:fixed;inset:0',
      })
      style = node.getStyle()
    },
    { discrete: true },
  )
  expect(style).toBe('')
})

it('updates text, mentionName, and serialized mentionable in place while preserving cursor position', () => {
  const editor = createEditor({ nodes: [MentionNode] })
  let mentionKey = ''
  let trailingTextKey = ''

  editor.update(
    () => {
      const paragraph = $createParagraphNode()
      const mentionNode = $createMentionNode('old-name.md', {
        type: 'file',
        file: 'notes/old-name.md',
      })
      const trailingText = $createTextNode(' summarize this')
      paragraph.append(mentionNode, trailingText)
      $getRoot().append(paragraph)
      trailingText.select(5, 5)
      mentionKey = mentionNode.getKey()
      trailingTextKey = trailingText.getKey()

      mentionNode.setMentionable('new-name.md', {
        type: 'file',
        file: 'notes/new-name.md',
      })
    },
    { discrete: true },
  )

  editor.read(() => {
    const paragraph = $getRoot().getFirstChild()
    if (!$isParagraphNode(paragraph)) {
      throw new Error('Expected paragraph node')
    }
    const updatedNode = paragraph.getFirstChild()
    expect(updatedNode).toBeInstanceOf(MentionNode)
    if (!(updatedNode instanceof MentionNode)) return

    expect(updatedNode.getKey()).toBe(mentionKey)
    expect(updatedNode.getTextContent()).toBe('@new-name.md')
    expect(updatedNode.getMentionName()).toBe('new-name.md')
    expect(updatedNode.getMentionable()).toEqual({
      type: 'file',
      file: 'notes/new-name.md',
    })
    expect(updatedNode.exportJSON()).toMatchObject({
      text: '@new-name.md',
      mentionName: 'new-name.md',
      mentionable: { type: 'file', file: 'notes/new-name.md' },
    })

    const selection = $getSelection()
    expect($isRangeSelection(selection)).toBe(true)
    if ($isRangeSelection(selection)) {
      expect(selection.anchor.key).toBe(trailingTextKey)
      expect(selection.anchor.offset).toBe(5)
      expect(selection.focus.key).toBe(trailingTextKey)
      expect(selection.focus.offset).toBe(5)
    }
  })
})
