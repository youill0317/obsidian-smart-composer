export const App = jest.fn()
export const Editor = jest.fn()
export const Keymap = {
  isModEvent: jest.fn(() => false),
}
export const MarkdownRenderer = {
  render: jest.fn().mockResolvedValue(undefined),
}
export const loadPrism = jest.fn().mockResolvedValue(undefined)
export const MarkdownView = jest.fn()
export const Notice = jest.fn(() => ({
  setMessage: jest.fn(),
  hide: jest.fn(),
}))
export const Platform = {
  isDesktop: true,
  isMobile: false,
}
export class Scope {
  parent?: Scope
  constructor(parent?: Scope) {
    this.parent = parent
  }
  register = jest.fn()
}
export class View {
  app: unknown
  leaf: unknown
  containerEl: unknown
  scope: Scope | null = null
  constructor(leaf: unknown) {
    this.leaf = leaf
  }
}
export const TFile = jest.fn()
export const TFolder = jest.fn()
export const Vault = jest.fn()
export const normalizePath = jest.fn((path: string) => path)
export const htmlToMarkdown = jest.fn((html: string) => html)
export const apiVersion = '1.11.4'
export const requestUrl = jest.fn()
