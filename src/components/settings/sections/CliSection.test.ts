import { buildDeleteCliConfirmOptions } from './CliSection'

jest.mock('../../common/ReactModal', () => ({
  ReactModal: class ReactModal {},
}))
jest.mock('../../../contexts/settings-context', () => ({
  useSettings: jest.fn(),
}))

describe('CliSection confirmation options', () => {
  it('names the CLI connection and runs onConfirm only when confirmed', () => {
    const onConfirm = jest.fn()
    const options = buildDeleteCliConfirmOptions(
      { name: 'Obsidian CLI' },
      onConfirm,
    )

    expect(options.title).toBe('Delete CLI Connection')
    expect(options.ctaText).toBe('Delete')
    expect(options.message).toBe(
      'Are you sure you want to delete CLI connection "Obsidian CLI"?',
    )
    expect(onConfirm).not.toHaveBeenCalled()

    options.onConfirm()
    expect(onConfirm).toHaveBeenCalledTimes(1)
  })
})
