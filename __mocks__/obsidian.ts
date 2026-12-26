import { StateField } from '@codemirror/state'

export const App = jest.fn()
export const Editor = jest.fn()
export const Keymap = {
  isModEvent: jest.fn(() => false),
}
export const MarkdownRenderer = {
  render: jest.fn().mockResolvedValue(undefined),
}
export const MarkdownView = jest.fn()
export const editorInfoField = StateField.define<{
  file: unknown
  editor: unknown
}>({
  create: () => ({ file: null, editor: null }),
  update: (value) => value,
})
export const Notice = jest.fn(() => ({
  setMessage: jest.fn(),
  hide: jest.fn(),
}))
export const Platform = {
  isDesktop: true,
  isMobile: false,
}
export const TFile = jest.fn()
export const TFolder = jest.fn()
export const Vault = jest.fn()
export const normalizePath = jest.fn((path: string) => path)
export const apiVersion = '1.11.4'
export const requestUrl = jest.fn()
