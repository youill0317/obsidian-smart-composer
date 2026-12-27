import { buildRemoveIndexConfirmOptions } from './EmbeddingDbManageModal'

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

  it('returns async onConfirm promises directly so ConfirmModal can await errors', async () => {
    const options = buildRemoveIndexConfirmOptions(
      { model: 'text-embedding-3-small', rowCount: 5 },
      () => Promise.reject(new Error('DB locked')),
    )

    expect(options.busyText).toBe('Removing...')
    expect(options.successNotice).toBe(
      'Removed embedding index for "text-embedding-3-small"',
    )
    expect(options.errorMessage).toBe(
      'Failed to remove embedding index for "text-embedding-3-small"',
    )
    await expect(options.onConfirm()).rejects.toThrow('DB locked')
  })
})
