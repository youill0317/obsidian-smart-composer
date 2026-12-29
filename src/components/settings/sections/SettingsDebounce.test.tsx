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

import { RAGEngine } from '../../../core/rag/ragEngine'
import { VectorManager } from '../../../database/modules/vector/VectorManager'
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
  textContent: string | null = null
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
  disabled = false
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

  setDisabled(disabled: boolean) {
    this.disabled = disabled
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

const noticeMessages: string[] = []

jest.mock(
  'obsidian',
  () => ({
    App: jest.fn(),
    Plugin: class Plugin {},
    Notice: class Notice {
      message: string
      constructor(message: string) {
        this.message = message
        noticeMessages.push(message)
      }
      setMessage(message: string) {
        this.message = message
        noticeMessages.push(message)
        return this
      }
      hide() {}
    },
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
    requireApiVersion: () => false,
  }),
  { virtual: true },
)

jest.mock('../../../ChatView', () => ({ ChatView: class ChatView {} }))
jest.mock('../../../ApplyView', () => ({ ApplyView: class ApplyView {} }))
jest.mock('../../../settings/SettingTab', () => ({
  SmartComposerSettingTab: class SmartComposerSettingTab {},
}))
jest.mock('../../../core/mcp/mcpManager', () => ({
  McpManager: class McpManager {
    static TOOL_NAME_DELIMITER = '__'
  },
}))
jest.mock('../../../core/rag/embedding', () => ({
  getEmbeddingModelClient: jest.fn(() => ({
    id: 'openai/text-embedding-3-small',
    dimension: 1536,
    getEmbedding: jest.fn().mockResolvedValue([]),
  })),
}))
jest.mock('../../../core/rag/embeddingProvider', () => ({
  getEmbeddingProviderReadiness: jest.fn(() => ({
    ready: true,
  })),
  validateEmbeddingProviderSetup: jest.fn(),
}))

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
  noticeMessages.length = 0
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

function getTextContent(node: NodeShim): string {
  if (node.nodeType === 3) {
    return node.nodeValue ?? ''
  }
  const children = node.childNodes
    .map((child) => getTextContent(child))
    .join('')
  return children.length > 0 ? children : (node.textContent ?? '')
}

async function createRagIndexingHarness(
  saveDataImpl?: (settings: SmartComposerSettings) => Promise<void>,
) {
  const listeners = new Set<(settings: SmartComposerSettings) => void>()
  const saveData = jest.fn(
    saveDataImpl ?? (async () => Promise.resolve(undefined)),
  )
  const updateVaultIndexSpy = jest.fn().mockResolvedValue({
    indexedFiles: 3,
    failedFiles: [],
  })
  const vectorManager = {
    getEmbeddingStats: jest.fn().mockResolvedValue([]),
    updateVaultIndex: updateVaultIndexSpy,
  } as unknown as VectorManager

  let ragEngine: RAGEngine | null = null
  const store = new CredentialSettingsStore(
    undefined,
    saveData,
    jest.fn(),
    (saved) => {
      ragEngine?.setSettings(saved)
      for (const listener of listeners) {
        listener(saved)
      }
    },
  )
  await store.load(smartComposerSettingsSchema.parse({}))
  saveData.mockClear()

  ragEngine = new RAGEngine(store.settings, vectorManager)

  const addSettingsChangeListener = (
    listener: (settings: SmartComposerSettings) => void,
  ) => {
    listeners.add(listener)
    return () => {
      listeners.delete(listener)
    }
  }

  const plugin = Object.assign(
    Object.create(SmartComposerPlugin.prototype) as Record<string, unknown>,
    {
      app: { vault: {} },
      credentialStore: store,
      getVectorManager: jest.fn().mockResolvedValue(vectorManager),
      getRAGEngine: jest.fn().mockResolvedValue(ragEngine),
      consumePendingSettingsSection: jest.fn().mockReturnValue(false),
      registerTimeout: jest.fn(),
    },
  ) as unknown as SmartComposerPlugin

  return {
    store,
    saveData,
    ragEngine,
    vectorManager,
    updateVaultIndexSpy,
    plugin,
    addSettingsChangeListener,
  }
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

  it('awaits async saveData after Exclude patterns blur before Rebuild index snapshots ragOptions', async () => {
    let resolveSave!: () => void
    const {
      store,
      saveData,
      updateVaultIndexSpy,
      plugin,
      addSettingsChangeListener,
    } = await createRagIndexingHarness()

    saveData.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          resolveSave = resolve
        }),
    )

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

    const excludeArea = createdTextAreas.filter(
      (area) => area.inputEl.parentNode !== null,
    )[1]
    const rebuildBtn = createdButtons.find(
      (btn) => btn.buttonEl.parentNode !== null && btn.text === 'Rebuild index',
    )
    expect(rebuildBtn).toBeDefined()

    excludeArea.inputEl.focus()
    excludeArea.simulateInput('private/**\nsecrets/**')
    excludeArea.inputEl.blur()

    // Click Rebuild index while saveData is still pending.
    let clickPromise: Promise<void> | undefined
    await act(async () => {
      clickPromise = Promise.resolve(rebuildBtn?.onClickCallback?.())
      await Promise.resolve()
    })

    expect(updateVaultIndexSpy).not.toHaveBeenCalled()

    await act(async () => {
      resolveSave()
      await clickPromise
      await Promise.resolve()
    })

    expect(updateVaultIndexSpy).toHaveBeenCalledTimes(1)
    expect(updateVaultIndexSpy.mock.calls[0][1]).toMatchObject({
      excludePatterns: ['private/**', 'secrets/**'],
      reindexAll: true,
    })

    act(() => {
      root.unmount()
    })
  })

  it('flushes Include patterns and awaits persistence when clicking Update index within 300ms without blurring', async () => {
    let resolveSave!: () => void
    const {
      store,
      saveData,
      updateVaultIndexSpy,
      plugin,
      addSettingsChangeListener,
    } = await createRagIndexingHarness()

    saveData.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          resolveSave = resolve
        }),
    )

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

    const includeArea = createdTextAreas.filter(
      (area) => area.inputEl.parentNode !== null,
    )[0]
    const updateBtn = createdButtons.find(
      (btn) => btn.buttonEl.parentNode !== null && btn.text === 'Update index',
    )
    expect(updateBtn).toBeDefined()

    // Edit Include patterns without blurring and click Update index within 300ms.
    includeArea.inputEl.focus()
    includeArea.simulateInput('notes/**\nprojects/**')
    expect(saveData).not.toHaveBeenCalled()

    let clickPromise: Promise<void> | undefined
    await act(async () => {
      clickPromise = Promise.resolve(updateBtn?.onClickCallback?.())
      await Promise.resolve()
    })

    expect(saveData).toHaveBeenCalledTimes(1)
    expect(updateVaultIndexSpy).not.toHaveBeenCalled()

    await act(async () => {
      resolveSave()
      await clickPromise
      await Promise.resolve()
    })

    expect(updateVaultIndexSpy).toHaveBeenCalledTimes(1)
    expect(updateVaultIndexSpy.mock.calls[0][1]).toMatchObject({
      includePatterns: ['notes/**', 'projects/**'],
      reindexAll: false,
    })

    act(() => {
      root.unmount()
    })
  })

  it('flushes Chunk size on Rebuild index and passes the updated chunkSize to VectorManager.updateVaultIndex', async () => {
    let resolveSave!: () => void
    const {
      store,
      saveData,
      updateVaultIndexSpy,
      plugin,
      addSettingsChangeListener,
    } = await createRagIndexingHarness()

    saveData.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          resolveSave = resolve
        }),
    )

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

    const chunkSizeInput = createdTextInputs.filter(
      (input) => input.inputEl.parentNode !== null,
    )[0]
    const rebuildBtn = createdButtons.find(
      (btn) => btn.buttonEl.parentNode !== null && btn.text === 'Rebuild index',
    )
    expect(rebuildBtn).toBeDefined()

    chunkSizeInput.inputEl.focus()
    chunkSizeInput.simulateInput('512')
    chunkSizeInput.inputEl.blur()

    let clickPromise: Promise<void> | undefined
    await act(async () => {
      clickPromise = Promise.resolve(rebuildBtn?.onClickCallback?.())
      await Promise.resolve()
    })

    expect(updateVaultIndexSpy).not.toHaveBeenCalled()

    await act(async () => {
      resolveSave()
      await clickPromise
      await Promise.resolve()
    })

    expect(store.settings.ragOptions.chunkSize).toBe(512)
    expect(updateVaultIndexSpy).toHaveBeenCalledTimes(1)
    expect(updateVaultIndexSpy.mock.calls[0][1]).toMatchObject({
      chunkSize: 512,
      reindexAll: true,
    })

    act(() => {
      root.unmount()
    })
  })

  it('waits for in-flight settings persistence when runVaultIndex is triggered from the command palette', async () => {
    let resolveSave!: () => void
    const { store, saveData, updateVaultIndexSpy, plugin } =
      await createRagIndexingHarness()

    saveData.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          resolveSave = resolve
        }),
    )

    const pendingUpdate = store.update((current) => ({
      ...current,
      ragOptions: {
        ...current.ragOptions,
        chunkSize: 750,
        excludePatterns: ['drafts/**'],
      },
    }))

    const commandPromise = plugin.runVaultIndex({
      reindexAll: true,
      showNotice: true,
    })

    await Promise.resolve()
    expect(updateVaultIndexSpy).not.toHaveBeenCalled()

    resolveSave()
    await pendingUpdate
    await commandPromise

    expect(updateVaultIndexSpy).toHaveBeenCalledTimes(1)
    expect(updateVaultIndexSpy.mock.calls[0][1]).toMatchObject({
      chunkSize: 750,
      excludePatterns: ['drafts/**'],
      reindexAll: true,
    })
  })

  it.each(['', 'abc', '0', '-50', '12.5'])(
    'aborts indexing with clear error feedback when Chunk size is invalid (%p) and preserves saved chunkSize',
    async (invalidValue) => {
      const { store, updateVaultIndexSpy, plugin, addSettingsChangeListener } =
        await createRagIndexingHarness()
      const initialChunkSize = store.settings.ragOptions.chunkSize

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

      const chunkSizeInput = createdTextInputs.filter(
        (input) => input.inputEl.parentNode !== null,
      )[0]
      const rebuildBtn = createdButtons.find(
        (btn) =>
          btn.buttonEl.parentNode !== null && btn.text === 'Rebuild index',
      )

      chunkSizeInput.inputEl.focus()
      chunkSizeInput.simulateInput(invalidValue)

      await act(async () => {
        await rebuildBtn?.onClickCallback?.()
        await Promise.resolve()
      })

      expect(updateVaultIndexSpy).not.toHaveBeenCalled()
      expect(store.settings.ragOptions.chunkSize).toBe(initialChunkSize)
      expect(getTextContent(container)).toContain('Invalid chunk size')
      expect(rebuildBtn?.disabled).toBe(false)

      act(() => {
        root.unmount()
      })
    },
  )

  it('aborts indexing, clears loading state, and shows save error when saveData rejects during flush', async () => {
    const consoleErrorSpy = jest
      .spyOn(console, 'error')
      .mockImplementation(() => {})
    try {
      let rejectSave!: (error: Error) => void
      const {
        store,
        saveData,
        updateVaultIndexSpy,
        plugin,
        addSettingsChangeListener,
      } = await createRagIndexingHarness()

      saveData.mockImplementationOnce(
        () =>
          new Promise<void>((_resolve, reject) => {
            rejectSave = reject
          }),
      )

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

      const excludeArea = createdTextAreas.filter(
        (area) => area.inputEl.parentNode !== null,
      )[1]
      const updateBtn = createdButtons.find(
        (btn) =>
          btn.buttonEl.parentNode !== null && btn.text === 'Update index',
      )
      const rebuildBtn = createdButtons.find(
        (btn) =>
          btn.buttonEl.parentNode !== null && btn.text === 'Rebuild index',
      )

      excludeArea.inputEl.focus()
      excludeArea.simulateInput('private/**')

      let clickPromise: Promise<void> | undefined
      await act(async () => {
        clickPromise = Promise.resolve(rebuildBtn?.onClickCallback?.())
        await Promise.resolve()
      })

      expect(rebuildBtn?.disabled).toBe(true)

      await act(async () => {
        rejectSave(new Error('disk full'))
        await clickPromise
        await Promise.resolve()
      })

      expect(updateVaultIndexSpy).not.toHaveBeenCalled()
      expect(store.settings.ragOptions.excludePatterns).toEqual([])
      expect(rebuildBtn?.disabled).toBe(false)
      expect(updateBtn?.text).toBe('Update index')
      expect(getTextContent(container)).toContain('Settings could not be saved')

      act(() => {
        root.unmount()
      })
    } finally {
      consoleErrorSpy.mockRestore()
    }
  })
})
