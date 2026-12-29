import { App } from 'obsidian'

import { ReactModal } from './ReactModal'

const mockRender = jest.fn()
const mockUnmount = jest.fn()
const mockCreateRoot = jest.fn((_container: unknown) => ({
  render: mockRender,
  unmount: mockUnmount,
}))

jest.mock('react-dom/client', () => ({
  createRoot: (container: unknown) => mockCreateRoot(container),
}))

class MockClassList {
  private readonly classes = new Set<string>()

  add(...tokens: string[]) {
    for (const token of tokens) {
      if (!token || /\s/.test(token)) {
        throw new Error(`Invalid class token: "${token}"`)
      }
      this.classes.add(token)
    }
  }

  contains(token: string): boolean {
    return this.classes.has(token)
  }

  toArray(): string[] {
    return Array.from(this.classes)
  }
}

jest.mock('obsidian', () => ({
  App: jest.fn(),
  Modal: class MockModal {
    app: unknown
    modalEl: {
      classList: MockClassList
      style: { width: string }
    }
    titleEl: { setText: jest.Mock }
    contentEl: { empty: jest.Mock }
    close = jest.fn()

    constructor(app: unknown) {
      this.app = app
      this.modalEl = {
        classList: new MockClassList(),
        style: { width: '' },
      }
      this.titleEl = { setText: jest.fn() }
      this.contentEl = { empty: jest.fn() }
    }
  },
}))

function DummyComponent({ onClose }: { onClose: () => void }) {
  void onClose
  return null
}

describe('ReactModal', () => {
  beforeEach(() => {
    jest.clearAllMocks()
  })

  it('applies options.modalClass to modalEl on open', () => {
    const app = {} as App
    const modal = new ReactModal({
      app,
      Component: DummyComponent,
      props: {},
      options: {
        title: 'Test Modal',
        modalClass: 'smtcmp-wide-modal',
      },
    })

    const titleSetText = jest.spyOn(modal.titleEl, 'setText')

    modal.onOpen()

    expect(titleSetText).toHaveBeenCalledWith('Test Modal')
    expect(modal.modalEl.classList.contains('smtcmp-wide-modal')).toBe(true)
    expect(mockCreateRoot).toHaveBeenCalledWith(modal.contentEl)
    expect(mockRender).toHaveBeenCalledTimes(1)
  })

  it('supports multiple space-separated class names and ignores extra whitespace', () => {
    const app = {} as App
    const modal = new ReactModal({
      app,
      Component: DummyComponent,
      props: {},
      options: {
        modalClass: '  smtcmp-wide-modal   custom-extra-class  ',
      },
    })

    modal.onOpen()

    expect(modal.modalEl.classList.contains('smtcmp-wide-modal')).toBe(true)
    expect(modal.modalEl.classList.contains('custom-extra-class')).toBe(true)
  })

  it('ignores empty or whitespace-only modalClass and works when options are omitted', () => {
    const app = {} as App
    const modalWithoutOptions = new ReactModal({
      app,
      Component: DummyComponent,
      props: {},
    })
    const modalWithBlankClass = new ReactModal({
      app,
      Component: DummyComponent,
      props: {},
      options: {
        modalClass: '   ',
      },
    })

    expect(() => modalWithoutOptions.onOpen()).not.toThrow()
    expect(() => modalWithBlankClass.onOpen()).not.toThrow()
    expect(
      (
        modalWithoutOptions.modalEl.classList as unknown as MockClassList
      ).toArray(),
    ).toEqual([])
    expect(
      (
        modalWithBlankClass.modalEl.classList as unknown as MockClassList
      ).toArray(),
    ).toEqual([])
  })

  it('unmounts the React root and empties contentEl on close', () => {
    const app = {} as App
    const modal = new ReactModal({
      app,
      Component: DummyComponent,
      props: {},
    })

    const contentEmpty = jest.spyOn(modal.contentEl, 'empty')

    modal.onOpen()
    modal.onClose()

    expect(mockUnmount).toHaveBeenCalledTimes(1)
    expect(contentEmpty).toHaveBeenCalledTimes(1)
  })
})
