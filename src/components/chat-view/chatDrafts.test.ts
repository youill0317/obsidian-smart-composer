import { SerializedEditorState } from 'lexical'

import { ChatUserMessage } from '../../types/chat'

import {
  clearConversationDraft,
  hasDraftContent,
  restoreConversationDraft,
  saveConversationDraft,
} from './chatDrafts'

function makeEditorState(text: string): SerializedEditorState {
  return {
    root: {
      type: 'root',
      version: 1,
      format: '',
      indent: 0,
      direction: 'ltr',
      children: [
        {
          type: 'paragraph',
          version: 1,
          format: '',
          indent: 0,
          direction: 'ltr',
          children: text
            ? [
                {
                  type: 'text',
                  version: 1,
                  text,
                  format: 0,
                  style: '',
                  mode: 'normal',
                  detail: 0,
                },
              ]
            : [],
        },
      ],
    },
  } as unknown as SerializedEditorState
}

function makeMessage(
  overrides: Partial<ChatUserMessage> = {},
): ChatUserMessage {
  return {
    role: 'user',
    id: 'msg-1',
    content: null,
    promptContent: null,
    mentionables: [{ type: 'current-file', file: null }],
    ...overrides,
  }
}

describe('chatDrafts', () => {
  it('detects drafts with non-empty text or non-current-file mentionables', () => {
    expect(hasDraftContent(makeMessage())).toBe(false)
    expect(
      hasDraftContent(makeMessage({ content: makeEditorState('   \n  ') })),
    ).toBe(false)
    expect(
      hasDraftContent(
        makeMessage({ content: makeEditorState('Draft prompt') }),
      ),
    ).toBe(true)
    expect(
      hasDraftContent(
        makeMessage({
          mentionables: [
            { type: 'current-file', file: null },
            { type: 'url', url: 'https://example.com' },
          ],
        }),
      ),
    ).toBe(true)
  })

  it('saves and restores unsent text and mentionables across conversation switches', () => {
    const drafts = new Map<string, ChatUserMessage>()
    const convADraft = makeMessage({
      id: 'draft-a',
      content: makeEditorState('Unsent question for A'),
      mentionables: [
        { type: 'current-file', file: null },
        { type: 'url', url: 'https://obsidian.md' },
      ],
    })

    saveConversationDraft(drafts, 'conv-a', convADraft)
    saveConversationDraft(drafts, 'conv-b', makeMessage({ id: 'empty-b' }))

    expect(drafts.has('conv-a')).toBe(true)
    expect(drafts.has('conv-b')).toBe(false)

    const createEmpty = jest.fn(() => makeMessage({ id: 'fresh-empty' }))
    const restoredA = restoreConversationDraft(
      drafts,
      'conv-a',
      createEmpty,
      () => 'restored-a-id',
    )

    expect(createEmpty).not.toHaveBeenCalled()
    expect(restoredA.id).toBe('restored-a-id')
    expect(restoredA.content).toEqual(convADraft.content)
    expect(restoredA.mentionables).toEqual(convADraft.mentionables)

    const restoredB = restoreConversationDraft(drafts, 'conv-b', createEmpty)
    expect(createEmpty).toHaveBeenCalledTimes(1)
    expect(restoredB.id).toBe('fresh-empty')
  })

  it('removes a previously saved draft when cleared or emptied', () => {
    const drafts = new Map<string, ChatUserMessage>()
    saveConversationDraft(
      drafts,
      'conv-a',
      makeMessage({ content: makeEditorState('Work in progress') }),
    )
    expect(drafts.has('conv-a')).toBe(true)

    // Saving an emptied message removes the stored draft
    saveConversationDraft(
      drafts,
      'conv-a',
      makeMessage({ content: makeEditorState('   ') }),
    )
    expect(drafts.has('conv-a')).toBe(false)

    // Explicit clear removes the stored draft (e.g. on submit or delete)
    saveConversationDraft(
      drafts,
      'conv-a',
      makeMessage({ content: makeEditorState('Another draft') }),
    )
    clearConversationDraft(drafts, 'conv-a')
    expect(drafts.has('conv-a')).toBe(false)
  })

  it('generates a UUID with the default nextId generator when restoring a saved draft', () => {
    const drafts = new Map<string, ChatUserMessage>()
    const savedDraft = makeMessage({
      id: 'draft-default-id',
      content: makeEditorState('Draft needing a generated ID'),
    })
    saveConversationDraft(drafts, 'conv-default', savedDraft)

    const createEmpty = jest.fn(() => makeMessage({ id: 'fresh-empty' }))
    const restored = restoreConversationDraft(
      drafts,
      'conv-default',
      createEmpty,
    )

    expect(createEmpty).not.toHaveBeenCalled()
    expect(restored.id).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
    )
    expect(restored.id).not.toBe(savedDraft.id)
    expect(restored.content).toEqual(savedDraft.content)
  })
})
