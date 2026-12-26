export const App = jest.fn()
export const Editor = jest.fn()
export const Keymap = {
  isModEvent: jest.fn(() => false),
}
export const MarkdownRenderer = {
  render: jest.fn().mockResolvedValue(undefined),
}
export const MarkdownView = jest.fn()
export class Modal {}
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
export const getAllTags = jest.fn(
  (cache: {
    tags?: { tag: string }[]
    frontmatter?: { tags?: string | string[]; tag?: string | string[] }
  }) => {
    const result: string[] = []
    if (cache?.tags) {
      for (const item of cache.tags) {
        if (item.tag) result.push(item.tag)
      }
    }
    const fmTags = cache?.frontmatter?.tags ?? cache?.frontmatter?.tag
    if (typeof fmTags === 'string') {
      for (const t of fmTags.split(/[,\s]+/).filter(Boolean)) {
        result.push(t.startsWith('#') ? t : `#${t}`)
      }
    } else if (Array.isArray(fmTags)) {
      for (const t of fmTags) {
        if (typeof t === 'string' && t.trim()) {
          const trimmed = t.trim()
          result.push(trimmed.startsWith('#') ? trimmed : `#${trimmed}`)
        }
      }
    }
    return result.length > 0 ? result : null
  },
)
export const loadPdfJs = jest.fn()
export const arrayBufferToBase64 = jest.fn((buffer: ArrayBuffer) =>
  Buffer.from(new Uint8Array(buffer)).toString('base64'),
)
