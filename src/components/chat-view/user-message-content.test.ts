import { SerializedEditorState } from 'lexical'

import {
  extractUserMessageParagraphs,
  userMessageToPlainText,
} from './user-message-content'

const makeEditorState = (
  children: Record<string, unknown>[],
): SerializedEditorState =>
  ({
    root: {
      type: 'root',
      version: 1,
      children,
      direction: null,
      format: '',
      indent: 0,
    },
  }) as unknown as SerializedEditorState

describe('user-message-content', () => {
  it('handles null editor state', () => {
    expect(extractUserMessageParagraphs(null)).toEqual([])
    expect(userMessageToPlainText(null)).toBe('')
  })

  it('extracts paragraphs, mentions, and linebreaks in order', () => {
    const state = makeEditorState([
      {
        type: 'paragraph',
        version: 1,
        children: [
          { type: 'text', version: 1, text: 'Summarize ' },
          {
            type: 'mention',
            version: 1,
            text: '@Project Plan.md',
            mentionName: 'Project Plan.md',
          },
          { type: 'linebreak', version: 1 },
          { type: 'text', version: 1, text: 'and flag blockers.' },
        ],
      },
      {
        type: 'paragraph',
        version: 1,
        children: [{ type: 'text', version: 1, text: 'Keep it brief.' }],
      },
    ])

    expect(extractUserMessageParagraphs(state)).toEqual([
      [
        { type: 'text', text: 'Summarize ' },
        { type: 'mention', text: '@Project Plan.md' },
        { type: 'linebreak' },
        { type: 'text', text: 'and flag blockers.' },
      ],
      [{ type: 'text', text: 'Keep it brief.' }],
    ])

    expect(userMessageToPlainText(state)).toBe(
      'Summarize @Project Plan.md\nand flag blockers.\nKeep it brief.',
    )
  })
})
