import SmartComposerPlugin from './main'
import { SmartComposerSettings } from './settings/schema/setting.types'

const mockInitialize = jest.fn()
const mockCleanup = jest.fn()
const mockMcpManagerCtor = jest.fn()

jest.mock('obsidian', () => ({
  Plugin: class Plugin {},
  Notice: jest.fn(),
  Platform: { isDesktop: true, isMobile: false },
  MarkdownView: jest.fn(),
  requireApiVersion: jest.fn(() => false),
}))

jest.mock('./core/mcp/mcpManager', () => ({
  McpManager: jest.fn().mockImplementation((options: unknown) => {
    mockMcpManagerCtor(options)
    return {
      initialize: mockInitialize,
      cleanup: mockCleanup,
    }
  }),
}))

jest.mock('./ApplyView', () => ({ ApplyView: jest.fn() }))
jest.mock('./ChatView', () => ({ ChatView: jest.fn() }))
jest.mock('./components/modals/InstallerUpdateRequiredModal', () => ({
  InstallerUpdateRequiredModal: jest.fn(),
}))
jest.mock('./core/cli/cliManager', () => ({ CliManager: jest.fn() }))
jest.mock('./core/ocr/ocrConverter', () => ({
  OcrConverter: jest.fn(),
  isPdf: jest.fn(),
}))
jest.mock('./core/rag/ragEngine', () => ({ RAGEngine: jest.fn() }))
jest.mock('./core/rag/ragErrors', () => ({ classifyRAGError: jest.fn() }))
jest.mock('./core/tools/toolManager', () => ({ ToolManager: jest.fn() }))
jest.mock('./core/transcription/transcriptionService', () => ({
  TranscriptionService: jest.fn(),
}))
jest.mock('./core/transcription/voiceNoteGenerator', () => ({
  VoiceNoteGenerator: jest.fn(),
}))
jest.mock('./core/transcription/voiceRecordingController', () => ({
  VoiceRecordingController: jest.fn(),
}))
jest.mock('./database/DatabaseManager', () => ({ DatabaseManager: jest.fn() }))
jest.mock('./database/json/migrateToJsonDatabase', () => ({
  migrateToJsonDatabase: jest.fn(),
}))
jest.mock('./database/modules/vector/migrateFromPglite', () => ({
  migrateVectorsFromPglite: jest.fn(),
}))
jest.mock('./database/modules/vector/VectorManager', () => ({
  VectorManager: jest.fn(),
}))
jest.mock('./database/modules/vector/VectorStore', () => ({
  VectorStore: jest.fn(),
}))
jest.mock('./settings/credentialSettingsStore', () => ({
  CredentialSettingsStore: jest.fn(),
}))
jest.mock('./settings/SettingTab', () => ({
  SmartComposerSettingTab: jest.fn(),
}))
jest.mock('./utils/obsidian', () => ({ getMentionableBlockData: jest.fn() }))

function createPlugin(): SmartComposerPlugin {
  const plugin = Object.create(
    SmartComposerPlugin.prototype,
  ) as SmartComposerPlugin
  plugin.settingsChangeListeners = []
  plugin.mcpManager = null
  plugin.dbManager = null
  plugin.vectorManager = null
  plugin.ragEngine = null
  Object.defineProperty(plugin, 'settings', {
    get: () => ({ mcp: { servers: [] } }) as unknown as SmartComposerSettings,
    configurable: true,
  })
  // Initialize private fields used by onunload / getMcpManager
  Object.assign(plugin as unknown as Record<string, unknown>, {
    mcpManagerInitPromise: null,
    mcpManagerAbortController: null,
    pendingMcpManager: null,
    dbManagerInitPromise: null,
    vectorManagerInitPromise: null,
    ragEngineInitPromise: null,
    timeoutIds: [],
  })
  return plugin
}

describe('SmartComposerPlugin.getMcpManager', () => {
  beforeEach(() => {
    jest.clearAllMocks()
  })

  it('shares one initialization promise across concurrent calls and never returns an uninitialized instance', async () => {
    let resolveInit!: () => void
    let initialized = false
    mockInitialize.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          resolveInit = () => {
            initialized = true
            resolve()
          }
        }),
    )

    const plugin = createPlugin()

    const firstCall = plugin.getMcpManager()
    const secondCall = plugin.getMcpManager()

    // While initialize() is still in flight, plugin.mcpManager must remain null
    expect(plugin.mcpManager).toBeNull()
    expect(mockMcpManagerCtor).toHaveBeenCalledTimes(1)
    expect(mockInitialize).toHaveBeenCalledTimes(1)

    let firstResolved = false
    let secondResolved = false
    void firstCall.then(() => {
      firstResolved = true
    })
    void secondCall.then(() => {
      secondResolved = true
    })

    await new Promise((resolve) => setImmediate(resolve))
    expect(firstResolved).toBe(false)
    expect(secondResolved).toBe(false)

    resolveInit()

    const [firstManager, secondManager] = await Promise.all([
      firstCall,
      secondCall,
    ])

    expect(initialized).toBe(true)
    expect(firstManager).toBe(secondManager)
    expect(plugin.mcpManager).toBe(firstManager)
    expect(mockMcpManagerCtor).toHaveBeenCalledTimes(1)
    expect(mockInitialize).toHaveBeenCalledTimes(1)
  })

  it('clears mcpManagerInitPromise and cleans up on error so a subsequent call can retry', async () => {
    mockInitialize
      .mockRejectedValueOnce(new Error('init failed'))
      .mockResolvedValueOnce(undefined)

    const plugin = createPlugin()

    await expect(plugin.getMcpManager()).rejects.toThrow('init failed')
    expect(plugin.mcpManager).toBeNull()
    expect(mockCleanup).toHaveBeenCalledTimes(1)

    const manager = await plugin.getMcpManager()
    expect(manager).toBe(plugin.mcpManager)
    expect(mockMcpManagerCtor).toHaveBeenCalledTimes(2)
    expect(mockInitialize).toHaveBeenCalledTimes(2)
  })

  it('clears mcpManager and mcpManagerInitPromise in onunload()', async () => {
    mockInitialize.mockResolvedValue(undefined)

    const plugin = createPlugin()
    const firstManager = await plugin.getMcpManager()
    expect(plugin.mcpManager).toBe(firstManager)

    plugin.onunload()

    expect(plugin.mcpManager).toBeNull()
    expect(mockCleanup).toHaveBeenCalledTimes(1)

    const secondManager = await plugin.getMcpManager()
    expect(secondManager).not.toBe(firstManager)
    expect(mockMcpManagerCtor).toHaveBeenCalledTimes(2)
  })

  it('aborts and cleans up in-flight initialization on onunload() so late completion never leaves an active manager', async () => {
    let resolveInit!: () => void
    let receivedSignal: AbortSignal | undefined
    mockInitialize.mockImplementation(
      (signal?: AbortSignal) =>
        new Promise<void>((resolve) => {
          receivedSignal = signal
          resolveInit = resolve
        }),
    )

    const plugin = createPlugin()
    const initPromise = plugin.getMcpManager()

    expect(plugin.mcpManager).toBeNull()
    expect(receivedSignal).toBeDefined()
    expect(receivedSignal?.aborted).toBe(false)

    plugin.onunload()

    expect(receivedSignal?.aborted).toBe(true)
    expect(mockCleanup).toHaveBeenCalledTimes(1)
    expect(plugin.mcpManager).toBeNull()

    // Even if initialize() resolves after unload, plugin.mcpManager must stay null
    resolveInit()
    await expect(initPromise).rejects.toThrow(
      'MCP manager initialization aborted',
    )
    expect(plugin.mcpManager).toBeNull()
    expect(mockCleanup).toHaveBeenCalledTimes(1)
  })

  it('does not let a late-settling aborted initialization clobber a subsequent getMcpManager() call', async () => {
    let resolveFirstInit!: () => void
    mockInitialize
      .mockImplementationOnce(
        () =>
          new Promise<void>((resolve) => {
            resolveFirstInit = resolve
          }),
      )
      .mockResolvedValueOnce(undefined)

    const plugin = createPlugin()
    const firstInitPromise = plugin.getMcpManager()

    plugin.onunload()

    const secondManager = await plugin.getMcpManager()
    expect(plugin.mcpManager).toBe(secondManager)

    resolveFirstInit()
    await expect(firstInitPromise).rejects.toThrow(
      'MCP manager initialization aborted',
    )

    expect(plugin.mcpManager).toBe(secondManager)
    expect(mockCleanup).toHaveBeenCalledTimes(1)
  })
})
