import { DRAG_DROP_PASTE } from '@lexical/rich-text'
import {
  KEY_ENTER_COMMAND,
  LexicalEditor,
  PASTE_COMMAND,
  SerializedEditorState,
} from 'lexical'
import { ReactNode, act, createRef, forwardRef, useEffect } from 'react'
import { Root, createRoot } from 'react-dom/client'

import { Mentionable } from '../../../types/mentionable'

import ChatUserInput from './ChatUserInput'
import LexicalContentEditable from './LexicalContentEditable'
import { MentionNode } from './plugins/mention/MentionNode'
import { NodeMutations } from './plugins/on-mutation/OnMutationPlugin'

// Minimal DOM shim so React 18 createRoot can run in Jest's node environment.
class NodeShim {
  nodeType: number
  nodeName: string
  tagName?: string
  nodeValue: string | null = null
  childNodes: NodeShim[] = []
  parentNode: NodeShim | null = null
  ownerDocument: DocumentShim | null = null
  style: Record<string, string> = {}
  attributes = new Map<string, string>()
  className = ''
  _listeners: Record<string, ((...args: unknown[]) => void)[]> = {}

  constructor(nodeType: number, nodeName: string) {
    this.nodeType = nodeType
    this.nodeName = nodeName
  }

  get firstChild() {
    return this.childNodes[0] ?? null
  }

  get nextSibling(): NodeShim | null {
    if (!this.parentNode) return null
    const i = this.parentNode.childNodes.indexOf(this)
    return this.parentNode.childNodes[i + 1] ?? null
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

  setAttribute(k: string, v: string) {
    this.attributes.set(k, String(v))
  }

  removeAttribute(k: string) {
    this.attributes.delete(k)
  }

  addEventListener(type: string, fn: (...args: unknown[]) => void) {
    ;(this._listeners[type] ||= []).push(fn)
  }

  removeEventListener(type: string, fn: (...args: unknown[]) => void) {
    if (!this._listeners[type]) return
    this._listeners[type] = this._listeners[type].filter((f) => f !== fn)
  }
}

class DocumentShim extends NodeShim {
  documentElement: NodeShim
  body: NodeShim
  activeElement: NodeShim
  defaultView: typeof globalThis

  constructor() {
    super(9, '#document')
    this.documentElement = new NodeShim(1, 'HTML')
    this.body = new NodeShim(1, 'BODY')
    this.documentElement.ownerDocument = this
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
}

function installDomShim() {
  const doc = new DocumentShim()
  const g = globalThis as Record<string, unknown>
  g.window = globalThis
  g.document = doc
  g.HTMLElement = NodeShim
  g.Element = NodeShim
  g.Node = NodeShim
  g.HTMLIFrameElement = class HTMLIFrameElement extends NodeShim {}
  g.IS_REACT_ACT_ENVIRONMENT = true
  g.requestAnimationFrame = (cb: () => void) => {
    cb()
    return 0
  }
  return doc
}

type UpdateListenerPayload = {
  editorState: { toJSON: jest.Mock<SerializedEditorState, []> }
  dirtyElements: Map<string, boolean>
  dirtyLeaves: Set<string>
  prevEditorState: { isEmpty: () => boolean }
  tags: Set<string>
}

type UpdateListener = (payload: UpdateListenerPayload) => void
type CommandListener = (payload: unknown) => boolean

function createMockEditor(serializedState: SerializedEditorState) {
  const updateListeners: UpdateListener[] = []
  const unregisterUpdate = jest.fn()
  const unregisterMutation = jest.fn()
  const commandListeners = new Map<unknown, CommandListener[]>()
  const unregisterByCommand = new Map<unknown, jest.Mock>()
  const registerCountByCommand = new Map<unknown, number>()

  const getEditorStateToJSON = jest.fn(() => serializedState)

  const editor = {
    getEditorState: jest.fn(() => ({
      toJSON: getEditorStateToJSON,
      _nodeMap: new Map(),
    })),
    read: jest.fn((cb: () => unknown) => cb()),
    update: jest.fn((cb: () => void) => cb()),
    registerUpdateListener: jest.fn((listener: UpdateListener) => {
      updateListeners.push(listener)
      return unregisterUpdate
    }),
    registerMutationListener: jest.fn(() => {
      return unregisterMutation
    }),
    registerCommand: jest.fn(
      (command: unknown, listener: CommandListener, _priority: number) => {
        const list = commandListeners.get(command) ?? []
        list.push(listener)
        commandListeners.set(command, list)
        registerCountByCommand.set(
          command,
          (registerCountByCommand.get(command) ?? 0) + 1,
        )
        let unregister = unregisterByCommand.get(command)
        if (!unregister) {
          unregister = jest.fn()
          unregisterByCommand.set(command, unregister)
        }
        return unregister
      },
    ),
  }

  return {
    editor: editor as unknown as LexicalEditor,
    raw: editor,
    updateListeners,
    unregisterUpdate,
    unregisterMutation,
    commandListeners,
    unregisterByCommand,
    registerCountByCommand,
    getEditorStateToJSON,
  }
}

let activeMockEditor: LexicalEditor | null = null
let submitButtonOnClick: (() => void) | null = null
let vaultChatButtonOnClick: (() => void) | null = null
let capturedContentEditableOnFocus: (() => void) | undefined
let capturedMentionOnTrigger: (() => void) | undefined
const mockWarmupCancelFns: jest.Mock[] = []
const mockWarmupFuzzySearchTargets = jest.fn((_app: unknown) => {
  const cancel = jest.fn()
  mockWarmupCancelFns.push(cancel)
  return cancel
})

jest.mock('clsx', () => ({
  __esModule: true,
  default: (...args: unknown[]) => args.filter(Boolean).join(' '),
}))

jest.mock('obsidian', () => ({
  Platform: {
    isDesktop: false,
    isMacOS: true,
  },
}))

jest.mock('../../../utils/fuzzy-search', () => ({
  fuzzySearch: jest.fn(() => []),
  warmupFuzzySearchTargets: (app: unknown) => mockWarmupFuzzySearchTargets(app),
}))

jest.mock('../../../contexts/app-context', () => {
  const app = {
    vault: {
      getFileByPath: () => null,
      getFolderByPath: () => null,
    },
  }
  return { useApp: () => app }
})

jest.mock('@lexical/react/LexicalComposer', () => ({
  LexicalComposer: ({ children }: { children: ReactNode }) => <>{children}</>,
}))

jest.mock('@lexical/react/LexicalComposerContext', () => ({
  useLexicalComposerContext: () => [activeMockEditor],
}))

jest.mock('@lexical/react/LexicalRichTextPlugin', () => ({
  RichTextPlugin: ({ contentEditable }: { contentEditable: ReactNode }) => (
    <>{contentEditable}</>
  ),
}))

jest.mock('@lexical/react/LexicalContentEditable', () => ({
  ContentEditable: forwardRef<HTMLDivElement, { onFocus?: () => void }>(
    function MockContentEditable({ onFocus }, _ref) {
      capturedContentEditableOnFocus = onFocus
      return null
    },
  ),
}))

jest.mock('@lexical/react/LexicalHistoryPlugin', () => ({
  HistoryPlugin: () => null,
}))

jest.mock('@lexical/react/LexicalErrorBoundary', () => ({
  LexicalErrorBoundary: () => null,
}))

jest.mock('@lexical/react/LexicalEditorRefPlugin', () => ({
  EditorRefPlugin: ({
    editorRef,
  }: {
    editorRef: { current: LexicalEditor | null }
  }) => {
    useEffect(() => {
      editorRef.current = activeMockEditor
    }, [editorRef])
    return null
  },
}))

jest.mock('./plugins/mention/MentionPlugin', () => ({
  __esModule: true,
  default: ({ onMentionTrigger }: { onMentionTrigger?: () => void }) => {
    capturedMentionOnTrigger = onMentionTrigger
    return null
  },
}))

jest.mock('./plugins/no-format/NoFormatPlugin', () => ({
  __esModule: true,
  default: () => null,
}))

jest.mock('./plugins/mention/AutoLinkMentionPlugin', () => ({
  __esModule: true,
  default: () => null,
}))

let capturedTemplatePluginEnableCompactCommand: boolean | undefined

jest.mock('./plugins/template/TemplatePlugin', () => ({
  __esModule: true,
  default: ({ enableCompactCommand }: { enableCompactCommand?: boolean }) => {
    capturedTemplatePluginEnableCompactCommand = enableCompactCommand
    return null
  },
}))

jest.mock('./plugins/template/CreateTemplatePopoverPlugin', () => ({
  __esModule: true,
  default: () => null,
}))

jest.mock('./ImageUploadButton', () => ({
  ImageUploadButton: () => null,
}))

jest.mock('./LiveVoiceButton', () => ({
  LiveVoiceButton: () => null,
}))

jest.mock('./MentionableBadge', () => ({
  __esModule: true,
  default: () => null,
}))

jest.mock('./MentionableContentPreview', () => ({
  MentionableContentPreview: () => null,
}))

jest.mock('./ModelSelect', () => ({
  ModelSelect: () => null,
}))

jest.mock('./ToolBadge', () => ({
  __esModule: true,
  default: () => null,
}))

jest.mock('./SubmitButton', () => ({
  SubmitButton: ({ onClick }: { onClick: () => void }) => {
    submitButtonOnClick = onClick
    return null
  },
}))

jest.mock('./VaultChatButton', () => ({
  VaultChatButton: ({ onClick }: { onClick: () => void }) => {
    vaultChatButtonOnClick = onClick
    return null
  },
}))

function makeEditorState(text: string): SerializedEditorState {
  return {
    root: {
      children: [
        {
          children: [
            {
              detail: 0,
              format: 0,
              mode: 'normal',
              style: '',
              text,
              type: 'text',
              version: 1,
            },
          ],
          direction: 'ltr',
          format: '',
          indent: 0,
          type: 'paragraph',
          version: 1,
        },
      ],
      direction: 'ltr',
      format: '',
      indent: 0,
      type: 'root',
      version: 1,
    },
  } as unknown as SerializedEditorState
}

describe('LexicalContentEditable and ChatUserInput plugin stability', () => {
  let doc: DocumentShim
  let root: Root

  beforeEach(() => {
    doc = installDomShim()
    submitButtonOnClick = null
    vaultChatButtonOnClick = null
    capturedContentEditableOnFocus = undefined
    capturedMentionOnTrigger = undefined
    mockWarmupFuzzySearchTargets.mockClear()
    mockWarmupCancelFns.length = 0
    const container = doc.createElement('div') as unknown as HTMLElement
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => {
      root.unmount()
    })
  })

  it('passes ignoreSelectionChange={true} to OnChangePlugin so cursor-only updates skip toJSON()', () => {
    const serialized = makeEditorState('hello')
    const mock = createMockEditor(serialized)
    activeMockEditor = mock.editor

    const onChange = jest.fn()
    const editorRef = createRef<LexicalEditor>()
    const contentEditableRef = createRef<HTMLDivElement>()

    act(() => {
      root.render(
        <LexicalContentEditable
          editorRef={editorRef}
          contentEditableRef={contentEditableRef}
          onChange={onChange}
        />,
      )
    })

    expect(mock.raw.registerUpdateListener).toHaveBeenCalledTimes(1)
    const updateListener = mock.updateListeners[0]
    expect(updateListener).toBeDefined()

    // Selection-only change: dirtyElements and dirtyLeaves are both empty
    const toJsonSelectionOnly = jest.fn(() => serialized)
    updateListener({
      editorState: { toJSON: toJsonSelectionOnly },
      dirtyElements: new Map(),
      dirtyLeaves: new Set(),
      prevEditorState: { isEmpty: () => false },
      tags: new Set(),
    })

    expect(toJsonSelectionOnly).not.toHaveBeenCalled()
    expect(onChange).not.toHaveBeenCalled()

    // Actual text edit: dirtyLeaves is non-empty
    const toJsonTextEdit = jest.fn(() => serialized)
    updateListener({
      editorState: { toJSON: toJsonTextEdit },
      dirtyElements: new Map(),
      dirtyLeaves: new Set(['leaf-1']),
      prevEditorState: { isEmpty: () => false },
      tags: new Set(),
    })

    expect(toJsonTextEdit).toHaveBeenCalledTimes(1)
    expect(onChange).toHaveBeenCalledTimes(1)
    expect(onChange).toHaveBeenCalledWith(serialized)
  })

  it('omits OnChangePlugin when onChange is not provided', () => {
    const mock = createMockEditor(makeEditorState('template'))
    activeMockEditor = mock.editor

    const editorRef = createRef<LexicalEditor>()
    const contentEditableRef = createRef<HTMLDivElement>()

    act(() => {
      root.render(
        <LexicalContentEditable
          editorRef={editorRef}
          contentEditableRef={contentEditableRef}
        />,
      )
    })

    expect(mock.raw.registerUpdateListener).not.toHaveBeenCalled()
  })

  it('registers all 5 Lexical plugins once per mount and causes zero unregister/re-register churn across re-renders', () => {
    const serialized = makeEditorState('streaming check')
    const mock = createMockEditor(serialized)
    activeMockEditor = mock.editor

    const stableSetMentionables = jest.fn()
    const onChangeV1 = jest.fn()
    const onChangeV2 = jest.fn()
    const onSubmitV1 = jest.fn()
    const onSubmitV2 = jest.fn()

    act(() => {
      root.render(
        <ChatUserInput
          initialSerializedEditorState={null}
          onChange={onChangeV1}
          onSubmit={onSubmitV1}
          mentionables={[]}
          setMentionables={stableSetMentionables}
        />,
      )
    })

    // Initial mount registers each of the 5 plugins exactly once
    expect(mock.raw.registerUpdateListener).toHaveBeenCalledTimes(1)
    expect(mock.raw.registerMutationListener).toHaveBeenCalledTimes(1)
    expect(mock.registerCountByCommand.get(KEY_ENTER_COMMAND)).toBe(1)
    expect(mock.registerCountByCommand.get(PASTE_COMMAND)).toBe(1)
    expect(mock.registerCountByCommand.get(DRAG_DROP_PASTE)).toBe(1)

    // Re-render multiple times (simulating Chat re-renders during assistant streaming)
    const updatedMentionables: Mentionable[] = [{ type: 'vault' }]
    for (let i = 0; i < 5; i++) {
      act(() => {
        root.render(
          <ChatUserInput
            initialSerializedEditorState={null}
            onChange={i === 4 ? onChangeV2 : () => {}}
            onSubmit={i === 4 ? onSubmitV2 : () => {}}
            mentionables={updatedMentionables}
            setMentionables={stableSetMentionables}
            onFocus={() => {}}
          />,
        )
      })
    }

    // Zero unregister calls and zero re-registrations across all 5 plugins
    expect(mock.unregisterUpdate).not.toHaveBeenCalled()
    expect(mock.unregisterMutation).not.toHaveBeenCalled()
    expect(
      mock.unregisterByCommand.get(KEY_ENTER_COMMAND),
    ).not.toHaveBeenCalled()
    expect(mock.unregisterByCommand.get(PASTE_COMMAND)).not.toHaveBeenCalled()
    expect(mock.unregisterByCommand.get(DRAG_DROP_PASTE)).not.toHaveBeenCalled()

    expect(mock.raw.registerUpdateListener).toHaveBeenCalledTimes(1)
    expect(mock.raw.registerMutationListener).toHaveBeenCalledTimes(1)
    expect(mock.registerCountByCommand.get(KEY_ENTER_COMMAND)).toBe(1)
    expect(mock.registerCountByCommand.get(PASTE_COMMAND)).toBe(1)
    expect(mock.registerCountByCommand.get(DRAG_DROP_PASTE)).toBe(1)

    // Latest callbacks are still invoked via refs
    const updateListener = mock.updateListeners[0]
    updateListener({
      editorState: { toJSON: jest.fn(() => serialized) },
      dirtyElements: new Map(),
      dirtyLeaves: new Set(['leaf-1']),
      prevEditorState: { isEmpty: () => false },
      tags: new Set(),
    })
    expect(onChangeV2).toHaveBeenCalledWith(serialized)
    expect(onChangeV1).not.toHaveBeenCalled()

    const enterListener = mock.commandListeners.get(KEY_ENTER_COMMAND)?.[0]
    expect(enterListener).toBeDefined()
    enterListener?.({
      shiftKey: false,
      metaKey: false,
      ctrlKey: false,
      preventDefault: jest.fn(),
      stopPropagation: jest.fn(),
    })
    expect(onSubmitV2).toHaveBeenCalledWith(serialized, false)
    expect(onSubmitV1).not.toHaveBeenCalled()
  })

  it('submits current editor state on Enter, Vault Chat shortcut, Submit button, and Vault Chat button', () => {
    const serialized = makeEditorState('submit me')
    const mock = createMockEditor(serialized)
    activeMockEditor = mock.editor

    const onSubmit = jest.fn()
    const stableSetMentionables = jest.fn()

    act(() => {
      root.render(
        <ChatUserInput
          initialSerializedEditorState={null}
          onChange={jest.fn()}
          onSubmit={onSubmit}
          mentionables={[]}
          setMentionables={stableSetMentionables}
        />,
      )
    })

    const enterListener = mock.commandListeners.get(KEY_ENTER_COMMAND)?.[0]
    expect(enterListener).toBeDefined()

    // 1. Plain Enter -> useVaultSearch: false
    enterListener?.({
      shiftKey: false,
      metaKey: false,
      ctrlKey: false,
      preventDefault: jest.fn(),
      stopPropagation: jest.fn(),
    })
    expect(onSubmit).toHaveBeenLastCalledWith(serialized, false)

    // 2. Cmd+Shift+Enter (macOS) -> useVaultSearch: true
    enterListener?.({
      shiftKey: true,
      metaKey: true,
      ctrlKey: false,
      preventDefault: jest.fn(),
      stopPropagation: jest.fn(),
    })
    expect(onSubmit).toHaveBeenLastCalledWith(serialized, true)

    // 3. Click SubmitButton -> useVaultSearch: undefined
    expect(submitButtonOnClick).not.toBeNull()
    submitButtonOnClick?.()
    expect(onSubmit).toHaveBeenLastCalledWith(serialized, undefined)

    // 4. Click VaultChatButton -> useVaultSearch: true
    expect(vaultChatButtonOnClick).not.toBeNull()
    vaultChatButtonOnClick?.()
    expect(onSubmit).toHaveBeenLastCalledWith(serialized, true)

    expect(onSubmit).toHaveBeenCalledTimes(4)
  })

  it('does not re-register OnMutationPlugin when onMentionNodeMutation prop changes', () => {
    const mock = createMockEditor(makeEditorState('mentions'))
    activeMockEditor = mock.editor

    const editorRef = createRef<LexicalEditor>()
    const contentEditableRef = createRef<HTMLDivElement>()
    const onMutationV1 = jest.fn((_m: NodeMutations<MentionNode>) => {})
    const onMutationV2 = jest.fn((_m: NodeMutations<MentionNode>) => {})

    act(() => {
      root.render(
        <LexicalContentEditable
          editorRef={editorRef}
          contentEditableRef={contentEditableRef}
          onMentionNodeMutation={onMutationV1}
        />,
      )
    })

    act(() => {
      root.render(
        <LexicalContentEditable
          editorRef={editorRef}
          contentEditableRef={contentEditableRef}
          onMentionNodeMutation={onMutationV2}
        />,
      )
    })

    expect(mock.raw.registerMutationListener).toHaveBeenCalledTimes(1)
    expect(mock.unregisterMutation).not.toHaveBeenCalled()
  })

  it('defaults enableCompactCommand to false and forwards true to TemplatePlugin', () => {
    const mock = createMockEditor(makeEditorState('compact'))
    activeMockEditor = mock.editor

    const editorRef = createRef<LexicalEditor>()
    const contentEditableRef = createRef<HTMLDivElement>()

    capturedTemplatePluginEnableCompactCommand = undefined
    act(() => {
      root.render(
        <LexicalContentEditable
          editorRef={editorRef}
          contentEditableRef={contentEditableRef}
        />,
      )
    })
    expect(capturedTemplatePluginEnableCompactCommand).toBe(false)

    act(() => {
      root.render(
        <LexicalContentEditable
          editorRef={editorRef}
          contentEditableRef={contentEditableRef}
          enableCompactCommand
        />,
      )
    })
    expect(capturedTemplatePluginEnableCompactCommand).toBe(true)
  })

  it('respects sendShortcut="enter" and "shift-enter" modes while preserving Vault Chat shortcut', () => {
    const serialized = makeEditorState('shortcut test')
    const mock = createMockEditor(serialized)
    activeMockEditor = mock.editor

    const onSubmit = jest.fn()
    const stableSetMentionables = jest.fn()

    act(() => {
      root.render(
        <ChatUserInput
          initialSerializedEditorState={null}
          onChange={jest.fn()}
          onSubmit={onSubmit}
          mentionables={[]}
          setMentionables={stableSetMentionables}
          sendShortcut="enter"
        />,
      )
    })

    const enterListener = mock.commandListeners.get(KEY_ENTER_COMMAND)?.[0]
    expect(enterListener).toBeDefined()

    // 'enter' mode: Shift+Enter does not submit (inserts newline)
    const shiftEnterPrevent = jest.fn()
    const shiftEnterHandled = enterListener?.({
      shiftKey: true,
      metaKey: false,
      ctrlKey: false,
      altKey: false,
      isComposing: false,
      keyCode: 13,
      preventDefault: shiftEnterPrevent,
      stopPropagation: jest.fn(),
    })
    expect(shiftEnterHandled).toBe(false)
    expect(shiftEnterPrevent).not.toHaveBeenCalled()
    expect(onSubmit).not.toHaveBeenCalled()

    // 'enter' mode: plain Enter submits
    const enterPrevent = jest.fn()
    const enterHandled = enterListener?.({
      shiftKey: false,
      metaKey: false,
      ctrlKey: false,
      altKey: false,
      isComposing: false,
      keyCode: 13,
      preventDefault: enterPrevent,
      stopPropagation: jest.fn(),
    })
    expect(enterHandled).toBe(true)
    expect(enterPrevent).toHaveBeenCalledTimes(1)
    expect(onSubmit).toHaveBeenLastCalledWith(serialized, false)

    // Switch to 'shift-enter' mode without re-registering KEY_ENTER_COMMAND
    act(() => {
      root.render(
        <ChatUserInput
          initialSerializedEditorState={null}
          onChange={jest.fn()}
          onSubmit={onSubmit}
          mentionables={[]}
          setMentionables={stableSetMentionables}
          sendShortcut="shift-enter"
        />,
      )
    })
    expect(mock.registerCountByCommand.get(KEY_ENTER_COMMAND)).toBe(1)

    // 'shift-enter' mode: plain Enter does not submit (inserts newline)
    const plainEnterPrevent = jest.fn()
    const plainEnterHandled = enterListener?.({
      shiftKey: false,
      metaKey: false,
      ctrlKey: false,
      altKey: false,
      isComposing: false,
      keyCode: 13,
      preventDefault: plainEnterPrevent,
      stopPropagation: jest.fn(),
    })
    expect(plainEnterHandled).toBe(false)
    expect(plainEnterPrevent).not.toHaveBeenCalled()
    expect(onSubmit).toHaveBeenCalledTimes(1)

    // 'shift-enter' mode: Shift+Enter submits
    const shiftSubmitPrevent = jest.fn()
    const shiftSubmitHandled = enterListener?.({
      shiftKey: true,
      metaKey: false,
      ctrlKey: false,
      altKey: false,
      isComposing: false,
      keyCode: 13,
      preventDefault: shiftSubmitPrevent,
      stopPropagation: jest.fn(),
    })
    expect(shiftSubmitHandled).toBe(true)
    expect(shiftSubmitPrevent).toHaveBeenCalledTimes(1)
    expect(onSubmit).toHaveBeenLastCalledWith(serialized, false)

    // 'shift-enter' mode: Cmd+Shift+Enter still triggers Vault Chat first
    const vaultPrevent = jest.fn()
    const vaultHandled = enterListener?.({
      shiftKey: true,
      metaKey: true,
      ctrlKey: false,
      altKey: false,
      isComposing: false,
      keyCode: 13,
      preventDefault: vaultPrevent,
      stopPropagation: jest.fn(),
    })
    expect(vaultHandled).toBe(true)
    expect(vaultPrevent).toHaveBeenCalledTimes(1)
    expect(onSubmit).toHaveBeenLastCalledWith(serialized, true)
    expect(onSubmit).toHaveBeenCalledTimes(3)
  })

  it('ignores Enter during IME composition (isComposing or keyCode 229) in both send modes', () => {
    const serialized = makeEditorState('日本語')
    const mock = createMockEditor(serialized)
    activeMockEditor = mock.editor

    const onSubmit = jest.fn()
    const stableSetMentionables = jest.fn()

    act(() => {
      root.render(
        <ChatUserInput
          initialSerializedEditorState={null}
          onChange={jest.fn()}
          onSubmit={onSubmit}
          mentionables={[]}
          setMentionables={stableSetMentionables}
          sendShortcut="enter"
        />,
      )
    })

    const enterListener = mock.commandListeners.get(KEY_ENTER_COMMAND)?.[0]
    expect(enterListener).toBeDefined()

    const composingPrevent = jest.fn()
    expect(
      enterListener?.({
        shiftKey: false,
        metaKey: false,
        ctrlKey: false,
        altKey: false,
        isComposing: true,
        keyCode: 13,
        preventDefault: composingPrevent,
        stopPropagation: jest.fn(),
      }),
    ).toBe(false)
    expect(composingPrevent).not.toHaveBeenCalled()

    const keyCode229Prevent = jest.fn()
    expect(
      enterListener?.({
        shiftKey: false,
        metaKey: false,
        ctrlKey: false,
        altKey: false,
        isComposing: false,
        keyCode: 229,
        preventDefault: keyCode229Prevent,
        stopPropagation: jest.fn(),
      }),
    ).toBe(false)
    expect(keyCode229Prevent).not.toHaveBeenCalled()

    act(() => {
      root.render(
        <ChatUserInput
          initialSerializedEditorState={null}
          onChange={jest.fn()}
          onSubmit={onSubmit}
          mentionables={[]}
          setMentionables={stableSetMentionables}
          sendShortcut="shift-enter"
        />,
      )
    })

    expect(
      enterListener?.({
        shiftKey: true,
        metaKey: false,
        ctrlKey: false,
        altKey: false,
        isComposing: true,
        keyCode: 13,
        preventDefault: jest.fn(),
        stopPropagation: jest.fn(),
      }),
    ).toBe(false)

    expect(onSubmit).not.toHaveBeenCalled()
  })

  it('triggers mention warmup on focus and mention trigger without warming on mount, and cancels pending slices on unmount', () => {
    const mock = createMockEditor(makeEditorState('warmup'))
    activeMockEditor = mock.editor

    const onFocus = jest.fn()
    const editorRef = createRef<LexicalEditor>()
    const contentEditableRef = createRef<HTMLDivElement>()

    act(() => {
      root.render(
        <LexicalContentEditable
          editorRef={editorRef}
          contentEditableRef={contentEditableRef}
          onFocus={onFocus}
        />,
      )
    })

    // Mounting the editor must not trigger warmup before user interaction
    expect(mockWarmupFuzzySearchTargets).not.toHaveBeenCalled()
    expect(capturedContentEditableOnFocus).toBeDefined()
    expect(capturedMentionOnTrigger).toBeDefined()

    // Focusing the chat input triggers warmup and forwards onFocus
    act(() => {
      capturedContentEditableOnFocus?.()
    })
    expect(mockWarmupFuzzySearchTargets).toHaveBeenCalledTimes(1)
    expect(onFocus).toHaveBeenCalledTimes(1)
    expect(mockWarmupCancelFns).toHaveLength(1)
    const firstCancel = mockWarmupCancelFns[0]
    expect(firstCancel).not.toHaveBeenCalled()

    // Triggering '@' mention attaches a new warmup handle and releases the prior one
    act(() => {
      capturedMentionOnTrigger?.()
    })
    expect(mockWarmupFuzzySearchTargets).toHaveBeenCalledTimes(2)
    expect(firstCancel).toHaveBeenCalledTimes(1)
    expect(mockWarmupCancelFns).toHaveLength(2)
    const secondCancel = mockWarmupCancelFns[1]
    expect(secondCancel).not.toHaveBeenCalled()

    // Unmounting cancels the active warmup handle
    act(() => {
      root.unmount()
    })
    expect(secondCancel).toHaveBeenCalledTimes(1)
  })
})
