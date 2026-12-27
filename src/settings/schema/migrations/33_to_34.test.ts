import { migrateFrom33To34 } from './33_to_34'

describe('migrateFrom33To34', () => {
  it('adds default sendShortcut="enter" while preserving existing chatOptions', () => {
    const result = migrateFrom33To34({
      version: 33,
      chatOptions: {
        includeCurrentFileContent: false,
        enableTools: true,
        maxAutoIterations: 5,
        exportFolder: 'Chats',
        includeThinkingInExport: true,
        enableAutoCompaction: true,
      },
    })

    expect(result).toEqual({
      version: 34,
      chatOptions: {
        includeCurrentFileContent: false,
        enableTools: true,
        maxAutoIterations: 5,
        exportFolder: 'Chats',
        includeThinkingInExport: true,
        enableAutoCompaction: true,
        sendShortcut: 'enter',
      },
    })
  })

  it('preserves valid sendShortcut values when already present', () => {
    const shiftEnterResult = migrateFrom33To34({
      version: 33,
      chatOptions: {
        sendShortcut: 'shift-enter',
      },
    })

    expect(shiftEnterResult.chatOptions).toMatchObject({
      sendShortcut: 'shift-enter',
    })

    const enterResult = migrateFrom33To34({
      version: 33,
      chatOptions: {
        sendShortcut: 'enter',
      },
    })

    expect(enterResult.chatOptions).toMatchObject({
      sendShortcut: 'enter',
    })
  })

  it('falls back to "enter" when sendShortcut is invalid or chatOptions is missing', () => {
    const invalidResult = migrateFrom33To34({
      version: 33,
      chatOptions: {
        sendShortcut: 'ctrl-enter',
      },
    })

    expect(invalidResult.chatOptions).toMatchObject({
      sendShortcut: 'enter',
    })

    const missingResult = migrateFrom33To34({
      version: 33,
    })

    expect(missingResult).toEqual({
      version: 34,
      chatOptions: {
        sendShortcut: 'enter',
      },
    })
  })
})
