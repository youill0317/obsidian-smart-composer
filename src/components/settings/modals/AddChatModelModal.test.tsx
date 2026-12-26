import { Notice } from 'obsidian'
import { act, useEffect } from 'react'
import { Root, createRoot } from 'react-dom/client'

import { getProviderClient } from '../../../core/llm/manager'
import SmartComposerPlugin from '../../../main'
import { ChatModel } from '../../../types/chat-model.types'
import { LLMProvider } from '../../../types/provider.types'

import { AddChatModelModalComponent } from './AddChatModelModal'

type MockButtonRecord = {
  disabled?: boolean
  onClick: () => void
}

type MockDropdownRecord = {
  value: string
  options: Record<string, string>
  onChange: (value: string) => void
}

type MockInputRecord = {
  value: string
  placeholder?: string
  onChange: (value: string) => void
}

type MockSettingRecord = {
  desc?: string
}

const mockSettings = new Map<string, MockSettingRecord>()
const mockButtons = new Map<string, MockButtonRecord>()
const mockDropdowns = new Map<string, MockDropdownRecord>()
const mockInputs = new Map<string, MockInputRecord>()
let currentSettingName = ''

jest.mock('../../common/ReactModal', () => ({
  ReactModal: class ReactModal {},
}))

jest.mock('../../common/ObsidianSetting', () => ({
  ObsidianSetting: ({
    name,
    desc,
    children,
  }: {
    name?: string
    desc?: string
    children?: React.ReactNode
  }) => {
    currentSettingName = name ?? ''
    if (name) {
      mockSettings.set(name, { desc })
    }
    useEffect(() => {
      return () => {
        if (name) mockSettings.delete(name)
      }
    }, [name])
    return <div data-setting={name}>{children}</div>
  },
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

jest.mock('../../common/ObsidianDropdown', () => ({
  ObsidianDropdown: ({
    value,
    options,
    onChange,
  }: {
    value: string
    options: Record<string, string>
    onChange: (value: string) => void
  }) => {
    const key = currentSettingName
    mockDropdowns.set(key, { value, options, onChange })
    useEffect(() => {
      return () => {
        mockDropdowns.delete(key)
      }
    }, [key])
    return <div />
  },
}))

jest.mock('../../common/ObsidianTextInput', () => ({
  ObsidianTextInput: ({
    value,
    placeholder,
    onChange,
  }: {
    value: string
    placeholder?: string
    onChange: (value: string) => void
  }) => {
    const key = currentSettingName
    mockInputs.set(key, { value, placeholder, onChange })
    useEffect(() => {
      return () => {
        mockInputs.delete(key)
      }
    }, [key])
    return <div />
  },
}))

jest.mock('../../../core/llm/manager', () => ({
  getProviderClient: jest.fn(),
}))

const mockGetProviderClient = getProviderClient as jest.Mock
const mockNotice = Notice as jest.Mock

class NodeShim {
  nodeType: number
  nodeName: string
  tagName?: string
  nodeValue: string | null = null
  childNodes: NodeShim[] = []
  parentNode: NodeShim | null = null
  ownerDocument: DocumentShim | null = null
  style: Record<string, string> = {}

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

  setAttribute() {}
  removeAttribute() {}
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

function createMockPlugin() {
  const providers: LLMProvider[] = [
    { id: 'openai', type: 'openai', apiKey: 'sk-test' },
    { id: 'ollama', type: 'ollama', baseUrl: 'http://127.0.0.1:11434' },
    { id: 'openrouter', type: 'openrouter', apiKey: 'or-test' },
  ]

  const plugin = {
    settings: {
      providers,
      chatModels: [] as ChatModel[],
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

describe('AddChatModelModalComponent', () => {
  let doc: DocumentShim
  let container: NodeShim
  let root: Root

  beforeEach(() => {
    doc = new DocumentShim()
    const g = globalThis as Record<string, unknown>
    g.window = globalThis
    g.document = doc
    g.HTMLElement = NodeShim
    g.Element = NodeShim
    g.Node = NodeShim
    g.HTMLIFrameElement = class HTMLIFrameElement extends NodeShim {}
    g.IS_REACT_ACT_ENVIRONMENT = true

    mockSettings.clear()
    mockButtons.clear()
    mockDropdowns.clear()
    mockInputs.clear()
    jest.clearAllMocks()

    container = doc.createElement('div')
    root = createRoot(container as unknown as HTMLElement)
  })

  afterEach(() => {
    act(() => {
      root.unmount()
    })
  })

  it('hides Fetch models for unsupported providers and does not run background scans', () => {
    const listModels = jest.fn()
    mockGetProviderClient.mockImplementation(
      ({ providerId }: { providerId: string }) => {
        if (providerId === 'ollama') {
          return {
            listModels,
            getContextWindow: jest.fn().mockResolvedValue(undefined),
          }
        }
        return {
          getContextWindow: jest.fn().mockResolvedValue(undefined),
        }
      },
    )

    const plugin = createMockPlugin()
    act(() => {
      root.render(
        <AddChatModelModalComponent plugin={plugin} onClose={jest.fn()} />,
      )
    })

    // Default provider is openai (no listModels)
    expect(mockButtons.has('Fetch models')).toBe(false)
    expect(listModels).not.toHaveBeenCalled()

    // Switch to ollama -> button appears, still no automatic network call
    act(() => {
      mockDropdowns.get('Provider ID')?.onChange('ollama')
    })

    expect(mockButtons.has('Fetch models')).toBe(true)
    expect(listModels).not.toHaveBeenCalled()
  })

  it('fetches Ollama models, fills Model Name, suggests ID, and populates Context Window via getContextWindow', async () => {
    const listModels = jest
      .fn()
      .mockResolvedValue([{ id: 'llama3.2:latest' }, { id: 'qwen2.5:7b' }])
    const getContextWindow = jest.fn().mockResolvedValue(32768)

    mockGetProviderClient.mockImplementation(
      ({ providerId }: { providerId: string }) => {
        if (providerId === 'ollama') {
          return { listModels, getContextWindow }
        }
        return { getContextWindow: jest.fn().mockResolvedValue(undefined) }
      },
    )

    const plugin = createMockPlugin()
    const onClose = jest.fn()

    act(() => {
      root.render(
        <AddChatModelModalComponent plugin={plugin} onClose={onClose} />,
      )
    })

    act(() => {
      mockDropdowns.get('Provider ID')?.onChange('ollama')
    })

    act(() => {
      mockButtons.get('Fetch models')?.onClick()
    })
    await flushPromises()

    expect(listModels).toHaveBeenCalledTimes(1)
    expect(mockDropdowns.get('Discovered Models')?.options).toEqual({
      '': 'Select a discovered model...',
      'llama3.2:latest': 'llama3.2:latest',
      'qwen2.5:7b': 'qwen2.5:7b',
    })

    act(() => {
      mockDropdowns.get('Discovered Models')?.onChange('qwen2.5:7b')
    })
    await flushPromises()

    expect(getContextWindow).toHaveBeenCalledWith('qwen2.5:7b')
    expect(mockInputs.get('Model Name')?.value).toBe('qwen2.5:7b')
    expect(mockInputs.get('ID')?.value).toBe('qwen2.5:7b')
    expect(mockInputs.get('Context Window')?.value).toBe('32768')

    // User can override auto-filled context window before submit
    act(() => {
      mockInputs.get('Context Window')?.onChange('65536')
    })

    act(() => {
      mockButtons.get('Add')?.onClick()
    })
    await flushPromises()

    expect(plugin.settings.chatModels).toEqual([
      expect.objectContaining({
        id: 'qwen2.5:7b',
        providerId: 'ollama',
        providerType: 'ollama',
        model: 'qwen2.5:7b',
        contextWindow: 65536,
      }),
    ])
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('retains OpenRouter contextWindow metadata from listModels and clears stale models on provider switch', async () => {
    const openRouterListModels = jest
      .fn()
      .mockResolvedValue([
        { id: 'anthropic/claude-3.5-sonnet', contextWindow: 200000 },
      ])
    const ollamaListModels = jest.fn().mockResolvedValue([])

    mockGetProviderClient.mockImplementation(
      ({ providerId }: { providerId: string }) => {
        if (providerId === 'openrouter') {
          return {
            listModels: openRouterListModels,
            getContextWindow: jest.fn().mockResolvedValue(undefined),
          }
        }
        if (providerId === 'ollama') {
          return {
            listModels: ollamaListModels,
            getContextWindow: jest.fn().mockResolvedValue(undefined),
          }
        }
        return { getContextWindow: jest.fn().mockResolvedValue(undefined) }
      },
    )

    const plugin = createMockPlugin()
    const onClose = jest.fn()

    act(() => {
      root.render(
        <AddChatModelModalComponent plugin={plugin} onClose={onClose} />,
      )
    })

    act(() => {
      mockDropdowns.get('Provider ID')?.onChange('openrouter')
    })
    act(() => {
      mockButtons.get('Fetch models')?.onClick()
    })
    await flushPromises()

    expect(mockDropdowns.has('Discovered Models')).toBe(true)

    act(() => {
      mockDropdowns
        .get('Discovered Models')
        ?.onChange('anthropic/claude-3.5-sonnet')
    })

    expect(mockInputs.get('Model Name')?.value).toBe(
      'anthropic/claude-3.5-sonnet',
    )
    expect(mockInputs.get('Context Window')?.value).toBe('200000')

    // Changing provider clears stale discovered models
    act(() => {
      mockDropdowns.get('Provider ID')?.onChange('ollama')
    })
    expect(mockDropdowns.has('Discovered Models')).toBe(false)

    // Switch back to openrouter, fetch, select, and submit
    act(() => {
      mockDropdowns.get('Provider ID')?.onChange('openrouter')
    })
    act(() => {
      mockButtons.get('Fetch models')?.onClick()
    })
    await flushPromises()
    act(() => {
      mockDropdowns
        .get('Discovered Models')
        ?.onChange('anthropic/claude-3.5-sonnet')
    })
    act(() => {
      mockButtons.get('Add')?.onClick()
    })
    await flushPromises()

    expect(plugin.settings.chatModels).toEqual([
      expect.objectContaining({
        id: 'anthropic/claude-3.5-sonnet',
        providerId: 'openrouter',
        providerType: 'openrouter',
        model: 'anthropic/claude-3.5-sonnet',
        contextWindow: 200000,
      }),
    ])
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('shows an error notice on failed discovery and still allows manual entry and submission', async () => {
    mockGetProviderClient.mockReturnValue({
      listModels: jest
        .fn()
        .mockRejectedValue(
          new Error('Ollama model discovery failed (HTTP 503): unavailable'),
        ),
      getContextWindow: jest.fn().mockResolvedValue(undefined),
    })

    const plugin = createMockPlugin()
    const onClose = jest.fn()

    act(() => {
      root.render(
        <AddChatModelModalComponent plugin={plugin} onClose={onClose} />,
      )
    })

    act(() => {
      mockDropdowns.get('Provider ID')?.onChange('ollama')
    })
    act(() => {
      mockButtons.get('Fetch models')?.onClick()
    })
    await flushPromises()

    expect(mockNotice).toHaveBeenCalledWith(
      'Ollama model discovery failed (HTTP 503): unavailable',
    )
    expect(mockDropdowns.has('Discovered Models')).toBe(false)

    // Manual entry still works
    act(() => {
      mockInputs.get('ID')?.onChange('manual-ollama')
      mockInputs.get('Model Name')?.onChange('mistral:latest')
      mockInputs.get('Context Window')?.onChange('8192')
    })
    act(() => {
      mockButtons.get('Add')?.onClick()
    })
    await flushPromises()

    expect(plugin.settings.chatModels).toEqual([
      expect.objectContaining({
        id: 'manual-ollama',
        providerId: 'ollama',
        providerType: 'ollama',
        model: 'mistral:latest',
        contextWindow: 8192,
      }),
    ])
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('clears stale contextWindow when switching to a model without metadata or clearing dropdown', async () => {
    mockGetProviderClient.mockReturnValue({
      listModels: jest
        .fn()
        .mockResolvedValue([
          { id: 'anthropic/claude-3.5-sonnet', contextWindow: 200000 },
          { id: 'custom/no-context-model' },
        ]),
      getContextWindow: jest.fn().mockResolvedValue(undefined),
    })

    const plugin = createMockPlugin()
    const onClose = jest.fn()

    act(() => {
      root.render(
        <AddChatModelModalComponent plugin={plugin} onClose={onClose} />,
      )
    })

    act(() => {
      mockDropdowns.get('Provider ID')?.onChange('openrouter')
    })
    act(() => {
      mockButtons.get('Fetch models')?.onClick()
    })
    await flushPromises()

    act(() => {
      mockDropdowns
        .get('Discovered Models')
        ?.onChange('anthropic/claude-3.5-sonnet')
    })
    expect(mockInputs.get('Context Window')?.value).toBe('200000')

    // Clearing the dropdown resets discovered context window
    act(() => {
      mockDropdowns.get('Discovered Models')?.onChange('')
    })
    expect(mockInputs.has('Context Window')).toBe(false)

    // Re-select model with metadata, then switch to model without metadata
    act(() => {
      mockDropdowns
        .get('Discovered Models')
        ?.onChange('anthropic/claude-3.5-sonnet')
    })
    expect(mockInputs.get('Context Window')?.value).toBe('200000')

    act(() => {
      mockDropdowns
        .get('Discovered Models')
        ?.onChange('custom/no-context-model')
    })
    await flushPromises()

    expect(mockInputs.has('Context Window')).toBe(false)

    act(() => {
      mockButtons.get('Add')?.onClick()
    })
    await flushPromises()

    expect(plugin.settings.chatModels).toEqual([
      expect.objectContaining({
        id: 'custom/no-context-model',
        model: 'custom/no-context-model',
      }),
    ])
    expect(plugin.settings.chatModels[0]).not.toHaveProperty('contextWindow')
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('clears auto-discovered contextWindow on manual Model Name edit while preserving manually typed Context Window on manual providers', async () => {
    mockGetProviderClient.mockImplementation(
      ({ providerId }: { providerId: string }) => {
        if (providerId === 'openrouter') {
          return {
            listModels: jest
              .fn()
              .mockResolvedValue([
                { id: 'anthropic/claude-3.5-sonnet', contextWindow: 200000 },
              ]),
            getContextWindow: jest.fn().mockResolvedValue(undefined),
          }
        }
        return {
          listModels: jest.fn().mockResolvedValue([{ id: 'qwen2.5:7b' }]),
          getContextWindow: jest.fn().mockResolvedValue(32768),
        }
      },
    )

    const plugin = createMockPlugin()
    act(() => {
      root.render(
        <AddChatModelModalComponent plugin={plugin} onClose={jest.fn()} />,
      )
    })

    // OpenRouter: manual Model Name edit clears discovered contextWindow and dropdown selection
    act(() => {
      mockDropdowns.get('Provider ID')?.onChange('openrouter')
    })
    act(() => {
      mockButtons.get('Fetch models')?.onClick()
    })
    await flushPromises()

    act(() => {
      mockDropdowns
        .get('Discovered Models')
        ?.onChange('anthropic/claude-3.5-sonnet')
    })
    expect(mockInputs.get('Context Window')?.value).toBe('200000')

    act(() => {
      mockInputs.get('Model Name')?.onChange('custom/manual-edit')
    })
    expect(mockDropdowns.get('Discovered Models')?.value).toBe('')
    expect(mockInputs.has('Context Window')).toBe(false)

    // Ollama: auto-discovered contextWindow clears on Model Name edit
    act(() => {
      mockDropdowns.get('Provider ID')?.onChange('ollama')
    })
    act(() => {
      mockButtons.get('Fetch models')?.onClick()
    })
    await flushPromises()

    act(() => {
      mockDropdowns.get('Discovered Models')?.onChange('qwen2.5:7b')
    })
    await flushPromises()
    expect(mockInputs.get('Context Window')?.value).toBe('32768')

    act(() => {
      mockInputs.get('Model Name')?.onChange('llama3:70b')
    })
    expect(mockDropdowns.get('Discovered Models')?.value).toBe('')
    expect(mockInputs.get('Context Window')?.value).toBe('')

    // Ollama: manually typed Context Window is preserved when fixing a typo in Model Name
    act(() => {
      mockInputs.get('Context Window')?.onChange('16384')
    })
    act(() => {
      mockInputs.get('Model Name')?.onChange('llama3:70b-instruct')
    })
    expect(mockInputs.get('Context Window')?.value).toBe('16384')
  })

  it('shows inline loading feedback, disables Add and blocks submit during getContextWindow, and recovers from rejection', async () => {
    let resolveLookup!: (value: number | undefined) => void
    let rejectLookup!: (reason?: unknown) => void
    const getContextWindow = jest
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise<number | undefined>((resolve) => {
            resolveLookup = resolve
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise<number | undefined>((_resolve, reject) => {
            rejectLookup = reject
          }),
      )

    mockGetProviderClient.mockReturnValue({
      listModels: jest
        .fn()
        .mockResolvedValue([{ id: 'llama3.2:latest' }, { id: 'qwen2.5:7b' }]),
      getContextWindow,
    })

    const plugin = createMockPlugin()
    const mockSetSettings = (plugin as { setSettings: jest.Mock }).setSettings
    const onClose = jest.fn()

    act(() => {
      root.render(
        <AddChatModelModalComponent plugin={plugin} onClose={onClose} />,
      )
    })

    act(() => {
      mockDropdowns.get('Provider ID')?.onChange('ollama')
    })
    act(() => {
      mockButtons.get('Fetch models')?.onClick()
    })
    await flushPromises()

    act(() => {
      mockDropdowns.get('Discovered Models')?.onChange('qwen2.5:7b')
    })

    // While loading: inline desc, disabled Add button, and handleSubmit guard
    expect(mockSettings.get('Context Window')?.desc).toBe(
      'Loading context window...',
    )
    expect(mockInputs.get('Context Window')?.placeholder).toBe('Loading...')
    expect(mockButtons.get('Add')?.disabled).toBe(true)

    act(() => {
      mockButtons.get('Add')?.onClick()
    })
    await flushPromises()
    expect(mockSetSettings).not.toHaveBeenCalled()
    expect(mockNotice).not.toHaveBeenCalledWith(
      'Context window must be a positive integer',
    )

    // Resolve lookup -> loading clears and Add re-enables
    act(() => {
      resolveLookup(32768)
    })
    await flushPromises()

    expect(mockSettings.get('Context Window')?.desc).toBeUndefined()
    expect(mockButtons.get('Add')?.disabled).toBe(false)
    expect(mockInputs.get('Context Window')?.value).toBe('32768')

    // Rejected lookup -> loading still clears cleanly
    act(() => {
      mockDropdowns.get('Discovered Models')?.onChange('llama3.2:latest')
    })
    expect(mockButtons.get('Add')?.disabled).toBe(true)
    expect(mockInputs.get('Context Window')?.value).toBe('')

    act(() => {
      rejectLookup(new Error('timeout'))
    })
    await flushPromises()

    expect(mockButtons.get('Add')?.disabled).toBe(false)
    expect(mockSettings.get('Context Window')?.desc).toBeUndefined()
    expect(mockInputs.get('Context Window')?.value).toBe('')
  })

  it('ignores out-of-order getContextWindow responses after model switch or manual edit', async () => {
    const resolvers: ((value: number | undefined) => void)[] = []
    const getContextWindow = jest.fn(
      () =>
        new Promise<number | undefined>((resolve) => {
          resolvers.push(resolve)
        }),
    )

    mockGetProviderClient.mockReturnValue({
      listModels: jest
        .fn()
        .mockResolvedValue([{ id: 'model-a' }, { id: 'model-b' }]),
      getContextWindow,
    })

    const plugin = createMockPlugin()
    act(() => {
      root.render(
        <AddChatModelModalComponent plugin={plugin} onClose={jest.fn()} />,
      )
    })

    act(() => {
      mockDropdowns.get('Provider ID')?.onChange('ollama')
    })
    act(() => {
      mockButtons.get('Fetch models')?.onClick()
    })
    await flushPromises()

    // Select model-a, then quickly switch to model-b
    act(() => {
      mockDropdowns.get('Discovered Models')?.onChange('model-a')
    })
    act(() => {
      mockDropdowns.get('Discovered Models')?.onChange('model-b')
    })

    // Older lookup (model-a) resolves first -> ignored, still loading model-b
    act(() => {
      resolvers[0](8192)
    })
    await flushPromises()
    expect(mockInputs.get('Context Window')?.value).toBe('')
    expect(mockButtons.get('Add')?.disabled).toBe(true)

    // Newer lookup (model-b) resolves -> applied
    act(() => {
      resolvers[1](131072)
    })
    await flushPromises()
    expect(mockInputs.get('Context Window')?.value).toBe('131072')
    expect(mockButtons.get('Add')?.disabled).toBe(false)

    // Start another lookup, then manually edit Model Name -> cancels loading & ignores late resolve
    act(() => {
      mockDropdowns.get('Discovered Models')?.onChange('model-a')
    })
    expect(mockButtons.get('Add')?.disabled).toBe(true)

    act(() => {
      mockInputs.get('Model Name')?.onChange('manual-override')
    })
    expect(mockButtons.get('Add')?.disabled).toBe(false)

    act(() => {
      resolvers[2](65536)
    })
    await flushPromises()
    expect(mockInputs.get('Context Window')?.value).toBe('')
  })

  it('sorts discovered models alphabetically, filters case-insensitively, and resets filter on provider switch or re-fetch', async () => {
    const listModels = jest
      .fn()
      .mockResolvedValue([
        { id: 'zeta-model' },
        { id: 'Alpha-model' },
        { id: 'beta-model' },
      ])

    mockGetProviderClient.mockReturnValue({
      listModels,
      getContextWindow: jest.fn().mockResolvedValue(undefined),
    })

    const plugin = createMockPlugin()
    act(() => {
      root.render(
        <AddChatModelModalComponent plugin={plugin} onClose={jest.fn()} />,
      )
    })

    act(() => {
      mockDropdowns.get('Provider ID')?.onChange('ollama')
    })
    act(() => {
      mockButtons.get('Fetch models')?.onClick()
    })
    await flushPromises()

    expect(
      Object.keys(mockDropdowns.get('Discovered Models')?.options ?? {}),
    ).toEqual(['', 'Alpha-model', 'beta-model', 'zeta-model'])

    // Case-insensitive substring filter
    act(() => {
      mockInputs.get('Discovered Models')?.onChange('BETA')
    })
    expect(
      Object.keys(mockDropdowns.get('Discovered Models')?.options ?? {}),
    ).toEqual(['', 'beta-model'])

    // Zero matches shows clear placeholder
    act(() => {
      mockInputs.get('Discovered Models')?.onChange('does-not-exist')
    })
    expect(mockDropdowns.get('Discovered Models')?.options).toEqual({
      '': 'No matching models',
    })

    // Re-fetch resets filter
    act(() => {
      mockButtons.get('Fetch models')?.onClick()
    })
    await flushPromises()
    expect(mockInputs.get('Discovered Models')?.value).toBe('')
    expect(
      Object.keys(mockDropdowns.get('Discovered Models')?.options ?? {}),
    ).toEqual(['', 'Alpha-model', 'beta-model', 'zeta-model'])

    // Provider switch resets filter
    act(() => {
      mockInputs.get('Discovered Models')?.onChange('alpha')
    })
    act(() => {
      mockDropdowns.get('Provider ID')?.onChange('openrouter')
    })
    act(() => {
      mockButtons.get('Fetch models')?.onClick()
    })
    await flushPromises()
    expect(mockInputs.get('Discovered Models')?.value).toBe('')
  })
})
