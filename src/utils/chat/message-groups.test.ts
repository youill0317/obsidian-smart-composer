import {
  AssistantToolMessageGroup,
  ChatAssistantMessage,
  ChatMessage,
  ChatToolMessage,
  ChatUserMessage,
} from '../../types/chat'

import {
  areMessageGroupsEqual,
  getContextMessagesForMessage,
  groupAssistantAndToolMessages,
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
})
