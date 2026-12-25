jest.mock('../../../contexts/app-context', () => ({
  AppProvider: ({ children }: { children: unknown }) => children,
  useApp: () => ({}),
}))

jest.mock('../../../contexts/database-context', () => ({
  DatabaseProvider: ({ children }: { children: unknown }) => children,
  useDatabase: () => ({ getVectorManager: jest.fn() }),
}))

jest.mock('../../../contexts/settings-context', () => ({
  SettingsProvider: ({ children }: { children: unknown }) => children,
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

import { calculateIndexProgressPercent } from './EmbeddingDbManageModal'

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
