import { App, Notice } from 'obsidian'

import { ChatView } from './ChatView'
import { CHAT_VIEW_TYPE } from './constants'
import SmartComposerPlugin from './main'
import { CHAT_PROTOCOL_ACTION } from './utils/chat/chat-link'

jest.mock('path-browserify', () => ({
  __esModule: true,
  default: jest.requireActual('path-browserify'),
}))

jest.mock('./ChatView', () => {
  class MockChatView {
    openConversation = jest.fn().mockResolvedValue(true)
  }
  return { ChatView: MockChatView }
})

jest.mock('obsidian', () => ({
  App: jest.fn(),
  MarkdownView: jest.fn(),
  Modal: class {},
  Notice: jest.fn(() => ({
    setMessage: jest.fn(),
    hide: jest.fn(),
  })),
  Platform: {
    isDesktop: true,
    isMobile: false,
  },
  Plugin: class {},
  TFile: jest.fn(),
  TFolder: jest.fn(),
  normalizePath: jest.fn((p: string) => p),
  requireApiVersion: jest.fn(() => false),
}))

jest.mock('./components/modals/InstallerUpdateRequiredModal', () => ({
  InstallerUpdateRequiredModal: jest.fn(),
}))

jest.mock('./ApplyView', () => ({
  ApplyView: jest.fn(),
}))

jest.mock('./settings/SettingTab', () => ({
  SmartComposerSettingTab: jest.fn(),
}))

jest.mock('./core/mcp/mcpManager', () => ({
  McpManager: { TOOL_NAME_DELIMITER: '__' },
}))

jest.mock('./core/cli/cliManager', () => ({
  CliManager: jest.fn(),
}))

jest.mock('./core/tools/toolManager', () => ({
  ToolManager: jest.fn(),
}))

jest.mock('./core/ocr/ocrConverter', () => ({
  OcrConverter: jest.fn(),
  isPdf: jest.fn(() => false),
}))

jest.mock('./core/ocr/ocrBatch', () => ({
  OcrBatchController: jest.fn(),
}))

jest.mock('./core/transcription/transcriptionService', () => ({
  TranscriptionService: jest.fn(),
}))

jest.mock('./core/transcription/voiceNoteGenerator', () => ({
  VoiceNoteGenerator: jest.fn(),
}))

jest.mock('./core/transcription/voiceRecordingController', () => ({
  VoiceRecordingController: jest.fn().mockImplementation(() => ({
    editorExtension: [],
    restore: jest.fn().mockResolvedValue(undefined),
    saveRuns: jest.fn(),
    cleanup: jest.fn(),
  })),
}))

jest.mock('./database/json/migrateToJsonDatabase', () => ({
  migrateToJsonDatabase: jest.fn().mockResolvedValue(undefined),
}))

jest.mock('./settings/credentialSettingsStore', () => ({
  CredentialSettingsStore: jest.fn().mockImplementation(() => ({
    settings: { ocr: { enabled: false } },
    hasKeychain: false,
    load: jest.fn().mockResolvedValue(undefined),
  })),
}))

describe('SmartComposerPlugin obsidian:// chat protocol handler', () => {
  beforeEach(() => {
    jest.clearAllMocks()
  })

  function createPluginHarness(files: Map<string, string>) {
    const readSpy = jest.fn(async (path: string) => files.get(path) ?? '')
    const setViewState = jest.fn().mockResolvedValue(undefined)
    const revealLeaf = jest.fn().mockResolvedValue(undefined)
    const existingLeaves: { view: unknown }[] = []

    const app = {
      vault: {
        adapter: {
          exists: async (path: string) => files.has(path),
          mkdir: async () => {},
          read: readSpy,
          write: async (path: string, content: string) => {
            files.set(path, content)
          },
          remove: async (path: string) => {
            files.delete(path)
          },
          list: async () => ({ files: [...files.keys()], folders: [] }),
        },
        on: jest.fn(),
      },
      workspace: {
        on: jest.fn(),
        onLayoutReady: jest.fn(),
        getLeavesOfType: jest.fn((type: string) =>
          type === CHAT_VIEW_TYPE ? existingLeaves : [],
        ),
        getRightLeaf: jest.fn(() => ({ setViewState })),
        revealLeaf,
      },
    } as unknown as App

    const protocolHandlers = new Map<
      string,
      (params: Record<string, string>) => void
    >()

    const plugin = Object.create(
      SmartComposerPlugin.prototype,
    ) as SmartComposerPlugin
    Object.assign(plugin, {
      app,
      manifest: { id: 'smart-composer', version: '1.4.0' },
      settingsChangeListeners: [],
      timeoutIds: [],
      loadData: jest.fn().mockResolvedValue({}),
      saveData: jest.fn().mockResolvedValue(undefined),
      addStatusBarItem: jest.fn(() => ({})),
      registerView: jest.fn(),
      registerObsidianProtocolHandler: jest.fn(
        (action: string, cb: (params: Record<string, string>) => void) => {
          protocolHandlers.set(action, cb)
        },
      ),
      addRibbonIcon: jest.fn(),
      addCommand: jest.fn(),
      registerEvent: jest.fn(),
      registerEditorExtension: jest.fn(),
      addSettingTab: jest.fn(),
    })

    return {
      plugin,
      app,
      readSpy,
      setViewState,
      revealLeaf,
      existingLeaves,
      protocolHandlers,
    }
  }

  it('registers the obsidian:// protocol handler on onload with zero chat file reads', async () => {
    const id = '11111111-1111-1111-1111-111111111111'
    const files = new Map<string, string>([
      [
        `.smtcmp_json_db/chats/v1_Saved%20Chat_1000_${id}.json`,
        JSON.stringify({
          id,
          title: 'Saved Chat',
          messages: [],
          createdAt: 1000,
          updatedAt: 1000,
          schemaVersion: 1,
        }),
      ],
    ])
    const { plugin, readSpy, protocolHandlers } = createPluginHarness(files)

    await plugin.onload()

    expect(protocolHandlers.has(CHAT_PROTOCOL_ACTION)).toBe(true)
    expect(readSpy).not.toHaveBeenCalled()
  })

  it('shows a Notice for invalid or missing conversation IDs without opening ChatView', async () => {
    const { plugin, setViewState } = createPluginHarness(new Map())

    await plugin.openChatById({ action: CHAT_PROTOCOL_ACTION })
    expect(Notice).toHaveBeenCalledWith(
      'Invalid chat link: missing or invalid conversation ID.',
    )
    expect(setViewState).not.toHaveBeenCalled()
    ;(Notice as unknown as jest.Mock).mockClear()
    await plugin.openChatById({
      action: CHAT_PROTOCOL_ACTION,
      id: '../escape',
    })
    expect(Notice).toHaveBeenCalledWith(
      'Invalid chat link: missing or invalid conversation ID.',
    )
    ;(Notice as unknown as jest.Mock).mockClear()
    await plugin.openChatById({
      action: CHAT_PROTOCOL_ACTION,
      id: '99999999-9999-9999-9999-999999999999',
    })
    expect(Notice).toHaveBeenCalledWith(
      'Conversation not found. It may have been deleted.',
    )
    expect(setViewState).not.toHaveBeenCalled()
  })

  it('activates ChatView with initialConversationId when closed and calls openConversation when already open', async () => {
    const id = '11111111-1111-1111-1111-111111111111'
    const files = new Map<string, string>([
      [
        `.smtcmp_json_db/chats/v1_Saved%20Chat_1000_${id}.json`,
        JSON.stringify({
          id,
          title: 'Saved Chat',
          messages: [],
          createdAt: 1000,
          updatedAt: 1000,
          schemaVersion: 1,
        }),
      ],
    ])
    const { plugin, setViewState, revealLeaf, existingLeaves } =
      createPluginHarness(files)

    // Case 1: ChatView is closed
    await plugin.openChatById({ action: CHAT_PROTOCOL_ACTION, id })
    expect(plugin.initialChatProps).toEqual({ initialConversationId: id })
    expect(setViewState).toHaveBeenCalledWith({
      type: CHAT_VIEW_TYPE,
      active: true,
    })

    // Case 2: ChatView is already open
    const chatView = new (ChatView as unknown as new () => {
      openConversation: jest.Mock
    })()
    const leaf = { view: chatView }
    existingLeaves.push(leaf)
    await plugin.openChatById({ action: CHAT_PROTOCOL_ACTION, id })
    expect(revealLeaf).toHaveBeenCalledWith(leaf)
    expect(chatView.openConversation).toHaveBeenCalledWith(id)
  })
})
