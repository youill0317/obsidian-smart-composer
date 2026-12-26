import { migrateFrom30To31 } from './30_to_31'

describe('migrateFrom30To31', () => {
  it('adds default enableAutoCompaction=false while preserving existing chatOptions', () => {
    const result = migrateFrom30To31({
      version: 30,
      chatOptions: {
        includeCurrentFileContent: false,
        enableTools: true,
        maxAutoIterations: 5,
        exportFolder: 'Chats',
        includeThinkingInExport: true,
      },
    })

    expect(result).toEqual({
      version: 31,
      chatOptions: {
        includeCurrentFileContent: false,
        enableTools: true,
        maxAutoIterations: 5,
        exportFolder: 'Chats',
        includeThinkingInExport: true,
        enableAutoCompaction: false,
      },
    })
  })

  it('preserves existing enableAutoCompaction when already present', () => {
    const result = migrateFrom30To31({
      version: 30,
      chatOptions: {
        includeCurrentFileContent: true,
        enableTools: true,
        maxAutoIterations: 1,
        exportFolder: '',
        includeThinkingInExport: false,
        enableAutoCompaction: true,
      },
    })

    expect(result.chatOptions).toMatchObject({
      enableAutoCompaction: true,
    })
  })
})
