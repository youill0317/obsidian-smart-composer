import { App } from 'obsidian'
import {
  act,
  createContext,
  useContext,
  useEffect,
  useMemo,
  useState,
} from 'react'
import { Root, createRoot } from 'react-dom/client'

import SmartComposerPlugin from '../../../main'
import { CredentialSettingsStore } from '../../../settings/credentialSettingsStore'
import {
  SettingsSetter,
  SmartComposerSettings,
  smartComposerSettingsSchema,
} from '../../../settings/schema/setting.types'
import { findFilesMatchingPatterns } from '../../../utils/glob-utils'

import { ChatSection } from './ChatSection'
import { RAGSection } from './RAGSection'

type TestSettingsContextValue = {
  settings: SmartComposerSettings
  setSettings: SettingsSetter
}

const TestSettingsContext = createContext<TestSettingsContextValue | undefined>(
  undefined,
)

function TestSettingsProvider({
  children,
  settings: initialSettings,
  setSettings,
  addSettingsChangeListener,
}: {
  children: React.ReactNode
  settings: SmartComposerSettings
  setSettings: SettingsSetter
  addSettingsChangeListener: (
    listener: (newSettings: SmartComposerSettings) => void,
  ) => () => void
}) {
  const [settingsCached, setSettingsCached] = useState(initialSettings)

  useEffect(() => {
    return addSettingsChangeListener((newSettings) => {
      setSettingsCached(newSettings)
    })
  }, [addSettingsChangeListener])

  const value = useMemo(
    () => ({ settings: settingsCached, setSettings }),
    [settingsCached, setSettings],
  )

  return (
    <TestSettingsContext.Provider value={value}>
      {children}
    </TestSettingsContext.Provider>
  )
}

jest.mock('../../../contexts/settings-context', () => ({
  useSettings: () => {
    const ctx = useContext(TestSettingsContext)
    if (!ctx) {
      throw new Error('useSettings must be used within TestSettingsProvider')
    }
    return ctx
  },
}))

type Listener = () => void

class NodeShim {
  nodeType: number
  nodeName: string
  tagName?: string
  nodeValue: string | null = null
  childNodes: NodeShim[] = []
  parentNode: NodeShim | null = null
  ownerDocument: DocumentShim | null = null
  style: Record<string, string> = {}
  className = ''
  type = 'text'
  private listeners = new Map<string, Set<Listener>>()

  constructor(nodeType: number, nodeName: string) {
    this.nodeType = nodeType
    this.nodeName = nodeName
  }

  appendChild(child: NodeShim) {
    if (child.parentNode) child.parentNode.removeChild(child)
    child.parentNode = this
    this.childNodes.push(child)
    return child
  }

  insertBefore(child: NodeShim, before: NodeShim | null) {
    if (child.parentNode) child.parentNode.removeChild(child)
    child.parentNode = this
    const idx = before ? this.childNodes.indexOf(before) : -1
    if (idx === -1) this.childNodes.push(child)
    else this.childNodes.splice(idx, 0, child)
    return child
  }

  removeChild(child: NodeShim) {
    const idx = this.childNodes.indexOf(child)
    if (idx !== -1) this.childNodes.splice(idx, 1)
    child.parentNode = null
    return child
  }

  remove() {
    if (this.parentNode) {
      this.parentNode.removeChild(this)
    }
  }

  setAttrs(attrs: Record<string, string>) {
    if (attrs.class !== undefined) this.className = attrs.class
  }

  setAttribute(name: string, value: string) {
    if (name === 'class') this.className = value
  }

  removeAttribute(name: string) {
    if (name === 'class') this.className = ''
  }

  addEventListener(event: string, listener: Listener) {
    const set = this.listeners.get(event) ?? new Set<Listener>()
    set.add(listener)
    this.listeners.set(event, set)
  }

  removeEventListener(event: string, listener: Listener) {
    this.listeners.get(event)?.delete(listener)
  }

  dispatchEvent(event: string) {
    for (const listener of this.listeners.get(event) ?? []) {
      listener()
    }
  }

  focus() {
    if (this.ownerDocument) {
      this.ownerDocument.activeElement = this
    }
  }

  blur() {
    if (this.ownerDocument && this.ownerDocument.activeElement === this) {
      this.ownerDocument.activeElement = this.ownerDocument.body
    }
    this.dispatchEvent('blur')
  }
}

class DocumentShim extends NodeShim {
  body: NodeShim
  activeElement: NodeShim
  defaultView: typeof globalThis

  constructor() {
    super(9, '#document')
    this.body = new NodeShim(1, 'BODY')
    this.body.ownerDocument = this
    this.activeElement = this.body
    this.defaultView = globalThis
  }

  createElement(tag: string) {
    const el = new NodeShim(1, tag.toUpperCase())
    el.ownerDocument = this
    el.tagName = tag.toUpperCase()
    return el
  }

  createElementNS(_ns: string, tag: string) {
    return this.createElement(tag)
  }

  createTextNode(text: string) {
    const t = new NodeShim(3, '#text')
    t.nodeValue = String(text)
    t.ownerDocument = this
    return t
  }

  createComment(text: string) {
    const c = new NodeShim(8, '#comment')
    c.nodeValue = String(text)
    c.ownerDocument = this
    return c
  }

  getElementById() {
    return null
  }
}

class FakeTextAreaComponent {
  inputEl: NodeShim
  value = ''
  onChangeCallback: ((value: string) => void) | null = null

  constructor(containerEl: NodeShim) {
    const doc = containerEl.ownerDocument ?? currentDoc
    this.inputEl = doc.createElement('textarea')
    containerEl.appendChild(this.inputEl)
    createdTextAreas.push(this)
  }

  onChange(cb: (value: string) => void) {
    this.onChangeCallback = cb
    return this
  }

  setPlaceholder() {
    return this
  }

  setValue(value: string) {
    this.value = value
    return this
  }

  getValue() {
    return this.value
  }

  simulateInput(nextValue: string) {
    this.value = nextValue
    this.onChangeCallback?.(nextValue)
  }
}

class FakeTextComponent {
  inputEl: NodeShim
  value = ''
  onChangeCallback: ((value: string) => void) | null = null

  constructor(containerEl: NodeShim) {
    const doc = containerEl.ownerDocument ?? currentDoc
    this.inputEl = doc.createElement('input')
    containerEl.appendChild(this.inputEl)
    createdTextInputs.push(this)
  }

  onChange(cb: (value: string) => void) {
    this.onChangeCallback = cb
    return this
  }

  setPlaceholder() {
    return this
  }

  setValue(value: string) {
    this.value = value
    return this
  }

  getValue() {
    return this.value
  }

  simulateInput(nextValue: string) {
    this.value = nextValue
    this.onChangeCallback?.(nextValue)
  }
}

class FakeDropdownComponent {
  selectEl: NodeShim & { empty: jest.Mock }
  value = ''
  options: Record<string, string> = {}
  onChangeCallback: ((value: string) => void) | null = null
  emptySpy = jest.fn()

  constructor(containerEl: NodeShim) {
    const doc = containerEl.ownerDocument ?? currentDoc
    const el = doc.createElement('select') as NodeShim & { empty: jest.Mock }
    el.empty = this.emptySpy
    this.selectEl = el
    containerEl.appendChild(this.selectEl)
    createdDropdowns.push(this)
  }

  onChange(cb: (value: string) => void) {
    this.onChangeCallback = cb
    return this
  }

  addOptions(options: Record<string, string>) {
    this.options = { ...options }
    return this
  }

  setValue(value: string) {
    this.value = value
    return this
  }
}

class FakeToggleComponent {
  toggleEl: NodeShim
  constructor(containerEl: NodeShim) {
    const doc = containerEl.ownerDocument ?? currentDoc
    this.toggleEl = doc.createElement('input')
    containerEl.appendChild(this.toggleEl)
  }
  onChange() {
    return this
  }
  setValue() {
    return this
  }
}

class FakeButtonComponent {
  buttonEl: NodeShim
  text = ''
  onClickCallback: (() => void | Promise<void>) | null = null

  constructor(containerEl: NodeShim) {
    const doc = containerEl.ownerDocument ?? currentDoc
    this.buttonEl = doc.createElement('button')
    containerEl.appendChild(this.buttonEl)
    createdButtons.push(this)
  }

  setButtonText(text: string) {
    this.text = text
    return this
  }

  setIcon() {
    return this
  }

  setTooltip() {
    return this
  }

  setCta() {
    return this
  }

  setDisabled() {
    return this
  }

  onClick(cb: () => void | Promise<void>) {
    this.onClickCallback = cb
    return this
  }
}

class FakeSetting {
  settingEl: NodeShim
  nameEl: NodeShim
  containerEl: NodeShim

  constructor(containerEl: NodeShim) {
    const doc = containerEl.ownerDocument ?? currentDoc
    this.containerEl = containerEl
    this.settingEl = doc.createElement('div')
    this.nameEl = doc.createElement('div')
    containerEl.appendChild(this.settingEl)
  }

  setName() {
    return this
  }

  setDesc() {
    return this
  }

  setHeading() {
    return this
  }

  clear() {
    this.settingEl.remove()
    return this
  }

  addTextArea(cb: (component: FakeTextAreaComponent) => void) {
    cb(new FakeTextAreaComponent(this.settingEl))
    return this
  }

  addText(cb: (component: FakeTextComponent) => void) {
    cb(new FakeTextComponent(this.settingEl))
    return this
  }

  addDropdown(cb: (component: FakeDropdownComponent) => void) {
    cb(new FakeDropdownComponent(this.settingEl))
    return this
  }

  addToggle(cb: (component: FakeToggleComponent) => void) {
    cb(new FakeToggleComponent(this.settingEl))
    return this
  }

  addButton(cb: (component: FakeButtonComponent) => void) {
    cb(new FakeButtonComponent(this.settingEl))
    return this
  }
}

let currentDoc: DocumentShim
const createdTextAreas: FakeTextAreaComponent[] = []
const createdTextInputs: FakeTextComponent[] = []
const createdDropdowns: FakeDropdownComponent[] = []
const createdButtons: FakeButtonComponent[] = []
const includedModalOpenSpy = jest.fn()
const excludedModalOpenSpy = jest.fn()

jest.mock(
  'obsidian',
  () => ({
    App: jest.fn(),
    Setting: function (containerEl: NodeShim) {
      return new FakeSetting(containerEl)
    },
    TextAreaComponent: function (containerEl: NodeShim) {
      return new FakeTextAreaComponent(containerEl)
    },
    TextComponent: function (containerEl: NodeShim) {
      return new FakeTextComponent(containerEl)
    },
    DropdownComponent: function (containerEl: NodeShim) {
      return new FakeDropdownComponent(containerEl)
    },
    ToggleComponent: function (containerEl: NodeShim) {
      return new FakeToggleComponent(containerEl)
    },
    ButtonComponent: function (containerEl: NodeShim) {
      return new FakeButtonComponent(containerEl)
    },
    Modal: class Modal {},
    Platform: { isDesktop: true, isMobile: false },
  }),
  { virtual: true },
)

jest.mock('../../../utils/glob-utils', () => ({
  findFilesMatchingPatterns: jest.fn().mockResolvedValue([]),
}))

jest.mock('../../../contexts/app-context', () => ({
  useApp: () => ({}),
}))

jest.mock('../modals/EmbeddingDbManageModal', () => ({
  EmbeddingDbManageModal: jest.fn(),
}))

jest.mock('../modals/IncludedFilesModal', () => ({
  IncludedFilesModal: jest.fn().mockImplementation(function (
    _app: unknown,
    files: unknown,
    patterns: unknown,
  ) {
    return {
      open: () => {
        includedModalOpenSpy(files, patterns)
      },
    }
  }),
}))

jest.mock('../modals/ExcludedFilesModal', () => ({
  ExcludedFilesModal: jest.fn().mockImplementation(function (
    _app: unknown,
    files: unknown,
  ) {
    return {
      open: () => {
        excludedModalOpenSpy(files)
      },
    }
  }),
}))

const globalObj = globalThis as unknown as Record<string, unknown>
const originalGlobals = {
  document: globalObj.document,
  window: globalObj.window,
  Node: globalObj.Node,
  Element: globalObj.Element,
  HTMLElement: globalObj.HTMLElement,
  HTMLIFrameElement: globalObj.HTMLIFrameElement,
  IS_REACT_ACT_ENVIRONMENT: globalObj.IS_REACT_ACT_ENVIRONMENT,
}

beforeEach(() => {
  jest.useFakeTimers()
  createdTextAreas.length = 0
  createdTextInputs.length = 0
  createdDropdowns.length = 0
  createdButtons.length = 0
  includedModalOpenSpy.mockReset()
  excludedModalOpenSpy.mockReset()
  ;(findFilesMatchingPatterns as jest.Mock).mockClear()

  currentDoc = new DocumentShim()
  globalObj.document = currentDoc
  globalObj.window = globalThis
  globalObj.Node = NodeShim
  globalObj.Element = NodeShim
  globalObj.HTMLElement = NodeShim
  globalObj.HTMLIFrameElement = class HTMLIFrameElement extends NodeShim {}
  globalObj.IS_REACT_ACT_ENVIRONMENT = true
})

afterEach(() => {
  jest.useRealTimers()
  globalObj.document = originalGlobals.document
  globalObj.window = originalGlobals.window
  globalObj.Node = originalGlobals.Node
  globalObj.Element = originalGlobals.Element
  globalObj.HTMLElement = originalGlobals.HTMLElement
  globalObj.HTMLIFrameElement = originalGlobals.HTMLIFrameElement
  globalObj.IS_REACT_ACT_ENVIRONMENT = originalGlobals.IS_REACT_ACT_ENVIRONMENT
})

async function createStoreHarness() {
  const listeners = new Set<(settings: SmartComposerSettings) => void>()
  const saveData = jest.fn().mockResolvedValue(undefined)
  const store = new CredentialSettingsStore(
    undefined,
    saveData,
    jest.fn(),
    (saved) => {
      for (const listener of listeners) {
        listener(saved)
      }
    },
  )
  await store.load(smartComposerSettingsSchema.parse({}))
  saveData.mockClear()

  const updateSpy = jest.spyOn(store, 'update')
  const addSettingsChangeListener = (
    listener: (settings: SmartComposerSettings) => void,
  ) => {
    listeners.add(listener)
    return () => {
      listeners.delete(listener)
    }
  }

  return { store, saveData, updateSpy, addSettingsChangeListener }
}

describe('Settings input debouncing and dropdown/RAG guards', () => {
  it('commits a 100-character systemPrompt edit in ChatSection with one store.update, one saveData, and zero dropdown rebuilds', async () => {
    const { store, saveData, updateSpy, addSettingsChangeListener } =
      await createStoreHarness()

    const container = currentDoc.createElement('div')
    currentDoc.body.appendChild(container)
    const root: Root = createRoot(container as unknown as HTMLElement)

    act(() => {
      root.render(
        <TestSettingsProvider
          settings={store.settings}
          setSettings={(update) => store.update(update)}
          addSettingsChangeListener={addSettingsChangeListener}
        >
          <ChatSection />
        </TestSettingsProvider>,
      )
    })

    const activeDropdowns = createdDropdowns.filter(
      (dropdown) => dropdown.selectEl.parentNode !== null,
    )
    const activeTextAreas = createdTextAreas.filter(
      (area) => area.inputEl.parentNode !== null,
    )

    expect(activeDropdowns).toHaveLength(3)
    const sendShortcut = activeDropdowns.find(
      (dropdown) => 'shift-enter' in dropdown.options,
    )
    expect(sendShortcut?.value).toBe('enter')
    await act(async () => {
      sendShortcut?.onChangeCallback?.('shift-enter')
      await Promise.resolve()
    })
    expect(store.settings.chatOptions.sendShortcut).toBe('shift-enter')
    expect(updateSpy).toHaveBeenCalledTimes(1)
    expect(saveData).toHaveBeenCalledTimes(1)
    updateSpy.mockClear()
    saveData.mockClear()

    // Clear dropdown empty() calls before editing the prompt.
    for (const dropdown of activeDropdowns) {
      dropdown.emptySpy.mockClear()
    }

    const systemPromptArea = activeTextAreas[0]
    systemPromptArea.inputEl.focus()

    let prompt = ''
    for (let i = 0; i < 100; i++) {
      prompt += 'x'
      systemPromptArea.simulateInput(prompt)
    }

    expect(updateSpy).not.toHaveBeenCalled()
    expect(saveData).not.toHaveBeenCalled()

    await act(async () => {
      jest.advanceTimersByTime(300)
      await Promise.resolve()
    })

    expect(updateSpy).toHaveBeenCalledTimes(1)
    expect(saveData).toHaveBeenCalledTimes(1)
    expect(store.settings.systemPrompt).toBe('x'.repeat(100))

    // Dropdowns must not rebuild their selectEl on systemPrompt save.
    for (const dropdown of activeDropdowns) {
      expect(dropdown.emptySpy).not.toHaveBeenCalled()
    }

    // Invalid intermediate numeric input must not overwrite saved maxAutoIterations.
    const activeTextInputs = createdTextInputs.filter(
      (input) => input.inputEl.parentNode !== null,
    )
    const maxAutoInput = activeTextInputs[0]
    const initialMaxAuto = store.settings.chatOptions.maxAutoIterations
    maxAutoInput.inputEl.focus()
    maxAutoInput.simulateInput('')
    await act(async () => {
      jest.advanceTimersByTime(300)
      await Promise.resolve()
    })
    expect(updateSpy).toHaveBeenCalledTimes(1)
    expect(store.settings.chatOptions.maxAutoIterations).toBe(initialMaxAuto)

    maxAutoInput.simulateInput('12')
    await act(async () => {
      jest.advanceTimersByTime(300)
      await Promise.resolve()
    })
    expect(updateSpy).toHaveBeenCalledTimes(2)
    expect(store.settings.chatOptions.maxAutoIterations).toBe(12)

    // Unmounting with an unflushed edit still commits the final value.
    systemPromptArea.inputEl.focus()
    systemPromptArea.simulateInput('final before unmount')
    expect(updateSpy).toHaveBeenCalledTimes(2)

    await act(async () => {
      root.unmount()
      await Promise.resolve()
    })

    expect(updateSpy).toHaveBeenCalledTimes(3)
    expect(saveData).toHaveBeenCalledTimes(3)
    expect(store.settings.systemPrompt).toBe('final before unmount')
  })

  it('flushes includePatterns and excludePatterns when clicking Test patterns in RAGSection before debounce expires', async () => {
    const { store, updateSpy, addSettingsChangeListener } =
      await createStoreHarness()

    const mockVault = {}
    const plugin = {
      app: { vault: mockVault },
      getVectorManager: jest.fn().mockResolvedValue({
        getEmbeddingStats: jest.fn().mockResolvedValue([]),
      }),
      consumePendingSettingsSection: jest.fn().mockReturnValue(false),
    } as unknown as SmartComposerPlugin

    const container = currentDoc.createElement('div')
    currentDoc.body.appendChild(container)
    const root: Root = createRoot(container as unknown as HTMLElement)

    await act(async () => {
      root.render(
        <TestSettingsProvider
          settings={store.settings}
          setSettings={(update) => store.update(update)}
          addSettingsChangeListener={addSettingsChangeListener}
        >
          <RAGSection app={{} as App} plugin={plugin} />
        </TestSettingsProvider>,
      )
      await Promise.resolve()
    })

    const activeTextAreas = createdTextAreas.filter(
      (area) => area.inputEl.parentNode !== null,
    )
    const includeArea = activeTextAreas[0]
    const excludeArea = activeTextAreas[1]
    const testPatternButtons = createdButtons.filter(
      (btn) => btn.buttonEl.parentNode !== null && btn.text === 'Test patterns',
    )
    expect(testPatternButtons).toHaveLength(2)

    // Type include patterns and immediately click Test patterns before 300ms
    includeArea.inputEl.focus()
    includeArea.simulateInput('notes/**\njournal/**')
    expect(updateSpy).not.toHaveBeenCalled()

    await act(async () => {
      await testPatternButtons[0].onClickCallback?.()
      await Promise.resolve()
    })

    expect(findFilesMatchingPatterns).toHaveBeenCalledWith(
      ['notes/**', 'journal/**'],
      mockVault,
    )
    expect(includedModalOpenSpy).toHaveBeenCalledWith(
      [],
      ['notes/**', 'journal/**'],
    )
    expect(store.settings.ragOptions.includePatterns).toEqual([
      'notes/**',
      'journal/**',
    ])

    // Type exclude patterns and immediately click Test patterns before 300ms
    excludeArea.inputEl.focus()
    excludeArea.simulateInput('archive/**\nprivate/**')

    await act(async () => {
      await testPatternButtons[1].onClickCallback?.()
      await Promise.resolve()
    })

    expect(findFilesMatchingPatterns).toHaveBeenLastCalledWith(
      ['archive/**', 'private/**'],
      mockVault,
    )
    expect(excludedModalOpenSpy).toHaveBeenCalledWith([])
    expect(store.settings.ragOptions.excludePatterns).toEqual([
      'archive/**',
      'private/**',
    ])

    act(() => {
      root.unmount()
    })
  })
})
