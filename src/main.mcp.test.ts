import SmartComposerPlugin from './main'
import { smartComposerSettingsSchema } from './settings/schema/setting.types'

function createVoidDeferred(): {
  promise: Promise<void>
  resolve: () => void
  reject: (reason?: unknown) => void
} {
  let resolve!: () => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<void>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

type MockMcpManager = {
  initialize: jest.Mock<Promise<void>, []>
  cleanup: jest.Mock<void, []>
}

let createdManagers: MockMcpManager[] = []
let onManagerCreated: ((manager: MockMcpManager) => void) | null = null

jest.mock(
  'obsidian',
  () => ({
    Plugin: class Plugin {
      app = {}
    },
    Modal: class Modal {},
    Platform: { isDesktop: true, isMobile: false },
    Notice: jest.fn(),
    requireApiVersion: jest.fn(() => false),
  }),
  { virtual: true },
)

jest.mock('./ApplyView', () => ({ ApplyView: jest.fn() }))
jest.mock('./ChatView', () => ({ ChatView: jest.fn() }))
jest.mock('./components/modals/InstallerUpdateRequiredModal', () => ({
  InstallerUpdateRequiredModal: jest.fn(),
}))
jest.mock('./settings/SettingTab', () => ({
  SmartComposerSettingTab: jest.fn(),
}))
jest.mock('./core/mcp/mcpManager', () => ({
  McpManager: jest.fn().mockImplementation(() => {
    const manager: MockMcpManager = {
      initialize: jest.fn().mockResolvedValue(undefined),
      cleanup: jest.fn(),
    }
    createdManagers.push(manager)
    onManagerCreated?.(manager)
    return manager
  }),
}))

function createPluginInstance(): SmartComposerPlugin {
  const plugin = Object.create(
    SmartComposerPlugin.prototype,
  ) as SmartComposerPlugin
  const defaultSettings = smartComposerSettingsSchema.parse({})
  Object.defineProperty(plugin, 'settings', {
    get: () => defaultSettings,
    configurable: true,
  })
  plugin.settingsChangeListeners = []
  plugin.mcpManager = null
  plugin.dbManager = null
  plugin.vectorManager = null
  plugin.ragEngine = null
  ;(
    plugin as unknown as { timeoutIds: ReturnType<typeof setTimeout>[] }
  ).timeoutIds = []
  ;(plugin as unknown as { isUnloaded: boolean }).isUnloaded = false
  return plugin
}

describe('SmartComposerPlugin MCP lifecycle', () => {
  beforeEach(() => {
    createdManagers = []
    onManagerCreated = null
  })

  it('deduplicates concurrent getMcpManager() calls while initialize() is in flight', async () => {
    const initDeferred = createVoidDeferred()
    onManagerCreated = (manager) => {
      manager.initialize.mockImplementation(() => initDeferred.promise)
    }

    const plugin = createPluginInstance()

    const p1 = plugin.getMcpManager()
    const p2 = plugin.getMcpManager()

    expect(createdManagers).toHaveLength(1)
    expect(createdManagers[0].initialize).toHaveBeenCalledTimes(1)

    initDeferred.resolve()
    const [m1, m2] = await Promise.all([p1, p2])

    expect(m1).toBe(createdManagers[0])
    expect(m2).toBe(createdManagers[0])
    expect(plugin.mcpManager).toBe(createdManagers[0])
  })

  it('cleans up in-flight McpManager and leaves mcpManager null when onunload() runs during initialize()', async () => {
    const initDeferred = createVoidDeferred()
    onManagerCreated = (manager) => {
      manager.initialize.mockImplementation(() => initDeferred.promise)
    }

    const plugin = createPluginInstance()
    const managerPromise = plugin.getMcpManager()

    expect(createdManagers).toHaveLength(1)

    // Unload while initialize() is still pending
    plugin.onunload()

    expect(createdManagers[0].cleanup).toHaveBeenCalledTimes(1)
    expect(plugin.mcpManager).toBeNull()

    // Initialize settles after unload
    initDeferred.resolve()
    await managerPromise

    expect(plugin.mcpManager).toBeNull()
    expect(createdManagers[0].cleanup).toHaveBeenCalledTimes(2)

    // Subsequent calls after unload must reject rather than create a live manager
    await expect(plugin.getMcpManager()).rejects.toThrow(
      'Plugin has been unloaded',
    )
    expect(createdManagers).toHaveLength(1)
  })

  it('cleans up and resets init promise when initialize() rejects so future calls can retry', async () => {
    let attempt = 0
    onManagerCreated = (manager) => {
      attempt += 1
      if (attempt === 1) {
        manager.initialize.mockRejectedValue(new Error('init failed'))
      }
    }

    const plugin = createPluginInstance()

    await expect(plugin.getMcpManager()).rejects.toThrow('init failed')
    expect(createdManagers).toHaveLength(1)
    expect(createdManagers[0].cleanup).toHaveBeenCalledTimes(1)
    expect(plugin.mcpManager).toBeNull()

    const recovered = await plugin.getMcpManager()
    expect(createdManagers).toHaveLength(2)
    expect(recovered).toBe(createdManagers[1])
    expect(plugin.mcpManager).toBe(createdManagers[1])
  })
})
