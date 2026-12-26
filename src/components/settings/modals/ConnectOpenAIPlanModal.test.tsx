import { Platform } from 'obsidian'
import { act, useEffect } from 'react'
import { Root, createRoot } from 'react-dom/client'

import { PROVIDER_TYPES_INFO } from '../../../constants'
import {
  CodexCallbackCancelledError,
  CodexCallbackResult,
  CodexTokenResponse,
  buildCodexAuthorizeUrl,
  exchangeCodexCodeForTokens,
  generateCodexPkce,
  generateCodexState,
  startCodexCallbackServer,
  stopCodexCallbackServer,
  verifyCodexIdToken,
} from '../../../core/llm/codexAuth'
import SmartComposerPlugin from '../../../main'
import { LLMProvider } from '../../../types/provider.types'

import { ConnectOpenAIPlanModalComponent } from './ConnectOpenAIPlanModal'

type MockButtonRecord = {
  disabled?: boolean
  onClick: () => void
}

type MockInputRecord = {
  value: string
  onChange: (value: string) => void
}

const mockButtons = new Map<string, MockButtonRecord>()
let mockInput: MockInputRecord | null = null

jest.mock('../../common/ReactModal', () => ({
  ReactModal: class ReactModal {},
}))

jest.mock('../../common/ObsidianSetting', () => ({
  ObsidianSetting: ({ children }: { children?: React.ReactNode }) => (
    <div>{children}</div>
  ),
}))

jest.mock('../../common/ObsidianButton', () => ({
  ObsidianButton: ({
    text,
    disabled,
    onClick,
  }: {
    text?: string
    disabled?: boolean
    onClick: () => void
  }) => {
    if (text) {
      mockButtons.set(text, { disabled, onClick })
    }
    useEffect(() => {
      return () => {
        if (text) mockButtons.delete(text)
      }
    }, [text])
    return <div>{text}</div>
  },
}))

jest.mock('../../common/ObsidianTextInput', () => ({
  ObsidianTextInput: ({
    value,
    onChange,
  }: {
    value: string
    onChange: (value: string) => void
  }) => {
    mockInput = { value, onChange }
    useEffect(() => {
      return () => {
        mockInput = null
      }
    }, [])
    return <div />
  },
}))

jest.mock('../../../core/llm/codexAuth', () => {
  const actual = jest.requireActual<
    typeof import('../../../core/llm/codexAuth')
  >('../../../core/llm/codexAuth')
  return {
    ...actual,
    buildCodexAuthorizeUrl: jest.fn(),
    exchangeCodexCodeForTokens: jest.fn(),
    generateCodexPkce: jest.fn(),
    generateCodexState: jest.fn(),
    startCodexCallbackServer: jest.fn(),
    stopCodexCallbackServer: jest.fn(),
    verifyCodexIdToken: jest.fn(),
  }
})

const mockBuildCodexAuthorizeUrl = buildCodexAuthorizeUrl as jest.Mock
const mockExchangeCodexCodeForTokens = exchangeCodexCodeForTokens as jest.Mock
const mockGenerateCodexPkce = generateCodexPkce as jest.Mock
const mockGenerateCodexState = generateCodexState as jest.Mock
const mockStartCodexCallbackServer = startCodexCallbackServer as jest.Mock
const mockStopCodexCallbackServer = stopCodexCallbackServer as jest.Mock
const mockVerifyCodexIdToken = verifyCodexIdToken as jest.Mock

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
  className = ''
  textContent = ''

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

  setAttribute(name: string, value: string) {
    if (name === 'class') this.className = value
  }

  removeAttribute(name: string) {
    if (name === 'class') this.className = ''
  }

  addEventListener() {}
  removeEventListener() {}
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

function collectText(node: NodeShim): string {
  if (node.nodeType === 3) return node.nodeValue ?? ''
  if (node.childNodes.length === 0 && node.textContent) return node.textContent
  return node.childNodes.map(collectText).join('')
}

function findNodesByClass(node: NodeShim, className: string): NodeShim[] {
  const results: NodeShim[] = []
  if (node.className.split(/\s+/).includes(className)) {
    results.push(node)
  }
  for (const child of node.childNodes) {
    results.push(...findNodesByClass(child, className))
  }
  return results
}

function createDeferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function createMockPlugin() {
  const providerId = PROVIDER_TYPES_INFO['openai-plan']
    .defaultProviderId as string
  const storage = new Map<string, string>()

  const plugin = {
    hasKeychain: true,
    app: {
      loadLocalStorage: jest.fn((key: string) => storage.get(key) ?? null),
      saveLocalStorage: jest.fn((key: string, value: string) => {
        storage.set(key, value)
      }),
    },
    settings: {
      providers: [
        {
          id: providerId,
          type: 'openai-plan',
        } as LLMProvider,
      ],
    },
    setSettings: jest.fn(
      async (
        updater: (current: typeof plugin.settings) => typeof plugin.settings,
      ) => {
        plugin.settings = updater(plugin.settings)
      },
    ),
  }

  return plugin as unknown as SmartComposerPlugin & {
    setSettings: jest.Mock
  }
}

async function flushPromises() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 10))
  })
}

describe('ConnectOpenAIPlanModalComponent', () => {
  let doc: DocumentShim
  let container: NodeShim
  let root: Root
  let windowOpenMock: jest.Mock

  beforeEach(() => {
    doc = new DocumentShim()
    windowOpenMock = jest.fn()
    const g = globalThis as Record<string, unknown>
    g.window = globalThis
    g.open = windowOpenMock
    g.document = doc
    g.HTMLElement = NodeShim
    g.Element = NodeShim
    g.Node = NodeShim
    g.HTMLIFrameElement = class HTMLIFrameElement extends NodeShim {}
    g.IS_REACT_ACT_ENVIRONMENT = true

    Platform.isDesktop = true
    Platform.isMobile = false

    mockButtons.clear()
    mockInput = null
    jest.clearAllMocks()

    mockGenerateCodexPkce.mockResolvedValue({
      verifier: 'pkce-verifier',
      challenge: 'pkce-challenge',
    })
    mockGenerateCodexState
      .mockReturnValueOnce('oauth-state-1')
      .mockReturnValueOnce('oauth-nonce-1')
      .mockReturnValue('oauth-random')
    mockBuildCodexAuthorizeUrl.mockReturnValue(
      'https://auth.openai.com/api/accounts/authorize?state=oauth-state-1',
    )
    mockExchangeCodexCodeForTokens.mockResolvedValue({
      id_token: 'id-token-1',
      access_token: 'access-token-1',
      refresh_token: 'refresh-token-1',
      expires_in: 3600,
      scope: 'openid profile email offline_access',
    } satisfies CodexTokenResponse)
    mockVerifyCodexIdToken.mockResolvedValue({ subject: 'user-sub-1' })
    mockStopCodexCallbackServer.mockResolvedValue(undefined)

    container = doc.createElement('div')
    root = createRoot(container as unknown as HTMLElement)
  })

  afterEach(() => {
    act(() => {
      root.unmount()
    })
  })

  it('allows manual redirect URL connect while waiting for callback and ignores cancellation error', async () => {
    const callbackDeferred = createDeferred<CodexCallbackResult>()
    mockStartCodexCallbackServer.mockReturnValue(callbackDeferred.promise)
    mockStopCodexCallbackServer.mockImplementation(async () => {
      callbackDeferred.reject(new CodexCallbackCancelledError())
    })

    const plugin = createMockPlugin()
    const onClose = jest.fn()

    act(() => {
      root.render(
        <ConnectOpenAIPlanModalComponent plugin={plugin} onClose={onClose} />,
      )
    })

    act(() => {
      mockButtons.get('Continue with ChatGPT')?.onClick()
    })
    await flushPromises()

    expect(mockStartCodexCallbackServer).toHaveBeenCalledWith({
      state: 'oauth-state-1',
    })
    expect(windowOpenMock).toHaveBeenCalledWith(
      'https://auth.openai.com/api/accounts/authorize?state=oauth-state-1',
      '_blank',
    )
    expect(
      findNodesByClass(container, 'smtcmp-plan-connect-waiting'),
    ).toHaveLength(1)
    expect(mockButtons.get('Continue with ChatGPT')?.disabled).toBe(true)

    // Paste redirect URL while automatic sign-in is still waiting.
    act(() => {
      mockInput?.onChange(
        'http://127.0.0.1:1455/auth/callback?code=manual-code&state=oauth-state-1&client_id=client-1',
      )
    })

    expect(mockButtons.get('Connect with URL')?.disabled).toBe(false)
    expect(mockButtons.get('Continue with ChatGPT')?.disabled).toBe(true)

    act(() => {
      mockButtons.get('Connect with URL')?.onClick()
    })
    await flushPromises()

    expect(mockStopCodexCallbackServer).toHaveBeenCalled()
    expect(mockExchangeCodexCodeForTokens).toHaveBeenCalledTimes(1)
    expect(mockExchangeCodexCodeForTokens).toHaveBeenCalledWith({
      code: 'manual-code',
      pkceVerifier: 'pkce-verifier',
      clientId: 'client-1',
    })
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(
      findNodesByClass(container, 'smtcmp-plan-connect-error'),
    ).toHaveLength(0)
  })

  it('still displays non-cancellation callback errors in autoError', async () => {
    const callbackDeferred = createDeferred<CodexCallbackResult>()
    mockStartCodexCallbackServer.mockReturnValue(callbackDeferred.promise)

    const plugin = createMockPlugin()
    const onClose = jest.fn()

    act(() => {
      root.render(
        <ConnectOpenAIPlanModalComponent plugin={plugin} onClose={onClose} />,
      )
    })

    act(() => {
      mockButtons.get('Continue with ChatGPT')?.onClick()
    })
    await flushPromises()

    callbackDeferred.reject(
      new Error('OAuth callback timeout - authorization took too long'),
    )
    await flushPromises()

    const errorNodes = findNodesByClass(container, 'smtcmp-plan-connect-error')
    expect(errorNodes).toHaveLength(1)
    expect(collectText(errorNodes[0])).toContain('OAuth callback timeout')
    expect(
      findNodesByClass(container, 'smtcmp-plan-connect-waiting'),
    ).toHaveLength(0)
  })

  it('prevents duplicate token exchange if automatic callback and manual submit race', async () => {
    const callbackDeferred = createDeferred<CodexCallbackResult>()
    const tokenDeferred = createDeferred<CodexTokenResponse>()
    mockStartCodexCallbackServer.mockReturnValue(callbackDeferred.promise)
    mockExchangeCodexCodeForTokens.mockReturnValue(tokenDeferred.promise)

    const plugin = createMockPlugin()
    const onClose = jest.fn()

    act(() => {
      root.render(
        <ConnectOpenAIPlanModalComponent plugin={plugin} onClose={onClose} />,
      )
    })

    act(() => {
      mockButtons.get('Continue with ChatGPT')?.onClick()
    })
    await flushPromises()

    act(() => {
      mockInput?.onChange(
        'http://127.0.0.1:1455/auth/callback?code=shared-code&state=oauth-state-1&client_id=client-1',
      )
    })

    // Automatic callback resolves and starts token exchange.
    callbackDeferred.resolve({ code: 'shared-code', clientId: 'client-1' })
    await flushPromises()

    expect(mockExchangeCodexCodeForTokens).toHaveBeenCalledTimes(1)

    // User clicks manual connect while token exchange is still in flight.
    act(() => {
      mockButtons.get('Connect with URL')?.onClick()
    })
    await flushPromises()

    tokenDeferred.resolve({
      id_token: 'id-token-1',
      access_token: 'access-token-1',
      refresh_token: 'refresh-token-1',
      expires_in: 3600,
      scope: 'openid profile email offline_access',
    })
    await flushPromises()

    expect(mockExchangeCodexCodeForTokens).toHaveBeenCalledTimes(1)
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('stops callback server quietly on unmount without state update warnings', async () => {
    const callbackDeferred = createDeferred<CodexCallbackResult>()
    mockStartCodexCallbackServer.mockReturnValue(callbackDeferred.promise)
    mockStopCodexCallbackServer.mockImplementation(async () => {
      callbackDeferred.reject(new CodexCallbackCancelledError())
    })

    const consoleErrorSpy = jest
      .spyOn(console, 'error')
      .mockImplementation(() => undefined)
    const plugin = createMockPlugin()

    act(() => {
      root.render(
        <ConnectOpenAIPlanModalComponent plugin={plugin} onClose={jest.fn()} />,
      )
    })

    act(() => {
      mockButtons.get('Continue with ChatGPT')?.onClick()
    })
    await flushPromises()

    act(() => {
      root.unmount()
    })
    await flushPromises()

    expect(mockStopCodexCallbackServer).toHaveBeenCalled()
    expect(consoleErrorSpy).not.toHaveBeenCalled()
    consoleErrorSpy.mockRestore()
  })

  it('skips the localhost callback server on mobile and supports manual URL connection', async () => {
    Platform.isDesktop = false
    Platform.isMobile = true

    const plugin = createMockPlugin()
    const onClose = jest.fn()

    act(() => {
      root.render(
        <ConnectOpenAIPlanModalComponent plugin={plugin} onClose={onClose} />,
      )
    })

    act(() => {
      mockButtons.get('Continue with ChatGPT')?.onClick()
    })
    await flushPromises()

    expect(mockStartCodexCallbackServer).not.toHaveBeenCalled()
    expect(windowOpenMock).toHaveBeenCalledWith(
      'https://auth.openai.com/api/accounts/authorize?state=oauth-state-1',
      '_blank',
    )
    expect(
      findNodesByClass(container, 'smtcmp-plan-connect-waiting'),
    ).toHaveLength(0)
    expect(
      findNodesByClass(container, 'smtcmp-plan-connect-error'),
    ).toHaveLength(0)
    expect(mockButtons.get('Continue with ChatGPT')?.disabled).toBe(false)

    act(() => {
      mockInput?.onChange(
        'http://127.0.0.1:1455/auth/callback?code=mobile-code&state=oauth-state-1&client_id=client-mobile',
      )
    })
    expect(mockButtons.get('Connect with URL')?.disabled).toBe(false)

    act(() => {
      mockButtons.get('Connect with URL')?.onClick()
    })
    await flushPromises()

    expect(mockExchangeCodexCodeForTokens).toHaveBeenCalledWith({
      code: 'mobile-code',
      pkceVerifier: 'pkce-verifier',
      clientId: 'client-mobile',
    })
    expect(onClose).toHaveBeenCalledTimes(1)
  })
})
