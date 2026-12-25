jest.mock('../../../contexts/app-context', () => ({
  AppProvider: ({ children }: { children?: unknown }) => children,
  useApp: () => ({}),
}))

jest.mock('../../../contexts/database-context', () => ({
  DatabaseProvider: ({ children }: { children?: unknown }) => children,
  useDatabase: () => ({ getVectorManager: jest.fn() }),
}))

jest.mock('../../../contexts/settings-context', () => ({
  SettingsProvider: ({ children }: { children?: unknown }) => children,
  useSettings: () => ({ settings: {} }),
}))

jest.mock('../../common/ReactModal', () => ({
  ReactModal: class {},
}))

jest.mock('../../modals/ErrorModal', () => ({
  ErrorModal: class {
    open = jest.fn()
  },
}))

import {
  buildRemoveIndexConfirmOptions,
  calculateIndexProgressPercent,
} from './EmbeddingDbManageModal'

describe('calculateIndexProgressPercent', () => {
  it('returns 0 instead of NaN when totalChunks is 0 or non-positive', () => {
    expect(
      calculateIndexProgressPercent({ completedChunks: 0, totalChunks: 0 }),
    ).toBe(0)
    expect(
      calculateIndexProgressPercent({ completedChunks: 5, totalChunks: 0 }),
    ).toBe(0)
    expect(
      calculateIndexProgressPercent({ completedChunks: 2, totalChunks: -1 }),
    ).toBe(0)
    expect(calculateIndexProgressPercent(undefined)).toBe(0)
  })

  it('computes rounded clamped percentage for positive totalChunks', () => {
    expect(
      calculateIndexProgressPercent({ completedChunks: 0, totalChunks: 10 }),
    ).toBe(0)
    expect(
      calculateIndexProgressPercent({ completedChunks: 5, totalChunks: 10 }),
    ).toBe(50)
    expect(
      calculateIndexProgressPercent({ completedChunks: 10, totalChunks: 10 }),
    ).toBe(100)
    expect(
      calculateIndexProgressPercent({ completedChunks: 15, totalChunks: 10 }),
    ).toBe(100)
  })
})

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
