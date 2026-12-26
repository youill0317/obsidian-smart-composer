import {
  AssistantToolMessageGroup,
  ChatAssistantMessage,
  ChatMessage,
  ChatToolMessage,
  ChatUserMessage,
} from '../../types/chat'

import {
  areMessageGroupsEqual,
  cloneConversationPrefixForMessage,
  cloneMessagesWithFreshIds,
  getContextMessagesForMessage,
  groupAssistantAndToolMessages,
  removeAssistantMessageGroup,
  removeUserMessage,
} from './message-groups'

const makeUser = (id: string): ChatUserMessage => ({
  role: 'user',
  id,
  content: null,
  promptContent: id,
  mentionables: [],
})

const makeAssistant = (
  id: string,
  content: string,
  liveVoice?: boolean,
): ChatAssistantMessage => ({
  role: 'assistant',
  id,
  content,
  ...(liveVoice ? { liveVoice: true } : {}),
})

const makeTool = (id: string): ChatToolMessage => ({
  role: 'tool',
  id,
  toolCalls: [],
})

describe('message-groups', () => {
  it('preserves array identity for unchanged historical groups when the final group updates', () => {
    const u1 = makeUser('u1')
    const a1 = makeAssistant('a1', 'reply 1')
    const t1 = makeTool('t1')
    const a2 = makeAssistant('a2', 'reply 1b')
    const u2 = makeUser('u2')
    const a3 = makeAssistant('a3', 'chunk 1')

    const initialMessages: ChatMessage[] = [u1, a1, t1, a2, u2, a3]
    const firstGroups = groupAssistantAndToolMessages(initialMessages)

    const updatedA3 = makeAssistant('a3', 'chunk 2')
    const nextMessages: ChatMessage[] = [u1, a1, t1, a2, u2, updatedA3]
    const secondGroups = groupAssistantAndToolMessages(
      nextMessages,
      firstGroups,
    )

    expect(secondGroups[0]).toBe(u1)
    expect(secondGroups[1]).toBe(firstGroups[1])
    expect(secondGroups[2]).toBe(u2)
    expect(secondGroups[3]).not.toBe(firstGroups[3])
    expect(secondGroups[3]).toEqual([updatedA3])
  })

  it('compares message groups element-by-element by reference', () => {
    const a1 = makeAssistant('a1', 'hello')
    const a1Clone = makeAssistant('a1', 'hello')
    const t1 = makeTool('t1')

    const groupA: AssistantToolMessageGroup = [a1, t1]
    const groupB: AssistantToolMessageGroup = [a1, t1]
    const groupC: AssistantToolMessageGroup = [a1Clone, t1]

    expect(areMessageGroupsEqual(groupA, groupA)).toBe(true)
    expect(areMessageGroupsEqual(groupA, groupB)).toBe(true)
    expect(areMessageGroupsEqual(groupA, groupC)).toBe(false)
    expect(areMessageGroupsEqual(groupA, [a1])).toBe(false)
  })

  it('resolves the exact prefix up to the end of the group containing messageId', () => {
    const u1 = makeUser('u1')
    const a1 = makeAssistant('a1', 'first')
    const t1 = makeTool('t1')
    const a2 = makeAssistant('a2', 'second')
    const lv = makeAssistant('lv1', 'voice', true)
    const u2 = makeUser('u2')
    const a3 = makeAssistant('a3', 'third')

    const messages: ChatMessage[] = [u1, a1, t1, a2, lv, u2, a3]

    // Both a1 and a2 belong to the same assistant+tool group [a1, t1, a2]
    expect(getContextMessagesForMessage(messages, 'a1')).toEqual([
      u1,
      a1,
      t1,
      a2,
    ])
    expect(getContextMessagesForMessage(messages, 'a2')).toEqual([
      u1,
      a1,
      t1,
      a2,
    ])
    // Live voice answer is in its own group
    expect(getContextMessagesForMessage(messages, 'lv1')).toEqual([
      u1,
      a1,
      t1,
      a2,
      lv,
    ])
    // Active final group
    expect(getContextMessagesForMessage(messages, 'a3')).toEqual(messages)
  })

  it('removes a user message and its trailing assistant/tool replies without mutating the original list', () => {
    const u1 = makeUser('u1')
    const a1 = makeAssistant('a1', 'reply 1')
    const u2 = makeUser('u2')
    const a2 = makeAssistant('a2', 'reply 2')
    const t2 = makeTool('t2')
    const a2b = makeAssistant('a2b', 'reply 2b')
    const lv2 = makeAssistant('lv2', 'voice 2', true)
    const u3 = makeUser('u3')
    const a3 = makeAssistant('a3', 'reply 3')
    const messages: ChatMessage[] = [u1, a1, u2, a2, t2, a2b, lv2, u3, a3]

    const next = removeUserMessage(messages, 'u2')
    expect(next).toEqual([u1, a1, u3, a3])
    expect(messages).toHaveLength(9)

    // Deleting a user message with no trailing replies only removes that user message
    const consecutiveUsers: ChatMessage[] = [u1, u2, a2]
    expect(removeUserMessage(consecutiveUsers, 'u1')).toEqual([u2, a2])

    // Deleting the only user turn removes its replies and empties the list
    expect(removeUserMessage([u1, a1], 'u1')).toEqual([])

    // Non-existent or non-user ID returns the same reference
    expect(removeUserMessage(messages, 'missing')).toBe(messages)
    expect(removeUserMessage(messages, 'a1')).toBe(messages)
  })

  it('removes all assistant and tool messages belonging to a group', () => {
    const u1 = makeUser('u1')
    const a1 = makeAssistant('a1', 'first')
    const t1 = makeTool('t1')
    const a2 = makeAssistant('a2', 'second')
    const u2 = makeUser('u2')
    const a3 = makeAssistant('a3', 'third')
    const messages: ChatMessage[] = [u1, a1, t1, a2, u2, a3]

    const group: AssistantToolMessageGroup = [a1, t1, a2]
    const next = removeAssistantMessageGroup(messages, group)
    expect(next).toEqual([u1, u2, a3])
    expect(messages).toHaveLength(6)

    expect(removeAssistantMessageGroup(messages, [])).toBe(messages)
    expect(
      removeAssistantMessageGroup(messages, [makeAssistant('missing', 'x')]),
    ).toBe(messages)
  })

  it('clones a conversation prefix with fresh IDs and remapped requestStartId links', () => {
    const u1 = makeUser('u1')
    const a1: ChatAssistantMessage = {
      ...makeAssistant('a1', 'first'),
      requestStartId: 'u1',
    }
    const t1 = makeTool('t1')
    const a2: ChatAssistantMessage = {
      ...makeAssistant('a2', 'second'),
      requestStartId: 'deleted-id',
    }
    const u2 = makeUser('u2')
    const a3 = makeAssistant('a3', 'third')
    const messages: ChatMessage[] = [u1, a1, t1, a2, u2, a3]

    let seq = 0
    const nextId = () => `clone-${++seq}`

    const cloned = cloneConversationPrefixForMessage(messages, 'a1', nextId)
    expect(cloned).toHaveLength(4)
    expect(cloned.map((m) => m.id)).toEqual([
      'clone-1',
      'clone-2',
      'clone-3',
      'clone-4',
    ])
    expect((cloned[1] as ChatAssistantMessage).requestStartId).toBe('clone-1')
    // Dangling requestStartId pointing outside the cloned prefix is cleared
    expect((cloned[3] as ChatAssistantMessage).requestStartId).toBeUndefined()

    // Original messages remain untouched
    expect(u1.id).toBe('u1')
    expect(a1.requestStartId).toBe('u1')
    expect(a2.requestStartId).toBe('deleted-id')

    // Missing message ID returns empty array
    expect(cloneConversationPrefixForMessage(messages, 'unknown')).toEqual([])
  })

  it('clones arbitrary slices with independent nested arrays', () => {
    const u1 = makeUser('u1')
    const t1 = makeTool('t1')
    const cloned = cloneMessagesWithFreshIds([u1, t1], () => 'fresh-id')

    expect(cloned[0]).not.toBe(u1)
    expect((cloned[0] as ChatUserMessage).mentionables).not.toBe(
      u1.mentionables,
    )
    expect((cloned[1] as ChatToolMessage).toolCalls).not.toBe(t1.toolCalls)
  })
})
