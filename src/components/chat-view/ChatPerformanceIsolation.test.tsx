import * as Tooltip from '@radix-ui/react-tooltip'
import { ReactNode, act } from 'react'
import { createRoot } from 'react-dom/client'

import { AssistantToolMessageGroup, ChatUserMessage } from '../../types/chat'
import { MentionableImage } from '../../types/mentionable'

import AssistantToolMessageGroupActions from './AssistantToolMessageGroupActions'
import { areAssistantToolMessageGroupItemPropsEqual } from './AssistantToolMessageGroupItem'
import { ChatBusyContext } from './chatBusyContext'
import UserMessageItem from './UserMessageItem'

class TestNodeShim {
  nodeType: number
  nodeName: string
  tagName?: string
  nodeValue: string | null = null
  childNodes: TestNodeShim[] = []
  parentNode: TestNodeShim | null = null
  ownerDocument: TestDocumentShim | null = null
  style: Record<string, string> = {}
  attributes = new Map<string, string>()
  className = ''
  disabled = false
  _listeners: Record<string, ((...args: unknown[]) => void)[]> = {}
  _text = ''

  constructor(nodeType: number, nodeName: string) {
    this.nodeType = nodeType
    this.nodeName = nodeName
  }

  get firstChild() {
    return this.childNodes[0] ?? null
  }

  get nextSibling(): TestNodeShim | null {
    if (!this.parentNode) return null
    const i = this.parentNode.childNodes.indexOf(this)
    return this.parentNode.childNodes[i + 1] ?? null
  }

  appendChild(child: TestNodeShim) {
    if (child.parentNode) child.parentNode.removeChild(child)
    child.parentNode = this
    this.childNodes.push(child)
    return child
  }

  insertBefore(child: TestNodeShim, before: TestNodeShim | null) {
    if (child.parentNode) child.parentNode.removeChild(child)
    child.parentNode = this
    const idx = before ? this.childNodes.indexOf(before) : -1
    if (idx === -1) this.childNodes.push(child)
    else this.childNodes.splice(idx, 0, child)
    return child
  }

  removeChild(child: TestNodeShim) {
    const idx = this.childNodes.indexOf(child)
    if (idx !== -1) this.childNodes.splice(idx, 1)
    child.parentNode = null
    return child
  }

  setAttribute(k: string, v: string) {
    this.attributes.set(k, String(v))
    if (k === 'class') {
      this.className = String(v)
    }
    if (k === 'disabled') {
      this.disabled = true
    }
  }

  removeAttribute(k: string) {
    this.attributes.delete(k)
    if (k === 'disabled') {
      this.disabled = false
    }
  }

  addEventListener(type: string, fn: (...args: unknown[]) => void) {
    ;(this._listeners[type] ||= []).push(fn)
  }

  removeEventListener(type: string, fn: (...args: unknown[]) => void) {
    if (!this._listeners[type]) return
    this._listeners[type] = this._listeners[type].filter((f) => f !== fn)
  }

  set textContent(v: string) {
    this.childNodes = []
    this._text = v
  }

  get textContent(): string {
    return (
      this._text ||
      this.childNodes
        .map((c) =>
          c.textContent !== '' ? c.textContent : (c.nodeValue ?? ''),
        )
        .join('')
    )
  }
}

class TestDocumentShim extends TestNodeShim {
  documentElement: TestNodeShim
  body: TestNodeShim
  activeElement: TestNodeShim
  defaultView: typeof globalThis

  constructor() {
    super(9, '#document')
    this.documentElement = new TestNodeShim(1, 'HTML')
    this.body = new TestNodeShim(1, 'BODY')
    this.documentElement.ownerDocument = this
    this.body.ownerDocument = this
    this.activeElement = this.body
    this.defaultView = globalThis
  }

  createElement(tag: string) {
    const el = new TestNodeShim(1, tag.toUpperCase())
    el.ownerDocument = this
    el.tagName = tag.toUpperCase()
    return el
  }

  createElementNS(_ns: string, tag: string) {
    return this.createElement(tag)
  }

  createTextNode(text: string) {
    const t = new TestNodeShim(3, '#text')
    t.nodeValue = String(text)
    t.ownerDocument = this
    return t
  }
}

function installDomShim() {
  const doc = new TestDocumentShim()
  const g = globalThis as Record<string, unknown>
  g.window = globalThis
  g.document = doc
  g.HTMLElement = TestNodeShim
  g.Element = TestNodeShim
  g.Node = TestNodeShim
  g.HTMLIFrameElement = class HTMLIFrameElement extends TestNodeShim {}
  g.IS_REACT_ACT_ENVIRONMENT = true
  return doc
}

function findNode(
  root: TestNodeShim,
  predicate: (node: TestNodeShim) => boolean,
): TestNodeShim | null {
  if (predicate(root)) return root
  for (const child of root.childNodes) {
    const match = findNode(child, predicate)
    if (match) return match
  }
  return null
}

function triggerReactClick(node: TestNodeShim) {
  const propsKey = Object.keys(node).find((k) => k.startsWith('__reactProps$'))
  const props = propsKey
    ? (node as unknown as Record<string, Record<string, unknown>>)[propsKey]
    : null
  const onClick = props?.onClick
  if (typeof onClick === 'function') {
    onClick({
      preventDefault: () => {},
      stopPropagation: () => {},
      target: node,
      currentTarget: node,
    })
  }
}

let tooltipProviderMountCount = 0
let tooltipRootMountCount = 0
let mentionablePreviewMountCount = 0

jest.mock('clsx', () => {
  const clsx = (...args: unknown[]) => args.filter(Boolean).join(' ')
  return {
    __esModule: true,
    default: clsx,
    clsx,
  }
})

jest.mock('@radix-ui/react-tooltip', () => ({
  Provider: ({ children }: { children: ReactNode }) => {
    tooltipProviderMountCount++
    return <>{children}</>
  },
  Root: ({ children }: { children: ReactNode }) => {
    tooltipRootMountCount++
    return <>{children}</>
  },
  Trigger: ({ children }: { children: ReactNode }) => <>{children}</>,
  Portal: ({ children }: { children: ReactNode }) => <>{children}</>,
  Content: ({ children }: { children: ReactNode }) => <>{children}</>,
}))

jest.mock('../../contexts/app-context', () => ({
  useApp: () => ({
    workspace: {
      openLinkText: jest.fn(),
    },
    vault: {
      getFileByPath: jest.fn(() => null),
    },
  }),
}))

jest.mock('../../contexts/settings-context', () => ({
  useSettings: () => ({
    settings: {
      chatOptions: {
        includeCurrentFileContent: false,
      },
    },
    setSettings: jest.fn(),
  }),
}))

jest.mock('./LLMResponseInfoPopover', () => ({
  __esModule: true,
  default: () => <button type="button" aria-label="View details" />,
}))

jest.mock('./ToolMessage', () => ({
  getToolMessageContent: () => '',
}))

jest.mock('./chat-input/MentionableContentPreview', () => ({
  MentionableContentPreview: ({
    displayedMentionableKey,
  }: {
    displayedMentionableKey: string | null
  }) => {
    mentionablePreviewMountCount++
    return (
      <div className="mock-mentionable-preview">{displayedMentionableKey}</div>
    )
  },
}))

jest.mock('./chat-input/LexicalContentEditable', () => ({
  __esModule: true,
  default: () => null,
}))

jest.mock('./SimilaritySearchResults', () => ({
  __esModule: true,
  default: () => null,
}))

describe('AssistantToolMessageGroupItem memo equality and RegenerateButton busy isolation', () => {
  beforeEach(() => {
    tooltipProviderMountCount = 0
    tooltipRootMountCount = 0
    mentionablePreviewMountCount = 0
  })

  it('areAssistantToolMessageGroupItemPropsEqual stays true for historical groups across busy transitions', () => {
    const messages: AssistantToolMessageGroup = [
      {
        role: 'assistant',
        id: 'assistant-1',
        content: 'Historical response',
      },
    ]
    const onApply = jest.fn()
    const onCancelApply = jest.fn()
    const onToolCallUpdate = jest.fn()
    const onRegenerate = jest.fn()

    const baseProps = {
      messages,
      conversationId: 'conv-1',
      applyingBlockId: null,
      onApply,
      onCancelApply,
      onToolCallUpdate,
      onRegenerate,
      canRegenerate: true,
      streamStartedAt: undefined,
    }

    // Idle -> pending -> idle does not change historical group props
    expect(
      areAssistantToolMessageGroupItemPropsEqual(baseProps, { ...baseProps }),
    ).toBe(true)

    // Changing static canRegenerate still invalidates as expected
    expect(
      areAssistantToolMessageGroupItemPropsEqual(baseProps, {
        ...baseProps,
        canRegenerate: false,
      }),
    ).toBe(false)
  })

  it('disables RegenerateButton via ChatBusyContext during pending requests and manual compaction without per-button Tooltip.Providers', () => {
    const doc = installDomShim()
    const container = doc.createElement('div')
    const root = createRoot(container as unknown as Element)

    const onRegenerate = jest.fn()
    const messages: AssistantToolMessageGroup = [
      {
        role: 'assistant',
        id: 'assistant-1',
        content: 'Reply',
      },
    ]

    const renderWithBusy = (isBusy: boolean, canRegenerate = true) => {
      act(() => {
        root.render(
          <ChatBusyContext.Provider value={isBusy}>
            <Tooltip.Provider delayDuration={0}>
              <AssistantToolMessageGroupActions
                messages={messages}
                onRegenerate={onRegenerate}
                canRegenerate={canRegenerate}
              />
            </Tooltip.Provider>
          </ChatBusyContext.Provider>,
        )
      })
    }

    // Idle + canRegenerate=true -> enabled
    renderWithBusy(false, true)
    // Only the single hoisted Tooltip.Provider mounted, while all 3 action tooltips rendered
    expect(tooltipProviderMountCount).toBe(1)
    expect(tooltipRootMountCount).toBe(3)

    let regenerateBtn = findNode(
      container,
      (n) =>
        n.tagName === 'BUTTON' &&
        n.attributes.get('aria-label') === 'Regenerate',
    )
    expect(regenerateBtn).not.toBeNull()
    if (!regenerateBtn) throw new Error('Expected regenerate button')
    const enabledBtn = regenerateBtn
    expect(enabledBtn.disabled).toBe(false)

    act(() => {
      triggerReactClick(enabledBtn)
    })
    expect(onRegenerate).toHaveBeenCalledTimes(1)

    // Busy (pending stream or manual compaction) -> disabled
    renderWithBusy(true, true)
    regenerateBtn = findNode(
      container,
      (n) =>
        n.tagName === 'BUTTON' &&
        n.attributes.get('aria-label') === 'Regenerate',
    )
    expect(regenerateBtn?.disabled).toBe(true)
    if (!regenerateBtn) throw new Error('Expected regenerate button')
    const disabledBtn = regenerateBtn

    act(() => {
      triggerReactClick(disabledBtn)
    })
    expect(onRegenerate).toHaveBeenCalledTimes(1)

    // Back to idle, but canRegenerate=false -> stays disabled
    renderWithBusy(false, false)
    regenerateBtn = findNode(
      container,
      (n) =>
        n.tagName === 'BUTTON' &&
        n.attributes.get('aria-label') === 'Regenerate',
    )
    expect(regenerateBtn?.disabled).toBe(true)

    act(() => {
      root.unmount()
    })
  })
})

describe('UserMessageItem lazy MentionableContentPreview and single Tooltip.Provider', () => {
  beforeEach(() => {
    tooltipProviderMountCount = 0
    tooltipRootMountCount = 0
    mentionablePreviewMountCount = 0
  })

  it('mounts zero MentionableContentPreview instances until a badge is clicked, unmounts on collapse, and mounts zero internal Tooltip.Providers', () => {
    const doc = installDomShim()
    const container = doc.createElement('div')
    const root = createRoot(container as unknown as Element)

    const imageMentionable: MentionableImage = {
      type: 'image',
      name: 'diagram.png',
      mimeType: 'image/png',
      data: 'data:image/png;base64,AAAA',
    }
    const userMessage: ChatUserMessage = {
      role: 'user',
      id: 'user-1',
      content: null,
      promptContent: 'Check diagram.png',
      mentionables: [imageMentionable],
    }

    act(() => {
      root.render(
        <Tooltip.Provider delayDuration={0}>
          <UserMessageItem
            message={userMessage}
            isEditing={false}
            hasLaterMessages={false}
            onEditStart={jest.fn()}
            onEditCancel={jest.fn()}
            onEditSave={jest.fn()}
          />
        </Tooltip.Provider>,
      )
    })

    // Only the single outer Tooltip.Provider mounted; 2 user action tooltips rendered
    expect(tooltipProviderMountCount).toBe(1)
    expect(tooltipRootMountCount).toBe(2)

    // MentionableContentPreview is not mounted while idle
    expect(mentionablePreviewMountCount).toBe(0)
    expect(
      findNode(container, (n) =>
        n.className.includes('mock-mentionable-preview'),
      ),
    ).toBeNull()

    // Click the mentionable badge button to open the preview
    const badge = findNode(
      container,
      (n) => n.tagName === 'BUTTON' && n.textContent.includes('diagram.png'),
    )
    expect(badge).not.toBeNull()
    if (!badge) throw new Error('Expected mentionable badge button')

    act(() => {
      triggerReactClick(badge)
    })

    expect(mentionablePreviewMountCount).toBe(1)
    expect(
      findNode(container, (n) =>
        n.className.includes('mock-mentionable-preview'),
      ),
    ).not.toBeNull()

    // Click the badge again to collapse and unmount the preview
    act(() => {
      triggerReactClick(badge)
    })

    expect(
      findNode(container, (n) =>
        n.className.includes('mock-mentionable-preview'),
      ),
    ).toBeNull()

    act(() => {
      root.unmount()
    })
  })
})
