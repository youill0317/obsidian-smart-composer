import { deepEqual } from './deep-equal'

describe('deepEqual', () => {
  it('compares primitives including NaN, +0/-0, null, and undefined', () => {
    expect(deepEqual(1, 1)).toBe(true)
    expect(deepEqual(1, 2)).toBe(false)
    expect(deepEqual('abc', 'abc')).toBe(true)
    expect(deepEqual('abc', 'def')).toBe(false)
    expect(deepEqual(true, true)).toBe(true)
    expect(deepEqual(true, false)).toBe(false)
    expect(deepEqual(null, null)).toBe(true)
    expect(deepEqual(undefined, undefined)).toBe(true)
    expect(deepEqual(null, undefined)).toBe(false)
    expect(deepEqual(Number.NaN, Number.NaN)).toBe(true)
    expect(deepEqual(Number.NaN, 0)).toBe(false)
    expect(deepEqual(+0, -0)).toBe(true)
    expect(deepEqual(-0, +0)).toBe(true)
  })

  it('compares arrays by length, order, and element values', () => {
    expect(deepEqual([], [])).toBe(true)
    expect(deepEqual([1, 2, 3], [1, 2, 3])).toBe(true)
    expect(deepEqual([1, 2, 3], [1, 3, 2])).toBe(false)
    expect(deepEqual([1, 2], [1, 2, 3])).toBe(false)
    expect(deepEqual([1, [2, [3]]], [1, [2, [3]]])).toBe(true)
    expect(deepEqual([1, [2, [3]]], [1, [2, [4]]])).toBe(false)
    expect(deepEqual([undefined], [undefined])).toBe(true)
    expect(deepEqual([undefined], [])).toBe(false)
  })

  it('compares plain objects regardless of key insertion order', () => {
    expect(deepEqual({}, {})).toBe(true)
    expect(deepEqual({ a: 1, b: 2 }, { b: 2, a: 1 })).toBe(true)
    expect(deepEqual({ a: 1, b: 2 }, { a: 1, b: 3 })).toBe(false)
    expect(deepEqual({ a: 1 }, { a: 1, b: 2 })).toBe(false)

    const nullProtoA = Object.assign(Object.create(null), { a: 1 })
    const nullProtoB = Object.assign(Object.create(null), { a: 1 })
    expect(deepEqual(nullProtoA, nullProtoB)).toBe(true)
    expect(deepEqual(nullProtoA, { a: 1 })).toBe(true)
  })

  it('handles own keys with explicit undefined values like lodash.isequal', () => {
    expect(deepEqual({ a: undefined }, {})).toBe(false)
    expect(deepEqual({}, { a: undefined })).toBe(false)
    expect(deepEqual({ a: undefined }, { b: undefined })).toBe(false)
    expect(deepEqual({ a: undefined }, { a: undefined })).toBe(true)
    expect(deepEqual({ a: 1, b: undefined }, { a: 1, c: undefined })).toBe(
      false,
    )
  })

  it('distinguishes mismatched types including arrays vs plain objects', () => {
    expect(deepEqual([], {})).toBe(false)
    expect(deepEqual([1], { 0: 1 })).toBe(false)
    expect(deepEqual([undefined], { 0: undefined })).toBe(false)
    expect(deepEqual(undefined, [])).toBe(false)
    expect(deepEqual(null, {})).toBe(false)
    expect(deepEqual(null, [])).toBe(false)
    expect(deepEqual('1', 1)).toBe(false)
    expect(deepEqual(false, 0)).toBe(false)
  })

  it('compares Date instances by timestamp', () => {
    expect(deepEqual(new Date(1000), new Date(1000))).toBe(true)
    expect(deepEqual(new Date(1000), new Date(2000))).toBe(false)
    expect(deepEqual(new Date('invalid'), new Date('invalid'))).toBe(true)
    expect(deepEqual(new Date(1000), {})).toBe(false)
  })

  it('compares nested structures matching McpServerParameters and SerializedChatMessage shapes', () => {
    const paramsA = {
      command: 'npx',
      args: ['-y', '@modelcontextprotocol/server-filesystem', '/tmp'],
      env: { NODE_ENV: 'production', DEBUG: 'false' },
    }
    const paramsB = {
      command: 'npx',
      env: { DEBUG: 'false', NODE_ENV: 'production' },
      args: ['-y', '@modelcontextprotocol/server-filesystem', '/tmp'],
    }
    const paramsChanged = {
      ...paramsA,
      env: { NODE_ENV: 'production', DEBUG: 'true' },
    }
    expect(deepEqual(paramsA, paramsB)).toBe(true)
    expect(deepEqual(paramsA, paramsChanged)).toBe(false)
    expect(
      deepEqual({ command: 'npx', args: undefined }, { command: 'npx' }),
    ).toBe(false)

    const serializedHistory = [
      {
        role: 'user',
        id: 'u1',
        content: null,
        promptContent: 'Hello',
        mentionables: [{ type: 'file', file: 'notes/a.md' }],
        similaritySearchResults: undefined,
        currentFile: { path: 'notes/a.md', content: '# A' },
        liveVoice: false,
      },
      {
        role: 'assistant',
        id: 'a1',
        content: 'Hi there',
        metadata: { usage: { prompt_tokens: 10, completion_tokens: 5 } },
      },
    ]
    const serializedHistoryCopy = [
      {
        role: 'user',
        id: 'u1',
        content: null,
        promptContent: 'Hello',
        mentionables: [{ type: 'file', file: 'notes/a.md' }],
        similaritySearchResults: undefined,
        currentFile: { path: 'notes/a.md', content: '# A' },
        liveVoice: false,
      },
      {
        role: 'assistant',
        id: 'a1',
        content: 'Hi there',
        metadata: { usage: { prompt_tokens: 10, completion_tokens: 5 } },
      },
    ]

    expect(deepEqual(undefined, serializedHistory)).toBe(false)
    expect(deepEqual(serializedHistory, serializedHistoryCopy)).toBe(true)
    expect(
      deepEqual(serializedHistory, [
        serializedHistoryCopy[0],
        { ...serializedHistoryCopy[1], content: 'Hi there!' },
      ]),
    ).toBe(false)
  })
})
