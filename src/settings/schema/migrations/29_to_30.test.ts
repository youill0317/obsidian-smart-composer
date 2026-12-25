import { migrateFrom29To30 } from './29_to_30'

describe('migrateFrom29To30', () => {
  it('adds default export options while preserving existing chatOptions', () => {
    const result = migrateFrom29To30({
      version: 29,
      chatOptions: {
        includeCurrentFileContent: false,
        enableTools: true,
        maxAutoIterations: 5,
      },
    })

    expect(result).toEqual({
      version: 30,
      chatOptions: {
        includeCurrentFileContent: false,
        enableTools: true,
        maxAutoIterations: 5,
        exportFolder: '',
        includeThinkingInExport: false,
      },
    })
  })

  it('preserves existing export options when already present', () => {
    const result = migrateFrom29To30({
      version: 29,
      chatOptions: {
        includeCurrentFileContent: true,
        enableTools: true,
        maxAutoIterations: 1,
        exportFolder: 'Chats/AI',
        includeThinkingInExport: true,
      },
    })

    expect(result.chatOptions).toMatchObject({
      exportFolder: 'Chats/AI',
      includeThinkingInExport: true,
    })
  })
})
