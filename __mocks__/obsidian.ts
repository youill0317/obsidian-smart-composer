export const App = jest.fn()
export const Editor = jest.fn()
export const Keymap = {
  isModEvent: jest.fn(() => false),
}
export const MarkdownRenderer = {
  render: jest.fn().mockResolvedValue(undefined),
}
export const MarkdownView = jest.fn()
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
export const htmlToMarkdown = jest.fn((html: string) => html)
export const apiVersion = '1.11.4'
export const requestUrl = jest.fn()
export const arrayBufferToBase64 = jest.fn((buffer: ArrayBuffer) =>
  Buffer.from(buffer).toString('base64'),
)
export const base64ToArrayBuffer = jest.fn((base64: string) => {
  const buf = Buffer.from(base64, 'base64')
  return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength)
})
