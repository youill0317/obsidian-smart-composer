export const App = jest.fn()

export class Component {
  private _loaded = false
  private _children: Component[] = []
  private _cleanups: (() => unknown)[] = []

  load(): void {
    if (this._loaded) {
      return
    }
    this._loaded = true
    this.onload()
    for (const child of [...this._children]) {
      child.load()
    }
  }

  onload(): void {}

  unload(): void {
    if (!this._loaded) {
      return
    }
    this._loaded = false
    for (const child of [...this._children]) {
      child.unload()
    }
    this._children = []
    for (const cleanup of this._cleanups) {
      cleanup()
    }
    this._cleanups = []
    this.onunload()
  }

  onunload(): void {}

  addChild<T extends Component>(component: T): T {
    this._children.push(component)
    if (this._loaded) {
      component.load()
    }
    return component
  }

  removeChild<T extends Component>(component: T): T {
    const index = this._children.indexOf(component)
    if (index !== -1) {
      this._children.splice(index, 1)
    }
    component.unload()
    return component
  }

  register(cb: () => unknown): void {
    this._cleanups.push(cb)
  }
}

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
  isMacOS: false,
}
export const TFile = jest.fn()
export const TFolder = jest.fn()
export const Vault = jest.fn()
export const normalizePath = jest.fn((path: string) => path)
export const htmlToMarkdown = jest.fn((html: string) => html)
export const apiVersion = '1.11.4'
export const requestUrl = jest.fn()
