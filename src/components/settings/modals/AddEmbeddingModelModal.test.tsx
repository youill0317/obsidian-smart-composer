import { Notice } from 'obsidian'
import { act, useEffect } from 'react'
import { Root, createRoot } from 'react-dom/client'

import { getProviderClient } from '../../../core/llm/manager'
import SmartComposerPlugin from '../../../main'
import { EmbeddingModel } from '../../../types/embedding-model.types'
import { LLMProvider } from '../../../types/provider.types'

import { AddEmbeddingModelModalComponent } from './AddEmbeddingModelModal'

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
  onChange: (value: string) => void
}

const mockButtons = new Map<string, MockButtonRecord>()
const mockDropdowns = new Map<string, MockDropdownRecord>()
const mockInputs = new Map<string, MockInputRecord>()
let currentSettingName = ''

jest.mock('../../common/ReactModal', () => ({
  ReactModal: class ReactModal {},
}))

jest.mock('../../modals/ConfirmModal', () => ({
  ConfirmModal: class ConfirmModal {
    open() {}
  },
}))

jest.mock('../../common/ObsidianSetting', () => ({
  ObsidianSetting: ({
    name,
    children,
  }: {
    name?: string
    children?: React.ReactNode
  }) => {
    currentSettingName = name ?? ''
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
    onChange,
  }: {
    value: string
    onChange: (value: string) => void
  }) => {
    const key = currentSettingName
    mockInputs.set(key, { value, onChange })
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
    { id: 'lm-studio', type: 'lm-studio', baseUrl: 'http://127.0.0.1:1234' },
  ]

  const plugin = {
    app: {},
    settings: {
      providers,
      embeddingModels: [] as EmbeddingModel[],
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

describe('AddEmbeddingModelModalComponent', () => {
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

  it('fetches models, fills Model Name and ID, clears stale list on provider change, and runs getEmbedding probe on submit', async () => {
    const ollamaListModels = jest
      .fn()
      .mockResolvedValue([{ id: 'nomic-embed-text:latest' }])
    const ollamaGetEmbedding = jest
      .fn()
      .mockResolvedValue(new Array<number>(768).fill(0.1))

    mockGetProviderClient.mockImplementation(
      ({ providerId }: { providerId: string }) => {
        if (providerId === 'ollama') {
          return {
            listModels: ollamaListModels,
            getEmbedding: ollamaGetEmbedding,
          }
        }
        if (providerId === 'lm-studio') {
          return {
            listModels: jest.fn().mockResolvedValue([]),
            getEmbedding: jest.fn(),
          }
        }
        return { getEmbedding: jest.fn() }
      },
    )

    const plugin = createMockPlugin()
    const onClose = jest.fn()

    act(() => {
      root.render(
        <AddEmbeddingModelModalComponent plugin={plugin} onClose={onClose} />,
      )
    })

    // Default openai provider has no listModels
    expect(mockButtons.has('Fetch models')).toBe(false)

    act(() => {
      mockDropdowns.get('Provider ID')?.onChange('ollama')
    })
    expect(mockButtons.has('Fetch models')).toBe(true)

    act(() => {
      mockButtons.get('Fetch models')?.onClick()
    })
    await flushPromises()

    expect(ollamaListModels).toHaveBeenCalledTimes(1)
    expect(mockDropdowns.has('Discovered Models')).toBe(true)

    // Changing provider clears stale list
    act(() => {
      mockDropdowns.get('Provider ID')?.onChange('lm-studio')
    })
    expect(mockDropdowns.has('Discovered Models')).toBe(false)

    // Switch back to ollama, fetch, pick model, and submit
    act(() => {
      mockDropdowns.get('Provider ID')?.onChange('ollama')
    })
    act(() => {
      mockButtons.get('Fetch models')?.onClick()
    })
    await flushPromises()

    act(() => {
      mockDropdowns
        .get('Discovered Models')
        ?.onChange('nomic-embed-text:latest')
    })

    expect(mockInputs.get('Model Name')?.value).toBe('nomic-embed-text:latest')
    expect(mockInputs.get('ID')?.value).toBe('nomic-embed-text:latest')

    act(() => {
      mockButtons.get('Add')?.onClick()
    })
    await flushPromises()

    expect(ollamaGetEmbedding).toHaveBeenCalledWith(
      'nomic-embed-text:latest',
      'test',
      { dimensions: undefined },
    )
    expect(plugin.settings.embeddingModels).toEqual([
      {
        id: 'nomic-embed-text:latest',
        providerId: 'ollama',
        providerType: 'ollama',
        model: 'nomic-embed-text:latest',
        outputDimension: undefined,
        dimension: 768,
      },
    ])
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('shows notice when discovery returns empty list and still allows manual submission', async () => {
    const getEmbedding = jest
      .fn()
      .mockResolvedValue(new Array<number>(768).fill(0.2))
    mockGetProviderClient.mockReturnValue({
      listModels: jest.fn().mockResolvedValue([]),
      getEmbedding,
    })

    const plugin = createMockPlugin()
    const onClose = jest.fn()

    act(() => {
      root.render(
        <AddEmbeddingModelModalComponent plugin={plugin} onClose={onClose} />,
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
      'No models found from this provider. You can still enter the model name manually.',
    )

    act(() => {
      mockInputs.get('ID')?.onChange('manual-embed')
      mockInputs.get('Model Name')?.onChange('mxbai-embed-large')
    })
    act(() => {
      mockButtons.get('Add')?.onClick()
    })
    await flushPromises()

    expect(getEmbedding).toHaveBeenCalledWith('mxbai-embed-large', 'test', {
      dimensions: undefined,
    })
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('sorts discovered models alphabetically, filters case-insensitively, and resets filter on provider switch or re-fetch', async () => {
    const listModels = jest
      .fn()
      .mockResolvedValue([
        { id: 'z-embed' },
        { id: 'Alpha-Embed' },
        { id: 'bge-large' },
      ])

    mockGetProviderClient.mockReturnValue({
      listModels,
      getEmbedding: jest.fn(),
    })

    const plugin = createMockPlugin()
    act(() => {
      root.render(
        <AddEmbeddingModelModalComponent plugin={plugin} onClose={jest.fn()} />,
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
    ).toEqual(['', 'Alpha-Embed', 'bge-large', 'z-embed'])

    // Case-insensitive substring filter
    act(() => {
      mockInputs.get('Discovered Models')?.onChange('EMBED')
    })
    expect(
      Object.keys(mockDropdowns.get('Discovered Models')?.options ?? {}),
    ).toEqual(['', 'Alpha-Embed', 'z-embed'])

    // Zero matches shows clear placeholder
    act(() => {
      mockInputs.get('Discovered Models')?.onChange('no-such-model')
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
    ).toEqual(['', 'Alpha-Embed', 'bge-large', 'z-embed'])

    // Provider switch resets filter
    act(() => {
      mockInputs.get('Discovered Models')?.onChange('bge')
    })
    act(() => {
      mockDropdowns.get('Provider ID')?.onChange('lm-studio')
    })
    act(() => {
      mockButtons.get('Fetch models')?.onClick()
    })
    await flushPromises()
    expect(mockInputs.get('Discovered Models')?.value).toBe('')
  })
})
