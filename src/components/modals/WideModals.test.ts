import { App } from 'obsidian'

import SmartComposerPlugin from '../../main'
import { EmbeddingDbManageModal } from '../settings/modals/EmbeddingDbManageModal'

import { McpSectionModal } from './McpSectionModal'
import { TemplateSectionModal } from './TemplateSectionModal'

const mockRender = jest.fn()
const mockUnmount = jest.fn()

jest.mock('react-dom/client', () => ({
  createRoot: jest.fn(() => ({
    render: mockRender,
    unmount: mockUnmount,
  })),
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
}

jest.mock('obsidian', () => ({
  App: jest.fn(),
  Notice: jest.fn(),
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

jest.mock('../settings/sections/TemplateSection', () => ({
  TemplateSection: () => null,
}))

jest.mock('../settings/sections/McpSection', () => ({
  McpSection: () => null,
}))

jest.mock('../settings/sections/CliSection', () => ({
  CliSection: () => null,
}))

jest.mock('../../contexts/app-context', () => ({
  AppProvider: ({ children }: { children?: unknown }) => children,
  useApp: jest.fn(),
}))

jest.mock('../../contexts/database-context', () => ({
  DatabaseProvider: ({ children }: { children?: unknown }) => children,
  useDatabase: jest.fn(),
}))

jest.mock('../../contexts/settings-context', () => ({
  SettingsProvider: ({ children }: { children?: unknown }) => children,
  useSettings: jest.fn(),
}))

describe('Wide management modals', () => {
  const app = {} as App
  const plugin = {} as SmartComposerPlugin

  beforeEach(() => {
    jest.clearAllMocks()
  })

  it('TemplateSectionModal uses smtcmp-wide-modal without an inline width', () => {
    const modal = new TemplateSectionModal(app)

    expect(modal.modalEl.style.width).toBe('')

    modal.onOpen()

    expect(modal.modalEl.classList.contains('smtcmp-wide-modal')).toBe(true)
    expect(modal.modalEl.style.width).toBe('')
  })

  it('McpSectionModal uses smtcmp-wide-modal without an inline width', () => {
    const modal = new McpSectionModal(app, plugin)

    expect(modal.modalEl.style.width).toBe('')

    modal.onOpen()

    expect(modal.modalEl.classList.contains('smtcmp-wide-modal')).toBe(true)
    expect(modal.modalEl.style.width).toBe('')
  })

  it('EmbeddingDbManageModal uses smtcmp-wide-modal without an inline width and keeps its title', () => {
    const modal = new EmbeddingDbManageModal(app, plugin)
    const titleSetText = jest.spyOn(modal.titleEl, 'setText')

    expect(modal.modalEl.style.width).toBe('')

    modal.onOpen()

    expect(titleSetText).toHaveBeenCalledWith('Manage Embedding Database')
    expect(modal.modalEl.classList.contains('smtcmp-wide-modal')).toBe(true)
    expect(modal.modalEl.style.width).toBe('')
  })
})
