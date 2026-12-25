import { EditorState } from '@codemirror/state'

import {
  buildQuickAskMessages,
  formatQuickAskHandoffPrompt,
  mapAnchorThroughChanges,
} from './quickAskTypes'

describe('mapAnchorThroughChanges', () => {
  it('shifts a selection anchor when text is inserted before it', () => {
    const state = EditorState.create({ doc: 'Hello world' })
    const tr = state.update({ changes: { from: 0, insert: 'Prefix: ' } })

    const mapped = mapAnchorThroughChanges(
      { from: 6, to: 11, hasSelection: true },
      (pos, assoc) => tr.changes.mapPos(pos, assoc),
    )

    expect(mapped).toEqual({ from: 14, to: 19, hasSelection: true })
    expect(tr.state.doc.sliceString(mapped.from, mapped.to)).toBe('world')
  })

  it('keeps selection end fixed when text is inserted immediately after it', () => {
    const state = EditorState.create({ doc: 'Hello world' })
    const tr = state.update({ changes: { from: 11, insert: '!' } })

    const mapped = mapAnchorThroughChanges(
      { from: 6, to: 11, hasSelection: true },
      (pos, assoc) => tr.changes.mapPos(pos, assoc),
    )

    expect(mapped).toEqual({ from: 6, to: 11, hasSelection: true })
    expect(tr.state.doc.sliceString(mapped.from, mapped.to)).toBe('world')
  })

  it('expands selection anchor when text is inserted inside it', () => {
    const state = EditorState.create({ doc: 'Hello world' })
    const tr = state.update({ changes: { from: 8, insert: 'XX' } })

    const mapped = mapAnchorThroughChanges(
      { from: 6, to: 11, hasSelection: true },
      (pos, assoc) => tr.changes.mapPos(pos, assoc),
    )

    expect(mapped).toEqual({ from: 6, to: 13, hasSelection: true })
    expect(tr.state.doc.sliceString(mapped.from, mapped.to)).toBe('woXXrld')
  })

  it('clamps selection anchor safely when the selected range is deleted', () => {
    const state = EditorState.create({ doc: 'Hello world!' })
    const tr = state.update({ changes: { from: 5, to: 12 } })

    const mapped = mapAnchorThroughChanges(
      { from: 6, to: 11, hasSelection: true },
      (pos, assoc) => tr.changes.mapPos(pos, assoc),
    )

    expect(mapped).toEqual({ from: 5, to: 5, hasSelection: true })
  })

  it('tracks a cursor anchor when text is inserted before it', () => {
    const state = EditorState.create({ doc: 'Line one\nLine two' })
    const tr = state.update({ changes: { from: 0, insert: 'Intro\n' } })

    const mapped = mapAnchorThroughChanges(
      { from: 9, to: 9, hasSelection: false },
      (pos, assoc) => tr.changes.mapPos(pos, assoc),
    )

    expect(mapped).toEqual({ from: 15, to: 15, hasSelection: false })
  })
})

describe('buildQuickAskMessages', () => {
  it('attaches selected text only to the first user turn and preserves follow-ups', () => {
    const messages = buildQuickAskMessages({
      selectedText: 'Original paragraph.',
      turns: [
        { role: 'user', content: 'Make this shorter.' },
        { role: 'assistant', content: 'Short paragraph.' },
        { role: 'user', content: 'Make it more formal.' },
      ],
      systemPrompt: 'Use British English.',
    })

    expect(messages).toHaveLength(4)
    expect(messages[0].role).toBe('system')
    expect(messages[0].content).toContain('Use British English.')
    expect(messages[1]).toEqual({
      role: 'user',
      content:
        '<selected_text>\nOriginal paragraph.\n</selected_text>\n\nMake this shorter.',
    })
    expect(messages[2]).toEqual({
      role: 'assistant',
      content: 'Short paragraph.',
    })
    expect(messages[3]).toEqual({
      role: 'user',
      content: 'Make it more formal.',
    })
  })
})

describe('formatQuickAskHandoffPrompt', () => {
  it('returns trimmed draft when there are no prior turns', () => {
    expect(formatQuickAskHandoffPrompt([], '  Explain this  ')).toBe(
      'Explain this',
    )
  })

  it('formats prior turns and draft prompt for sidebar chat handoff', () => {
    expect(
      formatQuickAskHandoffPrompt(
        [
          { role: 'user', content: 'Summarize' },
          { role: 'assistant', content: 'Summary text' },
        ],
        'Expand on point 2',
      ),
    ).toBe('Prompt: Summarize\n\nResponse:\nSummary text\n\nExpand on point 2')
  })
})
