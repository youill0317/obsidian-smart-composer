import { ChatConversationMetadata } from '../database/json/chat/types'

import { upsertChatMetadata } from './useChatHistory'

jest.mock('../contexts/app-context', () => ({
  useApp: jest.fn(),
}))

describe('upsertChatMetadata', () => {
  it('moves the updated active chat to the top of unpinned chats with its latest updatedAt', () => {
    const existing: ChatConversationMetadata[] = [
      {
        id: 'pinned-1',
        title: 'Pinned',
        updatedAt: 100,
        schemaVersion: 1,
        pinned: true,
      },
      { id: 'chat-2', title: 'Newer', updatedAt: 300, schemaVersion: 1 },
      { id: 'chat-1', title: 'Older', updatedAt: 200, schemaVersion: 1 },
    ]

    const updated = upsertChatMetadata(existing, {
      id: 'chat-1',
      title: 'Older',
      updatedAt: 500,
      schemaVersion: 1,
    })

    expect(updated.map((c) => c.id)).toEqual(['pinned-1', 'chat-1', 'chat-2'])
    expect(updated[1].updatedAt).toBe(500)
  })

  it('inserts a newly created chat at the top when no chats are pinned', () => {
    const existing: ChatConversationMetadata[] = [
      { id: 'chat-1', title: 'First', updatedAt: 200, schemaVersion: 1 },
    ]

    const updated = upsertChatMetadata(existing, {
      id: 'chat-2',
      title: 'Second',
      updatedAt: 400,
      schemaVersion: 1,
    })

    expect(updated.map((c) => c.id)).toEqual(['chat-2', 'chat-1'])
  })
})
