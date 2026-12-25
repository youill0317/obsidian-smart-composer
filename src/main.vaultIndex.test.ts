const openMock = jest.fn()
const errorModalCtorMock = jest.fn(() => ({ open: openMock }))

jest.mock('obsidian', () => ({
  ...jest.requireActual<typeof import('../__mocks__/obsidian')>(
    '../__mocks__/obsidian',
  ),
  Modal: class {},
  Plugin: class {},
  Notice: jest.fn(() => ({
    setMessage: jest.fn(),
    hide: jest.fn(),
  })),
  requireApiVersion: jest.fn(() => false),
}))

jest.mock('./components/modals/ErrorModal', () => ({
  ErrorModal: errorModalCtorMock,
}))

jest.mock('./components/modals/InstallerUpdateRequiredModal', () => ({
  InstallerUpdateRequiredModal: jest.fn(),
}))

jest.mock('./ApplyView', () => ({ ApplyView: jest.fn() }))
jest.mock('./ChatView', () => ({ ChatView: jest.fn() }))
jest.mock('./core/mcp/mcpManager', () => ({ McpManager: jest.fn() }))
jest.mock('./settings/SettingTab', () => ({
  SmartComposerSettingTab: jest.fn(),
}))
jest.mock('./database/json/migrateToJsonDatabase', () => ({
  migrateToJsonDatabase: jest.fn(),
}))
jest.mock('./database/modules/vector/migrateFromPglite', () => ({
  migrateVectorsFromPglite: jest.fn(),
}))

import { Notice } from 'obsidian'

import { LLMAPIKeyNotSetException } from './core/llm/exception'
import { classifyRAGError } from './core/rag/ragErrors'
import SmartComposerPlugin from './main'
import { smartComposerSettingsSchema } from './settings/schema/setting.types'

describe('SmartComposerPlugin.runVaultIndex', () => {
  const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {})

  beforeEach(() => {
    jest.clearAllMocks()
  })

  afterAll(() => {
    errorSpy.mockRestore()
  })

  function createPluginHarness(
    updateVaultIndex: jest.Mock,
  ): SmartComposerPlugin {
    const settings = smartComposerSettingsSchema.parse({})
    const harness = Object.create(
      SmartComposerPlugin.prototype,
    ) as SmartComposerPlugin
    harness.app = {} as SmartComposerPlugin['app']
    ;(
      harness as unknown as { timeoutIds: ReturnType<typeof setTimeout>[] }
    ).timeoutIds = []
    Object.defineProperty(harness, 'settings', {
      get: () => settings,
    })
    harness.getRAGEngine = jest.fn().mockResolvedValue({
      updateVaultIndex,
    })
    return harness
  }

  it('shows error cause and opens ErrorModal with Open Settings on missing API key without completion notice', async () => {
    const noticeInstance = { setMessage: jest.fn(), hide: jest.fn() }
    ;(Notice as unknown as jest.Mock).mockReturnValueOnce(noticeInstance)

    const plugin = createPluginHarness(
      jest
        .fn()
        .mockRejectedValue(
          new LLMAPIKeyNotSetException('OpenAI API key is not set'),
        ),
    )

    const { error } = await plugin.runVaultIndex({
      reindexAll: true,
      showNotice: true,
    })

    expect(error).toBeDefined()
    expect(error?.canOpenSettings).toBe(true)
    expect(noticeInstance.setMessage).not.toHaveBeenCalledWith(
      'Rebuilding vault index complete',
    )
    expect(noticeInstance.setMessage).not.toHaveBeenCalledWith(
      'Vault index updated',
    )
    expect(noticeInstance.setMessage).toHaveBeenCalledWith(
      expect.stringContaining('API key is missing'),
    )
    expect(errorModalCtorMock).toHaveBeenCalledTimes(1)
    expect(errorModalCtorMock).toHaveBeenCalledWith(
      plugin.app,
      'Embedding provider API key not set',
      expect.stringContaining('API key is missing'),
      expect.any(String),
      { showSettingsButton: true },
    )
    expect(openMock).toHaveBeenCalledTimes(1)
    plugin.onunload()
  })

  it('opens ErrorModal with failed file log on partial indexing failure and never shows completion notice', async () => {
    const noticeInstance = { setMessage: jest.fn(), hide: jest.fn() }
    ;(Notice as unknown as jest.Mock).mockReturnValueOnce(noticeInstance)

    const errorSummary = classifyRAGError(new Error('Upstream 500'), {
      providerId: 'openai',
      providerLabel: 'OpenAI',
      failedFiles: [{ path: 'notes/broken.md', error: 'Upstream 500' }],
    })

    const plugin = createPluginHarness(
      jest.fn().mockResolvedValue({
        indexedFiles: 1,
        failedFiles: errorSummary.failedFiles ?? [],
        errorSummary,
      }),
    )

    const { error } = await plugin.runVaultIndex({
      reindexAll: false,
      showNotice: true,
    })

    expect(error).toEqual(errorSummary)
    expect(noticeInstance.setMessage).not.toHaveBeenCalledWith(
      'Vault index updated',
    )
    expect(errorModalCtorMock).toHaveBeenCalledWith(
      plugin.app,
      errorSummary.title,
      errorSummary.message,
      'notes/broken.md: Upstream 500',
      { showSettingsButton: true },
    )
    expect(openMock).toHaveBeenCalledTimes(1)
    plugin.onunload()
  })

  it('shows completion notice and does not open ErrorModal on clean success', async () => {
    const noticeInstance = { setMessage: jest.fn(), hide: jest.fn() }
    ;(Notice as unknown as jest.Mock).mockReturnValueOnce(noticeInstance)

    const plugin = createPluginHarness(
      jest.fn().mockResolvedValue({ indexedFiles: 3, failedFiles: [] }),
    )

    const { result, error } = await plugin.runVaultIndex({
      reindexAll: true,
      showNotice: true,
    })

    expect(error).toBeUndefined()
    expect(result).toEqual({ indexedFiles: 3, failedFiles: [] })
    expect(noticeInstance.setMessage).toHaveBeenCalledWith(
      'Rebuilding vault index complete',
    )
    expect(errorModalCtorMock).not.toHaveBeenCalled()
    plugin.onunload()
  })
})
