import { act, createRef } from 'react'
import { Root, createRoot } from 'react-dom/client'

import { ObsidianDropdown } from './ObsidianDropdown'
import { ObsidianTextArea, ObsidianTextAreaHandle } from './ObsidianTextArea'
import { ObsidianTextInput, ObsidianTextInputHandle } from './ObsidianTextInput'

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

  empty() {
    this.childNodes = []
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
}

class FakeTextAreaComponent {
  inputEl: NodeShim
  value = ''
  placeholder = ''
  onChangeCallback: ((value: string) => void) | null = null
  setValueSpy = jest.fn()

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

  setPlaceholder(placeholder: string) {
    this.placeholder = placeholder
    return this
  }

  setValue(value: string) {
    this.value = value
    this.setValueSpy(value)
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
  placeholder = ''
  onChangeCallback: ((value: string) => void) | null = null
  setValueSpy = jest.fn()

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

  setPlaceholder(placeholder: string) {
    this.placeholder = placeholder
    return this
  }

  setValue(value: string) {
    this.value = value
    this.setValueSpy(value)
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
  addOptionsSpy = jest.fn()
  setValueSpy = jest.fn()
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
    this.addOptionsSpy(options)
    return this
  }

  setValue(value: string) {
    this.value = value
    this.setValueSpy(value)
    return this
  }
}

let currentDoc: DocumentShim
const createdTextAreas: FakeTextAreaComponent[] = []
const createdTextInputs: FakeTextComponent[] = []
const createdDropdowns: FakeDropdownComponent[] = []

jest.mock(
  'obsidian',
  () => ({
    TextAreaComponent: function (containerEl: NodeShim) {
      return new FakeTextAreaComponent(containerEl)
    },
    TextComponent: function (containerEl: NodeShim) {
      return new FakeTextComponent(containerEl)
    },
    DropdownComponent: function (containerEl: NodeShim) {
      return new FakeDropdownComponent(containerEl)
    },
  }),
  { virtual: true },
)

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

function mount(element: React.ReactElement): {
  root: Root
  rerender: (next: React.ReactElement) => void
  unmount: () => void
} {
  const container = currentDoc.createElement('div')
  currentDoc.body.appendChild(container)
  const root = createRoot(container as unknown as HTMLElement)
  act(() => {
    root.render(element)
  })
  return {
    root,
    rerender: (next: React.ReactElement) => {
      act(() => {
        root.render(next)
      })
    },
    unmount: () => {
      act(() => {
        root.unmount()
      })
    },
  }
}

describe('ObsidianTextArea', () => {
  it('emits onChange immediately by default for modal compatibility', () => {
    const onChange = jest.fn()
    const { unmount } = mount(<ObsidianTextArea value="" onChange={onChange} />)

    const area = createdTextAreas[0]
    area.simulateInput('a')
    area.simulateInput('ab')

    expect(onChange).toHaveBeenCalledTimes(2)
    expect(onChange).toHaveBeenNthCalledWith(1, 'a')
    expect(onChange).toHaveBeenNthCalledWith(2, 'ab')
    unmount()
  })

  it('debounces 100 rapid keystrokes into a single onChange call after debounceMs', () => {
    const onChange = jest.fn()
    const { unmount } = mount(
      <ObsidianTextArea value="" onChange={onChange} debounceMs={300} />,
    )

    const area = createdTextAreas[0]
    area.inputEl.focus()
    let text = ''
    for (let i = 0; i < 100; i++) {
      text += 'a'
      area.simulateInput(text)
    }

    expect(onChange).not.toHaveBeenCalled()

    act(() => {
      jest.advanceTimersByTime(299)
    })
    expect(onChange).not.toHaveBeenCalled()

    act(() => {
      jest.advanceTimersByTime(1)
    })
    expect(onChange).toHaveBeenCalledTimes(1)
    expect(onChange).toHaveBeenCalledWith('a'.repeat(100))
    unmount()
  })

  it('flushes pending debounced value immediately on blur without duplicate timer emission', () => {
    const onChange = jest.fn()
    const { unmount } = mount(
      <ObsidianTextArea value="" onChange={onChange} debounceMs={300} />,
    )

    const area = createdTextAreas[0]
    area.inputEl.focus()
    area.simulateInput('draft prompt')
    expect(onChange).not.toHaveBeenCalled()

    act(() => {
      area.inputEl.blur()
    })
    expect(onChange).toHaveBeenCalledTimes(1)
    expect(onChange).toHaveBeenCalledWith('draft prompt')

    act(() => {
      jest.advanceTimersByTime(500)
    })
    expect(onChange).toHaveBeenCalledTimes(1)
    unmount()
  })

  it('flushes pending debounced value on unmount', () => {
    const onChange = jest.fn()
    const { unmount } = mount(
      <ObsidianTextArea value="" onChange={onChange} debounceMs={300} />,
    )

    const area = createdTextAreas[0]
    area.inputEl.focus()
    area.simulateInput('unsaved text')
    expect(onChange).not.toHaveBeenCalled()

    unmount()
    expect(onChange).toHaveBeenCalledTimes(1)
    expect(onChange).toHaveBeenCalledWith('unsaved text')
  })

  it('guards against overwriting newer keystrokes while focused and syncs skipped prop on blur', () => {
    const onChange = jest.fn()
    const { rerender, unmount } = mount(
      <ObsidianTextArea value="initial" onChange={onChange} debounceMs={300} />,
    )

    const area = createdTextAreas[0]
    area.setValueSpy.mockClear()

    area.inputEl.focus()
    area.simulateInput('user typing')

    // Delayed save callback arrives with an older value while focused.
    rerender(
      <ObsidianTextArea value="older" onChange={onChange} debounceMs={300} />,
    )
    expect(area.setValueSpy).not.toHaveBeenCalled()
    expect(area.getValue()).toBe('user typing')

    // Blurring flushes the pending edit without overwriting with stale 'older'.
    act(() => {
      area.inputEl.blur()
    })
    expect(onChange).toHaveBeenCalledWith('user typing')
    expect(area.setValueSpy).not.toHaveBeenCalled()

    // If focused again and an external prop change arrives with no pending edit,
    // blur applies the skipped value.
    area.inputEl.focus()
    rerender(
      <ObsidianTextArea
        value="external"
        onChange={onChange}
        debounceMs={300}
      />,
    )
    expect(area.setValueSpy).not.toHaveBeenCalled()

    act(() => {
      area.inputEl.blur()
    })
    expect(area.setValueSpy).toHaveBeenCalledWith('external')
    unmount()
  })

  it('supports imperative flush() and getValue() via ref', () => {
    const onChange = jest.fn()
    const ref = createRef<ObsidianTextAreaHandle>()
    const { unmount } = mount(
      <ObsidianTextArea
        ref={ref}
        value=""
        onChange={onChange}
        debounceMs={300}
      />,
    )

    const area = createdTextAreas[0]
    area.inputEl.focus()
    area.simulateInput('notes/**')
    expect(onChange).not.toHaveBeenCalled()
    expect(ref.current?.getValue()).toBe('notes/**')

    ref.current?.flush()
    expect(onChange).toHaveBeenCalledTimes(1)
    expect(onChange).toHaveBeenCalledWith('notes/**')

    act(() => {
      jest.advanceTimersByTime(500)
    })
    expect(onChange).toHaveBeenCalledTimes(1)
    unmount()
  })
})

describe('ObsidianTextInput', () => {
  it('emits onChange immediately by default', () => {
    const onChange = jest.fn()
    const { unmount } = mount(
      <ObsidianTextInput value="" onChange={onChange} />,
    )

    const input = createdTextInputs[0]
    input.simulateInput('1')
    input.simulateInput('10')

    expect(onChange).toHaveBeenCalledTimes(2)
    expect(onChange).toHaveBeenNthCalledWith(1, '1')
    expect(onChange).toHaveBeenNthCalledWith(2, '10')
    unmount()
  })

  it('debounces rapid keystrokes and flushes on blur and unmount', () => {
    const onChange = jest.fn()
    const { unmount } = mount(
      <ObsidianTextInput value="10" onChange={onChange} debounceMs={300} />,
    )

    const input = createdTextInputs[0]
    input.inputEl.focus()
    input.simulateInput('2')
    input.simulateInput('25')
    expect(onChange).not.toHaveBeenCalled()

    act(() => {
      jest.advanceTimersByTime(300)
    })
    expect(onChange).toHaveBeenCalledTimes(1)
    expect(onChange).toHaveBeenCalledWith('25')

    // Blur flushes immediately
    input.simulateInput('30')
    act(() => {
      input.inputEl.blur()
    })
    expect(onChange).toHaveBeenCalledTimes(2)
    expect(onChange).toHaveBeenNthCalledWith(2, '30')

    // Unmount flushes pending edit
    input.inputEl.focus()
    input.simulateInput('42')
    unmount()
    expect(onChange).toHaveBeenCalledTimes(3)
    expect(onChange).toHaveBeenNthCalledWith(3, '42')
  })

  it('guards against overwriting newer keystrokes while focused and syncs skipped prop on blur', () => {
    const onChange = jest.fn()
    const { rerender, unmount } = mount(
      <ObsidianTextInput
        value="initial"
        onChange={onChange}
        debounceMs={300}
      />,
    )

    const input = createdTextInputs[0]
    input.setValueSpy.mockClear()

    input.inputEl.focus()
    input.simulateInput('user typing')

    // Delayed save callback arrives with an older value while focused.
    rerender(
      <ObsidianTextInput value="older" onChange={onChange} debounceMs={300} />,
    )
    expect(input.setValueSpy).not.toHaveBeenCalled()
    expect(input.getValue()).toBe('user typing')

    // Blurring flushes the pending edit without overwriting with stale 'older'.
    act(() => {
      input.inputEl.blur()
    })
    expect(onChange).toHaveBeenCalledWith('user typing')
    expect(input.setValueSpy).not.toHaveBeenCalled()

    // If focused again and an external prop change arrives with no pending edit,
    // blur applies the skipped value.
    input.inputEl.focus()
    rerender(
      <ObsidianTextInput
        value="external"
        onChange={onChange}
        debounceMs={300}
      />,
    )
    expect(input.setValueSpy).not.toHaveBeenCalled()

    act(() => {
      input.inputEl.blur()
    })
    expect(input.setValueSpy).toHaveBeenCalledWith('external')
    unmount()
  })

  it('exposes imperative flush and getValue via ref', () => {
    const onChange = jest.fn()
    const ref = createRef<ObsidianTextInputHandle>()
    const { unmount } = mount(
      <ObsidianTextInput
        ref={ref}
        value="1000"
        onChange={onChange}
        debounceMs={300}
      />,
    )

    const input = createdTextInputs[0]
    input.inputEl.focus()
    input.simulateInput('2048')
    expect(onChange).not.toHaveBeenCalled()
    expect(ref.current?.getValue()).toBe('2048')

    ref.current?.flush()
    expect(onChange).toHaveBeenCalledTimes(1)
    expect(onChange).toHaveBeenCalledWith('2048')

    act(() => {
      jest.advanceTimersByTime(500)
    })
    expect(onChange).toHaveBeenCalledTimes(1)
    unmount()
  })

  it('catches rejected async onChange promises on blur and unmount without unhandled rejections', async () => {
    const onChange = jest.fn().mockRejectedValue(new Error('save failed'))
    const { unmount } = mount(
      <ObsidianTextInput value="10" onChange={onChange} debounceMs={300} />,
    )

    const input = createdTextInputs[0]
    input.inputEl.focus()
    input.simulateInput('20')

    await act(async () => {
      input.inputEl.blur()
      await Promise.resolve()
    })
    expect(onChange).toHaveBeenCalledWith('20')

    input.inputEl.focus()
    input.simulateInput('30')
    await act(async () => {
      unmount()
      await Promise.resolve()
    })
    expect(onChange).toHaveBeenCalledWith('30')
  })
})

describe('ObsidianDropdown', () => {
  it('skips selectEl.empty(), addOptions(), and setValue() when re-rendered with identical entries and value', () => {
    const onChange = jest.fn()
    const { rerender, unmount } = mount(
      <ObsidianDropdown
        value="gpt-4o"
        options={{ 'gpt-4o': 'gpt-4o', 'claude-3': 'claude-3' }}
        onChange={onChange}
      />,
    )

    const dropdown = createdDropdowns[0]
    expect(dropdown.emptySpy).toHaveBeenCalledTimes(1)
    expect(dropdown.addOptionsSpy).toHaveBeenCalledTimes(1)
    expect(dropdown.setValueSpy).toHaveBeenCalledTimes(1)

    // New object reference with identical keys/labels and same value
    rerender(
      <ObsidianDropdown
        value="gpt-4o"
        options={{ 'gpt-4o': 'gpt-4o', 'claude-3': 'claude-3' }}
        onChange={onChange}
      />,
    )
    expect(dropdown.emptySpy).toHaveBeenCalledTimes(1)
    expect(dropdown.addOptionsSpy).toHaveBeenCalledTimes(1)
    expect(dropdown.setValueSpy).toHaveBeenCalledTimes(1)

    // Value changes with identical options -> only setValue runs
    rerender(
      <ObsidianDropdown
        value="claude-3"
        options={{ 'gpt-4o': 'gpt-4o', 'claude-3': 'claude-3' }}
        onChange={onChange}
      />,
    )
    expect(dropdown.emptySpy).toHaveBeenCalledTimes(1)
    expect(dropdown.addOptionsSpy).toHaveBeenCalledTimes(1)
    expect(dropdown.setValueSpy).toHaveBeenCalledTimes(2)
    expect(dropdown.setValueSpy).toHaveBeenLastCalledWith('claude-3')

    // Option label changes -> empty, addOptions, and setValue run
    rerender(
      <ObsidianDropdown
        value="claude-3"
        options={{ 'gpt-4o': 'gpt-4o (Recommended)', 'claude-3': 'claude-3' }}
        onChange={onChange}
      />,
    )
    expect(dropdown.emptySpy).toHaveBeenCalledTimes(2)
    expect(dropdown.addOptionsSpy).toHaveBeenCalledTimes(2)
    expect(dropdown.setValueSpy).toHaveBeenCalledTimes(3)
    expect(dropdown.setValueSpy).toHaveBeenLastCalledWith('claude-3')

    unmount()
  })
})
