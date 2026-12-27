import {
  buildRemoveIndexConfirmOptions,
  getIndexProgressPercent,
} from './EmbeddingDbManageModal'

jest.mock('../../common/ReactModal', () => ({
  ReactModal: class ReactModal {},
}))
jest.mock('../../../contexts/app-context', () => ({
  AppProvider: ({ children }: { children?: unknown }) => children,
  useApp: jest.fn(),
}))
jest.mock('../../../contexts/database-context', () => ({
  DatabaseProvider: ({ children }: { children?: unknown }) => children,
  useDatabase: jest.fn(),
}))
jest.mock('../../../contexts/settings-context', () => ({
  SettingsProvider: ({ children }: { children?: unknown }) => children,
  useSettings: jest.fn(),
}))

describe('EmbeddingDbManageModal confirmation options', () => {
  it('names the model and plural embedding count and runs onConfirm only when confirmed', () => {
    const onConfirm = jest.fn()
    const options = buildRemoveIndexConfirmOptions(
      { model: 'text-embedding-3-small', rowCount: 42 },
      onConfirm,
    )

    expect(options.title).toBe('Remove Embedding Index')
    expect(options.ctaText).toBe('Remove')
    expect(options.message).toContain('text-embedding-3-small')
    expect(options.message).toContain('42 embeddings')
    expect(onConfirm).not.toHaveBeenCalled()

    options.onConfirm()
    expect(onConfirm).toHaveBeenCalledTimes(1)
  })

  it('uses singular embedding wording for a rowCount of 1', () => {
    const options = buildRemoveIndexConfirmOptions(
      { model: 'nomic-embed-text', rowCount: 1 },
      jest.fn(),
    )

    expect(options.message).toContain('nomic-embed-text')
    expect(options.message).toContain('1 embedding.')
  })
})

describe('getIndexProgressPercent', () => {
  it('returns 0 instead of NaN when totalChunks is 0 or progress is undefined', () => {
    expect(getIndexProgressPercent(undefined)).toBe(0)
    expect(
      getIndexProgressPercent({
        completedChunks: 0,
        totalChunks: 0,
        totalFiles: 100,
      }),
    ).toBe(0)
  })

  it('computes rounded percentage and clamps at 100', () => {
    expect(
      getIndexProgressPercent({
        completedChunks: 1,
        totalChunks: 3,
        totalFiles: 3,
      }),
    ).toBe(33)
    expect(
      getIndexProgressPercent({
        completedChunks: 120,
        totalChunks: 100,
        totalFiles: 100,
      }),
    ).toBe(100)
  })
})
