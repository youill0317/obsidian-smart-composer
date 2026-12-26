import { SerializedEditorState } from 'lexical'

import { ChatUserMessage } from '../../types/chat'

import {
  clearConversationDraft,
  hasDraftContent,
  mergeTemplateIntoEditorState,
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

  describe('mergeTemplateIntoEditorState', () => {
    it('returns template state when existing draft is null or whitespace-only', () => {
      const templateState = makeEditorState('Summarize this note')

      expect(mergeTemplateIntoEditorState(null, templateState)).toBe(
        templateState,
      )
      expect(
        mergeTemplateIntoEditorState(makeEditorState('   \n '), templateState),
      ).toBe(templateState)
    })

    it('appends template blocks after existing draft content without mutating inputs', () => {
      const existingState = makeEditorState('Existing composer draft')
      const templateState = makeEditorState('Template prompt')
      const originalExistingChildren = [...existingState.root.children]
      const originalTemplateChildren = [...templateState.root.children]

      const merged = mergeTemplateIntoEditorState(existingState, templateState)

      expect(merged.root.children).toHaveLength(2)
      expect(merged.root.children[0]).toEqual(originalExistingChildren[0])
      expect(merged.root.children[1]).toEqual(originalTemplateChildren[0])
      expect(existingState.root.children).toEqual(originalExistingChildren)
      expect(templateState.root.children).toEqual(originalTemplateChildren)
    })

    it('preserves existing draft unchanged when resolved template is empty', () => {
      const existingState = makeEditorState('Existing composer draft')
      const emptyTemplate = makeEditorState('')

      expect(mergeTemplateIntoEditorState(existingState, emptyTemplate)).toBe(
        existingState,
      )
    })
  })
})
