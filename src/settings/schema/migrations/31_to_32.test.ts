import { migrateFrom31To32 } from './31_to_32'

describe('migrateFrom31To32', () => {
  it('adds default enableAutoCompaction=false while preserving existing chatOptions', () => {
    const result = migrateFrom31To32({
      version: 31,
      chatOptions: {
        includeCurrentFileContent: false,
        enableTools: true,
        maxAutoIterations: 5,
        exportFolder: 'Chats',
        includeThinkingInExport: true,
      },
    })

    expect(result).toEqual({
      version: 32,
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
    const result = migrateFrom31To32({
      version: 31,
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
