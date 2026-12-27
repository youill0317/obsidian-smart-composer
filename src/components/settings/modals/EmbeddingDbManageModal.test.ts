import {
  buildRemoveIndexConfirmOptions,
  formatLocalTimestamp,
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

describe('formatLocalTimestamp', () => {
  it('formats a standard epoch timestamp in local YYYY-MM-DD HH:mm:ss format', () => {
    const timestamp = new Date(2025, 10, 23, 14, 35, 48).getTime()

    expect(formatLocalTimestamp(timestamp)).toBe('2025-11-23 14:35:48')
  })

  it('pads single-digit month, day, hours, minutes, seconds, and sub-1000 years', () => {
    const singleDigitTimestamp = new Date(2025, 0, 5, 3, 4, 9).getTime()
    expect(formatLocalTimestamp(singleDigitTimestamp)).toBe(
      '2025-01-05 03:04:09',
    )

    const earlyDate = new Date(0)
    earlyDate.setFullYear(42, 2, 7)
    earlyDate.setHours(6, 8, 2, 0)
    expect(formatLocalTimestamp(earlyDate.getTime())).toBe(
      '0042-03-07 06:08:02',
    )
  })

  it('formats epoch 0 as the local Unix epoch timestamp', () => {
    const epoch = new Date(0)
    const expected =
      `${String(epoch.getFullYear()).padStart(4, '0')}-` +
      `${String(epoch.getMonth() + 1).padStart(2, '0')}-` +
      `${String(epoch.getDate()).padStart(2, '0')} ` +
      `${String(epoch.getHours()).padStart(2, '0')}:` +
      `${String(epoch.getMinutes()).padStart(2, '0')}:` +
      `${String(epoch.getSeconds()).padStart(2, '0')}`

    expect(formatLocalTimestamp(0)).toBe(expected)
  })

  it('returns Invalid Date for NaN and out-of-range timestamps', () => {
    expect(formatLocalTimestamp(Number.NaN)).toBe('Invalid Date')
    expect(formatLocalTimestamp(Number.POSITIVE_INFINITY)).toBe('Invalid Date')
    expect(formatLocalTimestamp(1e20)).toBe('Invalid Date')
  })
})
